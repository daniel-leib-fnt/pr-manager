import { config } from './config.ts';
import type { TicketDraft } from './model.ts';

/** Jira (Data Center) for follow-up tickets: the daemon creates them, agents only read through their MCP servers. */

export const jiraEnabled = () => !!config.jiraUrl;

export const ticketUrl = (key: string) => `${config.jiraUrl}/browse/${key}`;

async function call<T>(method: string, path: string, body: unknown): Promise<T> {
  if (!config.jiraUrl) throw new Error('Jira is not configured (services.pr-manager.jira.url).');
  const token = process.env.PR_MANAGER_JIRA_TOKEN;
  if (!token) throw new Error('No Jira token: is it in the Secret Service under services.pr-manager.jira.tokenAttributes?');
  const res = await fetch(`${config.jiraUrl}/rest/api/2${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const json = JSON.parse(text) as { errorMessages?: string[]; errors?: Record<string, string> };
      detail = [...(json.errorMessages ?? []), ...Object.entries(json.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ') || detail;
    } catch {
      // not JSON, keep the text
    }
    throw new Error(`Jira ${res.status}: ${detail}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * Creates a task from the draft and links it with "relates to" to each of `related`. A failed link does not undo
 * the ticket: it is returned in `linkErrors`.
 */
export async function createTicket(draft: TicketDraft, related: string[]): Promise<{ key: string; linkErrors: string[] }> {
  const { key } = await call<{ key: string }>('POST', '/issue', {
    fields: {
      project: { key: draft.project },
      issuetype: { name: 'Task' },
      summary: draft.summary,
      description: draft.description,
    },
  });
  const linkErrors: string[] = [];
  for (const other of related) {
    try {
      await call('POST', '/issueLink', { type: { name: 'Relates' }, inwardIssue: { key }, outwardIssue: { key: other } });
    } catch (e) {
      linkErrors.push(`${other}: ${(e as Error).message}`);
    }
  }
  return { key, linkErrors };
}
