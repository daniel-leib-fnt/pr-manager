/**
 * The data model: database rows, their state machines, and the JSON the HTTP API answers with.
 * Types only and no imports, because the web app compiles this file too (`web/src/app/api.ts`).
 */

export type RoleName = 'own' | 'review';
export type PrState = 'open' | 'merged' | 'closed' | 'dropped';
export type ReviewState = 'none' | 'draft' | 'submitted';
export type Verdict = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

/** What every pull request has, whatever its role. Table `prs`. */
export interface PrBase {
  id: number;
  url: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  role: RoleName;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  is_cross_repo: number;
  is_draft: number;
  state: PrState;
  gh_updated_at: string;
  check_state: string | null;
  summary: string | null;
  worktree: string | null;
  session_id: string | null;
  paused: number;
  blocked: string | null;
  agent_running: number;
  dirty_by_agent: number;
  interrupted: number;
  ignored: number;
  /** Why the worktree of a merged PR was kept instead of removed; null otherwise. */
  kept: string | null;
  /** The session of my chat about the PR, forked from the working session; null while there is no chat. */
  chat_session_id: string | null;
  created_at: string;
}

/** What only one of my own PRs has: the open batch, its self-review and the merge state. Table `own_prs`. */
export interface OwnFields {
  /** The head the open batch started from; null while no batch is open. */
  batch_head_sha: string | null;
  last_event_at: string | null;
  ci_attempts: number;
  /** 1 while GitHub reports the PR as approved and mergeable. */
  ready: number;
  /** The worktree HEAD the self-review of the open batch ran on, or is about to run on. */
  self_review_sha: string | null;
  /** null: no review yet, or one is queued; passed: the batch may be pushed; failed: the push waits for me. */
  self_review_state: 'passed' | 'failed' | null;
  /** JSON `SelfReview` of the last review of the open batch. */
  self_review_result: string | null;
  /** Correction rounds the self-review sent back to the agent in the open batch. */
  self_review_round: number;
  /** JSON `OpenThread[]`: review threads open on GitHub without my reply, as of the last ingest; null before the first. */
  open_threads: string | null;
  /** When I last followed up on a PR that waited too long; the wait counts from here or the last GitHub activity. */
  nudged_at: string | null;
  /** GitHub id of my open "Final review" comment on this PR; null when none is open. */
  final_review_id: number | null;
  /** The head `closeBatch` pushed for the batch whose pushed changes are not yet reported; null otherwise. */
  pushed_sha: string | null;
}

/** What only a PR I review has: the review draft and what I submitted. Table `review_prs`. */
export interface ReviewFields {
  in_review_search: number;
  review_state: ReviewState;
  review_verdict: Verdict | null;
  review_body: string | null;
  /** The commit the review draft was written for. */
  review_draft_sha: string | null;
  reviewed_sha: string | null;
  reviewed_at: string | null;
  review_out_of_date: number;
  /** JSON `ReviewThread[]`: the threads my review draft is about, as they were when the agent last wrote to it. */
  review_threads: string | null;
  /** When the poll first saw the current head; a build that has not started long after it is not coming. */
  head_seen_at: string | null;
  /** 1 when I started the review of the current head without a build; a new head resets it. */
  review_without_build: number;
  /** GitHub id of my "Review in progress" task comment on this PR; null when there is none. */
  review_task_id: number | null;
  /** 1 while the box of my "Review in progress" task is open. */
  review_task_open: number;
}

export type OwnPr = PrBase & OwnFields & { role: 'own' };
export type ReviewPr = PrBase & ReviewFields & { role: 'review' };
/** A row of the view `pr_view`: the base joined with the fields of its role. */
export type Pr = OwnPr | ReviewPr;
/** Every column a PR can have, for updates. */
export type PrFields = PrBase & OwnFields & ReviewFields;

