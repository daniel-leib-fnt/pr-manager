import { createHash } from 'node:crypto';
import { hasProse, parseTasks } from './checklist.ts';
import type { Finding, OpenThread, ReviewPr, ReviewThread } from './model.ts';
import { run } from './util.ts';

export class GithubError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

let cachedToken: { value: string; at: number } | undefined;

/** Token from `gh auth token`. A missing token is an error, never a silent fallback. */
export async function token(): Promise<string> {
  if (cachedToken && Date.now() - cachedToken.at < 5 * 60_000) return cachedToken.value;
  let value: string;
  try {
    value = (await run('gh', ['auth', 'token'])).trim();
  } catch (e) {
    throw new GithubError(`gh auth token failed, is the keyring unlocked? ${(e as Error).message}`, 401, false);
  }
  if (!value) throw new GithubError('gh auth token returned no token', 401, false);
  cachedToken = { value, at: Date.now() };
  return value;
}

async function request(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${await token()}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'pr-manager',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    const rateLimited = res.status === 429 || (res.status === 403 && /rate limit/i.test(text));
    if (res.status === 401) cachedToken = undefined;
    throw new GithubError(
      `GitHub ${init.method ?? 'GET'} ${url} returned ${res.status}: ${text.slice(0, 300)}`,
      res.status,
      res.status >= 500 || rateLimited,
    );
  }
  return res;
}

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await request('https://api.github.com/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) });
  const json = (await res.json()) as { data?: T; errors?: { message: string; type?: string }[] };
  if (json.errors?.length) {
    const msg = json.errors.map((e) => e.message).join('; ');
    throw new GithubError(
      `GraphQL: ${msg}`,
      200,
      json.errors.some((e) => e.type === 'RATE_LIMITED'),
    );
  }
  return json.data as T;
}

