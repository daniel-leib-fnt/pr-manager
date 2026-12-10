import type { Db } from '../db.ts';
import { prCommitMessages } from '../github.ts';
import { createTicket, ticketUrl } from '../jira.ts';
import type { Comment, OwnPr, Ticket, TicketDraft } from '../model.ts';
import { notify } from '../notify.ts';
import { prName, prUrl } from '../prs.ts';
import { cleanDraft, relatedTickets, ticketDraftError, ticketOf } from '../ticket.ts';
import { changed, errorMessage } from '../util.ts';

/** The tickets of a PR by its head: the commits change only with a new head. */
const keysByHead = new Map<string, string[]>();

/** The tickets of my PR, from the `relates-to:` footers of its commits, in commit order. */
export async function relatedTicketsOf(pr: Pick<OwnPr, 'id' | 'repo' | 'number' | 'head_sha'>): Promise<string[]> {
  const key = `${pr.id}:${pr.head_sha}`;
  const known = keysByHead.get(key);
  if (known) return known;
  const keys = relatedTickets(await prCommitMessages(pr.repo, pr.number));
  keysByHead.set(key, keys);
  return keys;
}

/**
 * Creates the follow-up tickets I approved, each linked to every ticket of the PR. A comment that already has a
 * ticket keeps it, so a decision taken again never creates a second one. A failure is kept on the comment with
 * the draft, so that the item waits for me with both. Returns the ids of the comments that have their ticket.
 */
export async function createTickets(db: Db, pr: OwnPr, entries: { comment: Comment; draft: TicketDraft }[]): Promise<Set<number>> {
  const done = new Set<number>();
  if (!entries.length) return done;
  let related: string[] | undefined;
  for (const { comment, draft } of entries) {
    const existing = ticketOf(comment);
    if (existing?.key) {
      done.add(comment.id);
      continue;
    }
    const clean = cleanDraft(draft);
    const save = (t: Ticket) => db.update('comments', comment.id, { ticket: JSON.stringify(t) });
    // A draft I can fix on the card needs no notification: the card shows the error right after the submit.
    const invalid = ticketDraftError(clean);
    if (invalid) {
      save({ ...clean, error: invalid });
      continue;
    }
    try {
      related ??= await relatedTicketsOf(pr);
      const { key, linkErrors } = await createTicket(clean, related);
      const error = linkErrors.length ? `${key} created, but not linked: ${linkErrors.join('; ')}` : undefined;
      save({ ...clean, key, url: ticketUrl(key), ...(error ? { error } : {}) });
      if (error) notify('error', `Ticket not linked: ${prName(pr)}`, error, prUrl(pr), `ticket:${comment.id}`);
      done.add(comment.id);
    } catch (e) {
      const error = errorMessage(e);
      save({ ...clean, error });
      notify('error', `Ticket not created: ${prName(pr)}`, error, prUrl(pr), `ticket:${comment.id}`);
    }
  }
  changed(pr.id);
  return done;
}
