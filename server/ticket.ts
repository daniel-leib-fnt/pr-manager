import type { Comment, Ticket, TicketDraft } from './model.ts';

/** The rules of follow-up tickets, as pure functions. */

const FOOTER = /^relates-to:\s*([A-Z][A-Z0-9_]*-\d+)\s*$/gim;

/** The ticket keys of the `relates-to:` footers of the commit messages, in commit order, each once. */
export function relatedTickets(messages: string[]): string[] {
  const keys = messages.flatMap((m) => [...m.matchAll(FOOTER)].map((x) => x[1].toUpperCase()));
  return [...new Set(keys)];
}

/** The kinds of item a follow-up ticket can answer: what a person wrote on the PR. */
export const TICKETABLE = new Set(['thread', 'issue_comment', 'review_body']);

/** The project of a key such as `SKALOS-1234`. */
export const projectOf = (key: string) => key.slice(0, key.lastIndexOf('-'));

/** Why a draft cannot be created, or null when it can. */
export function ticketDraftError(d: Partial<TicketDraft> | undefined): string | null {
  if (!d) return 'The ticket draft is missing.';
  if (!/^[A-Z][A-Z0-9_]+$/.test(d.project?.trim() ?? '')) return 'The ticket needs a Jira project key, such as SKALOS.';
  if (!d.summary?.trim()) return 'The ticket needs a summary.';
  if (/[\r\n]/.test(d.summary.trim())) return 'The ticket summary has to be one line.';
  return null;
}

/** The draft as it is created: trimmed. */
export const cleanDraft = (d: Partial<TicketDraft>): TicketDraft => ({
  project: (d.project ?? '').trim().toUpperCase(),
  summary: (d.summary ?? '').trim(),
  description: (d.description ?? '').trim(),
});

export const ticketOf = (c: Pick<Comment, 'ticket'>): Ticket | null => (c.ticket ? (JSON.parse(c.ticket) as Ticket) : null);