export async function rest<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(`https://api.github.com${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('json') ? await res.json() : await res.text()) as T;
}

/** The messages of the commits of a PR, oldest first; GitHub returns at most 250. */
export async function prCommitMessages(repo: string, number: number): Promise<string[]> {
  const commits = await rest<{ commit: { message: string } }[]>('GET', `/repos/${repo}/pulls/${number}/commits?per_page=100`);
  return commits.map((c) => c.commit.message);
}

const PR_FIELDS = `
  url number title isDraft state merged updatedAt
  mergeStateStatus
  headRefName headRefOid baseRefName baseRefOid isCrossRepository
  author { login }
  repository { nameWithOwner }
  commits(last: 1) {
    nodes { commit { oid statusCheckRollup { contexts(first: 100) { nodes {
      __typename
      ... on CheckRun { databaseId name status conclusion detailsUrl }
      ... on StatusContext { context state targetUrl }
    } } } } }
  }
`;

export interface GhPr {
  url: string;
  number: number;
  title: string;
  isDraft: boolean;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  merged: boolean;
  updatedAt: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  baseRefOid: string;
  isCrossRepository: boolean;
  author: { login: string } | null;
  repository: { nameWithOwner: string };
  commits: { nodes: { commit: { oid: string; statusCheckRollup: { contexts: { nodes: GhCheck[] } } | null } }[] };
  mergeStateStatus: string;
}

/** Merge states in which GitHub enables the merge button; UNSTABLE means only checks that are not required failed. */
const MERGEABLE = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

/**
 * Whether GitHub allows merging the PR right now, by the repository's own rules (required reviews,
 * checks, conflicts, branch protection). null while GitHub is still computing the merge state.
 */
export function readyToMerge(pr: GhPr): boolean | null {
  if (pr.state !== 'OPEN' || pr.isDraft) return false;
  if (pr.mergeStateStatus === 'UNKNOWN') return null;
  return MERGEABLE.has(pr.mergeStateStatus);
}

export type BuildState = 'SUCCESS' | 'PENDING' | 'FAILURE' | 'NONE';

const PASSED = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);

const checks = (pr: GhPr) => pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [];
/** A check run's conclusion once it completed, or a commit status's state; null while a check run is not complete. */
const outcome = (c: GhCheck) =>
  c.__typename === 'CheckRun' ? (c.status === 'COMPLETED' ? (c.conclusion ?? null) : null) : (c.state ?? null);
const isFailed = (c: GhCheck) => FAILED.has(outcome(c) ?? '');
/** Complete: a finished check run, or a commit status that is no longer pending or expected. */
const isComplete = (c: GhCheck) => !['PENDING', 'EXPECTED', ''].includes(outcome(c) ?? '');

export function failedChecks(pr: GhPr): GhCheck[] {
  return checks(pr).filter(isFailed);
}

export interface BuildRules {
  /** Checks that may never finish, such as a task-list check. */
  ignored: string[];
  /** How many checks that are not ignored must have succeeded before the build is green. */
  minSuccessful: number;
  /** True: a failed ignored check does not count either, for a failure that only a task of mine causes. */
  withoutIgnoredFailures?: boolean;
}

/**
 * The one rule for "is the build green", for my PRs and for reviews alike. Every check counts the same,
 * required or not. Ignored checks do not hold the build back while they run, but count when they fail.
 * - FAILURE: a check failed and every check that is not ignored is complete.
 * - SUCCESS: every check that is not ignored passed (success, skipped or neutral), and at least
 *   `minSuccessful` of them succeeded, so that skipped bot checks alone are no build.
 * - NONE: no build ran: no check apart from ignored ones, or only skipped and neutral ones. Right after a
 *   push this is the normal state; when it lasts, no build is coming.
 * - PENDING: anything else, including too few successful checks, and cancelled or stale ones.
 */
export function buildState(pr: GhPr, rules: BuildRules): BuildState {
  const relevant = checks(pr).filter((c) => !rules.ignored.includes(c.name ?? c.context ?? ''));
  const failed = rules.withoutIgnoredFailures ? relevant.filter(isFailed) : failedChecks(pr);
  if (!relevant.length) return failed.length ? 'FAILURE' : 'NONE';
  if (!relevant.every(isComplete)) return 'PENDING';
  if (failed.length) return 'FAILURE';
  if (relevant.every((c) => outcome(c) === 'SKIPPED' || outcome(c) === 'NEUTRAL')) return 'NONE';
  const succeeded = relevant.filter((c) => outcome(c) === 'SUCCESS').length;
  return relevant.every((c) => PASSED.has(outcome(c) ?? '')) && succeeded >= rules.minSuccessful ? 'SUCCESS' : 'PENDING';
}

let login: string | undefined;

/** My GitHub login, fetched once per daemon start. */
export async function viewer(): Promise<string> {
  login ??= (await graphql<{ viewer: { login: string } }>('query { viewer { login } }')).viewer.login;
  return login;
}

export async function searchPrs(q: string): Promise<GhPr[]> {
  const out: GhPr[] = [];
  let cursor: string | null = null;
  for (;;) {
    const data: { search: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: GhPr[] } } = await graphql(
      `query($q: String!, $cursor: String) {
        search(type: ISSUE, query: $q, first: 50, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { ... on PullRequest { ${PR_FIELDS} } }
        }
      }`,
      { q, cursor },
    );
    out.push(...data.search.nodes.filter((n) => n && n.url));
    if (!data.search.pageInfo.hasNextPage) return out;
    cursor = data.search.pageInfo.endCursor;
  }
}

/** Looks up PRs by URL, for PRs that left the search results (merged, closed or already reviewed). */
export async function prsByUrl(urls: string[]): Promise<Map<string, GhPr>> {
  const out = new Map<string, GhPr>();
  for (let i = 0; i < urls.length; i += 30) {
    const chunk = urls.slice(i, i + 30);
    const fields = chunk.map((u, j) => `p${j}: resource(url: ${JSON.stringify(u)}) { ... on PullRequest { ${PR_FIELDS} } }`).join('\n');
    const data = await graphql<Record<string, GhPr | null>>(`query { ${fields} }`);
    chunk.forEach((u, j) => {
      const pr = data[`p${j}`];
      if (pr?.url) out.set(u, pr);
    });
  }
  return out;
}

export interface GhComment {
  id: string;
  databaseId: number;
  author: { login: string } | null;
  body: string;
  createdAt: string;
  url: string;
}

interface GhThread {
  id: string;
  isResolved: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  comments: { nodes: (GhComment & { diffHunk: string })[] };
}

interface GhCheck {
  __typename: 'CheckRun' | 'StatusContext';
  databaseId?: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string;
  context?: string;
  state?: string;
  targetUrl?: string;
}

export interface GhPrDetail extends GhPr {
  body: string;
  reviewThreads: { nodes: GhThread[] };
  comments: { nodes: GhComment[] };
  reviews: { nodes: (GhComment & { state: string; submittedAt: string | null; commit: { oid: string } | null })[] };
}

export async function prDetail(repo: string, number: number): Promise<GhPrDetail> {
  const [owner, name] = repo.split('/');
  const data = await graphql<{ repository: { pullRequest: GhPrDetail } }>(
    `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          ${PR_FIELDS}
          body
          reviewThreads(first: 100) {
            nodes {
              id isResolved path line originalLine
              comments(first: 100) { nodes { id databaseId author { login } body createdAt url diffHunk } }
            }
          }
          comments(last: 100) { nodes { id databaseId author { login } body createdAt url } }
          reviews(last: 100) { nodes { id databaseId author { login } body createdAt url state submittedAt commit { oid } } }
        }
      }
    }`,
    { owner, name, number },
  );
  return data.repository.pullRequest;
}

export interface PrFile {
  filename: string;
  status: string;
  patch?: string;
}

export async function prFiles(repo: string, number: number): Promise<PrFile[]> {
  const out: PrFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const files = await rest<PrFile[]>('GET', `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    out.push(...files);
    if (files.length < 100) break;
  }
  return out;
}

