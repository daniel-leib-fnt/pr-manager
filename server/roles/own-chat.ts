import { z } from 'zod';
import { botBody, botThread } from '../bot-comment.ts';
import type { Db } from '../db.ts';
import type { Comment, Decision, OwnPr, SelfReview } from '../model.ts';
import { decide } from './own-batch.ts';
import { describeOwn } from './own-tools.ts';
import type { RoleChat } from './role.ts';

interface Change {
  commentId: number;
  decision: Decision;
  proposal?: string;
  reply?: string;
}

const changesOf = (changes: Record<string, unknown>) => (changes['decisions'] ?? []) as Change[];

const LABEL: Record<Decision, string> = { accept: 'Accept', reject: 'Reject', reply: 'Reply', skip: 'Skip' };

/** The proposal a change refers to; throws for the chat when it is not an open decision of this PR. */
function proposalOf(db: Db, pr: OwnPr, id: number): Comment {
  const c = db.comment(id);
  if (!c || c.pr_id !== pr.id || c.state !== 'proposal') throw new Error(`Comment ${id} is not an open decision of this PR.`);
  return c;
}

/** A chat on my PR settles open proposals: like my submit, but with the reply we agreed on as the basis of the agent's reply. */
export const ownChat: RoleChat<OwnPr> = {
  async describe(ctx) {
    const proposals = ctx.db.comments(ctx.prId).filter((c) => c.state === 'proposal');
    return {
      role: 'my pull request',
      decisions: proposals.map((c) => ({
        commentId: c.id,
        kind: c.kind,
        author: c.author,
        path: c.path,
        line: c.line,
        url: c.url,
        conversation: c.kind === 'thread' ? botThread(c.body) : botBody(c.author, c.body),
        ...(c.task ? { checklistItem: c.task } : {}),
        proposal: c.proposal,
        predecision: c.decision,
        ...(c.reason ? { agentReason: c.reason } : {}),
      })),
      inProgress: (await describeOwn(ctx)).openItems,
    };
  },

  status(_db, pr) {
    const result = pr.self_review_result ? (JSON.parse(pr.self_review_result) as SelfReview) : null;
    return {
      batchStartedFrom: pr.batch_head_sha,
      pushedHeadNotYetReported: pr.pushed_sha,
      selfReview: pr.self_review_sha
        ? {
            commit: pr.self_review_sha,
            state: pr.self_review_state ?? 'pending',
            ...(pr.self_review_state === 'failed'
              ? {
                  meaning:
                    'The push of the open batch waits for me: I repeat the review or push anyway on the dashboard. A new commit, such as the fix the agent makes for an instruction, gets a new review.',
                }
              : {}),
            correctionRounds: pr.self_review_round,
            ...result,
          }
        : null,
      ciFixAttempts: pr.ci_attempts,
      approvedAndMergeable: !!pr.ready,
      finalReviewWaitingForMyTick: pr.final_review_id ? `${pr.url}#issuecomment-${pr.final_review_id}` : null,
      nudgedAt: pr.nudged_at,
    };
  },

  shape: {
    decisions: z
      .array(
        z.object({
          commentId: z.number(),
          decision: z.enum(['accept', 'reject', 'reply', 'skip']),
          proposal: z.string().optional(),
          reply: z.string().optional(),
        }),
      )
      .optional(),
  },

  help: 'decisions: one entry per open decision (`decisions` of get_pr) that we settled. accept: the agent implements the proposal; pass `proposal` when we changed it. reject: no code change, the thread is resolved with the reply. reply: no code change, the thread stays open. skip: nothing is posted. `reply`, required except for skip: the reply to the author of the comment, with the reasoning we agreed on, in the language of the comment; the agent writes its final reply from it and adds what it changed. Decisions we did not talk about stay open.',

  items(db, pr, changes) {
    return changesOf(changes).map((d) => {
      const c = proposalOf(db, pr, d.commentId);
      if (d.decision !== 'skip' && !d.reply?.trim()) throw new Error(`Comment ${d.commentId}: a ${d.decision} needs the reply.`);
      const where = c.path ? `${c.path}:${c.line}` : `comment of ${c.author ?? 'unknown'}`;
      const text =
        d.decision === 'skip'
          ? 'Nothing is posted.'
          : d.decision === 'accept'
            ? `${d.proposal ?? c.proposal ?? ''}\n\n${d.reply}`
            : d.reply!;
      return { label: `${LABEL[d.decision]} · ${where}`, text: text.trim() };
    });
  },

  snapshot(db, pr, changes) {
    return JSON.stringify(
      changesOf(changes).map((d) => {
        const c = db.comment(d.commentId);
        return c?.pr_id === pr.id ? [c.id, c.state, c.proposal, c.decision] : [d.commentId];
      }),
    );
  },

  apply(db, pr, changes) {
    for (const d of changesOf(changes)) {
      const c = proposalOf(db, pr, d.commentId);
      // Without a reply of mine every decision but skip waits for the agent, which then finds the agreed reply.
      decide(db, c, d.decision, d.proposal ?? c.proposal, null);
      if (d.decision !== 'skip') db.update('comments', c.id, { reply_draft: d.reply!.trim() });
    }
  },
};