// self_review: findings of the self-review on the open batch, handed back to the agent as an accepted item.
export type CommentKind = 'thread' | 'issue_comment' | 'review_body' | 'ci' | 'instruction' | 'conflict' | 'self_review';
// new: not triaged yet; fixed: changed locally (or a reply that keeps the thread open), waiting for push;
// proposal: waiting for a decision, possibly pre-decided by the agent; accepted: decided, agent has to implement
// or write the reply (see `decision`);
// skipped: I skipped (no reason) or rejected (reason = reply), waiting for push; done: finished; gone: deleted on GitHub.
export type CommentState = 'new' | 'fixed' | 'proposal' | 'accepted' | 'skipped' | 'done' | 'gone';
export type Decision = 'accept' | 'reject' | 'reply' | 'skip' | 'ticket';

/** What a follow-up ticket is created from: the preview I approve. */
export interface TicketDraft {
  project: string;
  summary: string;
  /** Jira wiki markup. */
  description: string;
}

/**
 * A follow-up ticket of a comment: the draft, and once the daemon created it, its key and link. `error` is why the
 * last creation failed; the item then waits for me again.
 */
export interface Ticket extends TicketDraft {
  key?: string;
  url?: string;
  error?: string;
}
export type RiskClass = 'local' | 'contained' | 'structural';
export type Confidence = 'high' | 'medium' | 'low';

export interface Comment {
  id: number;
  pr_id: number;
  kind: CommentKind;
  gh_key: string;
  thread_id: string | null;
  reply_to_db_id: number | null;
  last_seen_gh_id: string | null;
  author: string | null;
  body: string;
  path: string | null;
  line: number | null;
  /** 1 when the commented line no longer exists at the PR head; `line` is then the line at the commented commit. */
  outdated: number;
  /** GitHub's diff hunk ending at the commented line, for the code excerpt when the worktree cannot provide it. */
  diff_hunk: string | null;
  url: string | null;
  state: CommentState;
  proposal: string | null;
  reply_draft: string | null;
  /** 1 when I wrote the reply myself; any other reply carries the reply header. */
  reply_edited: number;
  skip_reason: string | null;
  /**
   * Accept implements the proposal; reject and reply change no code, the agent only writes the reply; skip posts
   * nothing; ticket creates a follow-up ticket, and the reply names it. On a proposal it is the agent's
   * pre-decision (null: the agent leaves it to me; never ticket); after the submit, mine.
   */
  decision: Decision | null;
  /** JSON `Ticket`: the follow-up ticket the agent suggested or I decided on. */
  ticket: string | null;
  auto: number;
  /** With autonomy: risk class, confidence and reason the agent gave for a proposal that changes code. */
  risk: RiskClass | null;
  confidence: Confidence | null;
  reason: string | null;
  /** 1 when the standing decision is the agent's pre-decision, taken without me submitting the batch. */
  by_agent: number;
  note: string | null;
  /** Text of the checklist line this item stands for; null for a whole comment. */
  task: string | null;
  /** JSON TaskSource of the comment holding the checklist line. */
  task_source: string | null;
  /** 1 when the reply asks the reviewer to clarify: no box is checked and the thread stays unresolved. */
  clarify: number;
  created_at: string;
  updated_at: string;
}

export interface Question {
  id: number;
  pr_id: number;
  comment_id: number | null;
  question: string;
  options: string | null;
  /** My answer; on a withdrawn question, the agent's reason. */
  answer: string | null;
  // open: waits for my answer; answered: the next run takes the answer to the agent; sent: the agent has it;
  // withdrawn: the agent took it back because a push settled it.
  state: 'open' | 'answered' | 'sent' | 'withdrawn';
  created_at: string;
}

/** action: I have to do or check something; info: I should know it and nothing is left for me to do. */
export type FollowUpSeverity = 'info' | 'action';

/**
 * A note from the agent: something it could not do or check and leaves to me (action), or something I should
 * know (info). It holds nothing back; open: waits for me to tick it off; done: I did. Only an open `action`
 * keeps the PR with me; an `info` shows on the PR page only.
 */
export interface FollowUp {
  id: number;
  pr_id: number;
  comment_id: number | null;
  text: string;
  severity: FollowUpSeverity;
  state: 'open' | 'done';
  created_at: string;
}