/**
 * The threads a review draft is about: the ones I started that are not resolved, whether the draft replies to
 * them or leaves them alone, and any other thread it replies to.
 */
export function draftThreads(d: Pick<GhPrDetail, 'reviewThreads'>, me: string, replied: Set<string>): ReviewThread[] {
  return d.reviewThreads.nodes
    .filter((t) => replied.has(t.id) || (!t.isResolved && t.comments.nodes[0]?.author?.login === me))
    .map((t) => ({
      threadId: t.id,
      path: t.path,
      line: t.line ?? t.originalLine,
      outdated: t.line === null ? 1 : 0,
      diff_hunk: t.comments.nodes[0]?.diffHunk ?? null,
      resolved: t.isResolved,
      url: t.comments.nodes[0]?.url ?? null,
      comments: t.comments.nodes.map((c) => ({ author: c.author?.login ?? 'ghost', at: c.createdAt, body: c.body })),
    }));
}

/**
 * Threads on one of my PRs that wait for me on GitHub: not resolved, and someone else wrote last. A checklist
 * whose boxes are all checked and that says nothing else is settled without a reply.
 */
export function unansweredThreads(d: Pick<GhPrDetail, 'reviewThreads'>, me: string): OpenThread[] {
  const checkedOff = (body: string) => {
    const tasks = parseTasks(body);
    return tasks.length > 0 && tasks.every((t) => t.checked) && !hasProse(body);
  };
  return d.reviewThreads.nodes
    .filter((t) => {
      const cs = t.comments.nodes;
      if (t.isResolved || !cs.length || cs.at(-1)!.author?.login === me) return false;
      const lastMine = cs.findLastIndex((c) => c.author?.login === me);
      return !cs.slice(lastMine + 1).every((c) => checkedOff(c.body));
    })
    .map((t) => {
      const cs = t.comments.nodes;
      return { threadId: t.id, path: t.path, author: cs[0].author?.login ?? null, url: cs.at(-1)!.url };
    });
}

/**
 * The part of a GitHub Actions job log that explains a failure: the step that ended in the first error, from
 * its `##[group]Run` line on, of which at most the last `lines` lines. The end of the whole log is mostly
 * cleanup of later steps, which buries findings such as a linter's. A log without an error keeps its end.
 */
export function failedStepLog(log: string, lines: number): string {
  const all = log.split('\n');
  const error = all.findIndex((l) => l.includes('##[error]'));
  if (error < 0) return all.slice(-lines).join('\n');
  const start = Math.max(
    0,
    all.findLastIndex((l, i) => i < error && l.includes('##[group]Run ')),
  );
  const step = all.slice(start, error + 1);
  return (step.length > lines ? [step[0], '[…]', ...step.slice(-(lines - 2))] : step).join('\n');
}

/** Link to where a review finding points: the diff line, the file line outside the diff, or the thread. */
export function findingUrl(pr: Pick<ReviewPr, 'url' | 'repo' | 'head_sha' | 'review_draft_sha'>, f: Finding): string | null {
  if (f.kind === 'thread_reply') return f.reply_to_db_id ? `${pr.url}#discussion_r${f.reply_to_db_id}` : null;
  if (!f.path) return null;
  if (f.in_diff) return `${pr.url}/files#diff-${createHash('sha256').update(f.path).digest('hex')}R${f.line}`;
  const path = f.path.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${pr.repo}/blob/${pr.review_draft_sha ?? pr.head_sha}/${path}${f.line ? `#L${f.line}` : ''}`;
}

/** Lines on the right side of the diff that a review comment can be attached to. */
export function commentableLines(files: PrFile[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const f of files) {
    const lines = new Set<number>();
    let right = 0;
    for (const l of (f.patch ?? '').split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (hunk) {
        right = Number(hunk[1]);
        continue;
      }
      if (l.startsWith('-')) continue;
      if (l.startsWith('+') || l.startsWith(' ')) lines.add(right++);
    }
    out.set(f.filename, lines);
  }
  return out;
}

export async function resolveThread(threadId: string) {
  await graphql(
    `
      mutation ($id: ID!) {
        resolveReviewThread(input: { threadId: $id }) {
          thread {
            id
          }
        }
      }
    `,
    { id: threadId },
  );
}