export interface Finding {
  id: number;
  pr_id: number;
  kind: 'finding' | 'thread_reply';
  path: string | null;
  line: number | null;
  thread_id: string | null;
  reply_to_db_id: number | null;
  in_diff: number;
  /** 1 on a thread reply that says the new head settles my point: the thread is resolved when I submit the review. */
  resolve: number;
  body: string;
  /** One line on a finding, for my "Review in progress" task; null on thread replies and on findings from before it existed. */
  summary: string | null;
  state: 'draft' | 'skipped' | 'submitted';
  created_at: string;
}

export type WorkKind = 'summarize' | 'comments' | 'answers' | 'review' | 'followup_review' | 'self_review' | 'close_batch';

export interface WorkItem {
  id: number;
  pr_id: number;
  kind: WorkKind;
  payload: string | null;
  state: 'queued' | 'in_progress' | 'done' | 'failed';
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type BatchStatus = 'none' | 'open' | 'closable';

/** What a self-review session reports about the open batch. */
export interface SelfReviewResult {
  riskClass: RiskClass;
  verdict: 'pass' | 'changes';
  route?: 'auto-fixable' | 'escalate';
  summary: string;
  findings: { path?: string; line?: number; body: string }[];
}

/** `self_review_result` as stored: the report, if the session gave one, and why the review did not pass. */
export type SelfReview = Partial<SelfReviewResult> & { reason: string | null };

/** A review thread my review draft is about, as stored in `review_threads`. */
export interface ReviewThread {
  threadId: string;
  path: string;
  line: number | null;
  /** 1 when the commented line no longer exists at the PR head. */
  outdated: number;
  diff_hunk: string | null;
  resolved: boolean;
  url: string | null;
  comments: { author: string; at: string; body: string }[];
}

/** A review thread on one of my PRs that is not resolved and whose last comment is not mine. */
export interface OpenThread {
  threadId: string;
  path: string;
  author: string | null;
  url: string | null;
}

// --- HTTP API ---------------------------------------------------------------------------------

/** A few lines of the file a comment or finding points to, read from the PR's worktree. */
export interface Excerpt {
  /** Number of the first line in `text`, 1-based. */
  start: number;
  line: number;
  text: string;
}

export type Group = 'ready' | 'needs_me' | 'working' | 'queued' | 'push' | 'out_of_date' | 'waiting' | 'ignored' | 'closed';

/** What the dashboard gets on top of the row, for both roles. */
export interface SummaryFields {
  group: Group;
  running: boolean;
  /** `followUps` counts the open follow-ups of severity `action`. */
  counts: { proposals: number; questions: number; pending: number; findings: number; followUps: number };
  /** A review that is held back until the build is green. */
  waitingForBuild: boolean;
  /** A review held back although no build ran for its head long after the push: it waits for me, not for CI. */
  noBuild: boolean;
  batch: BatchStatus;
  /**
   * Threads open on GitHub without my reply that nothing in pr-manager handles any more, for example ones I
   * skipped. They keep the PR with me until they are answered or resolved on GitHub, or I hand them back (their `done` items become `new` again).
   */
  openThreads: OpenThread[];
  /** Since when the PR waits on others: its last activity on GitHub, or my last follow-up. */
  waitingSince: string | null;
  /** My PR waited on others too long (setting `waitingNudgeDays`): I follow up with the reviewers. */
  nudge: boolean;
  /** Unchecked task lines that pr-manager knows of: checklist lines of comments on the PR not yet checked off, and my open final review. */
  openTasks: number;
  /** The `autonomy` setting applies to this PR: the agent decides alone and reports in my final review. Always false for reviews. */
  autonomy: boolean;
  /** An open box of mine on the PR holds its merge back: my "Review in progress" task. Always false for my PRs. */
  mergeBlocked: boolean;
}

/** The part of the summary that each role computes. */
export type RoleSummary = Pick<
  SummaryFields,
  'waitingForBuild' | 'noBuild' | 'batch' | 'openThreads' | 'waitingSince' | 'nudge' | 'openTasks' | 'autonomy' | 'mergeBlocked'
>;

export type OwnPrSummary = OwnPr & SummaryFields;
export type ReviewPrSummary = Omit<ReviewPr, 'review_threads'> & SummaryFields;
export type PrSummary = OwnPrSummary | ReviewPrSummary;

export type CommentView = Comment & { excerpt: Excerpt | null };
export type FindingView = Finding & { url: string | null; excerpt: Excerpt | null };
export type ReviewThreadView = Omit<ReviewThread, 'diff_hunk'> & { excerpt: Excerpt | null };

export interface PrDetail {
  pr: PrSummary;
  comments: CommentView[];
  questions: Question[];
  followUps: FollowUp[];
  findings: FindingView[];
  threads: ReviewThreadView[];
  /** The tickets of my PR, from the `relates-to:` footers of its commits; null when follow-up tickets are off. */
  ticketKeys: string[] | null;
  work: WorkItem[];
}

export interface Setting {
  key: string;
  group: string;
  label: string;
  help: string | null;
  type: 'number' | 'boolean' | 'string' | 'text' | 'list' | 'map' | 'enum' | 'multi' | 'days';
  options: { value: string; label: string }[] | null;
  value: unknown;
  source: 'override' | 'nix' | 'default';
  nixValue: unknown;
  defaultValue: unknown;
}

export interface NixOnly {
  label: string;
  value: string;
  option: string;
}

export interface DeniedCall {
  at: string;
  pr: string;
  tool: string;
  detail: string;
  rule: string;
}

/** An event of `/api/events`: a PR changed, an agent message arrived, or a tool call was denied. */
/**
 * What a chat about a PR settled on: an instruction for the agent, and changes to the open decisions in the
 * shape of the PR's role. The daemon applies it when I accept the card.
 */
export interface ChatCard {
  instruction: string;
  /** The role's changes, as the agent passed them to `settle`. */
  changes: Record<string, unknown>;
  /** One line per change, for the card. */
  items: { label: string; text: string }[];
  /** The entries the changes refer to, as they were; the card is out of date once they differ. */
  snapshot: string;
}

// open: waits for me; applied: taken over (the chat is gone right after); discarded: I or a later card dropped it;
// stale: the entries it refers to changed before I accepted it.
export type CardState = 'open' | 'applied' | 'discarded' | 'stale';

/** One message of my chat about a PR. `daemon` messages tell the chat what happened, such as a card out of date. */
export interface ChatMessage {
  id: number;
  pr_id: number;
  author: 'me' | 'agent' | 'daemon';
  text: string;
  /** JSON `ChatCard` on a message that carries one. */
  card: string | null;
  card_state: CardState | null;
  /** JSON `ChatActivity` on the answer of a turn that used tools. */
  activity: string | null;
  created_at: string;
}

/** One tool call of a chat turn. */
export interface ChatStep {
  /** The id of the tool call, which its result names. */
  id: string;
  /** The tool's name; an MCP tool as `server.tool`. */
  tool: string;
  /** What the call works on (a file, a pattern, a command), relative to the worktree; empty when its input names nothing. */
  target: string;
  /** A call still running when the turn ended counts as failed. */
  state: 'running' | 'done' | 'failed';
}

/** The tool calls of a chat turn: shown live while it runs and kept with its answer. */
export interface ChatActivity {
  started_at: string;
  /** null while the turn runs. */
  ended_at: string | null;
  steps: ChatStep[];
}

/** The chat turn that runs now: its tool calls and its text so far. */
export interface ChatLive {
  activity: ChatActivity;
  text: string;
}

export interface LiveEvent {
  type: 'pr' | 'message' | 'denied' | 'chat';
  prId: number;
  /** On `message`: an SDK message of the working session. */
  message?: unknown;
  /** On `chat`: the turn that runs, after each of its messages. */
  live?: ChatLive;
  tool?: string;
  detail?: string;
  at?: string;
}
