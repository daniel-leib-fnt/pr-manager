import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { type Options, type SDKResultMessage, createSdkMcpServer, deleteSession, query } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { AGENT_TOOL_SERVER, dashboardTool, def, fail, getPrTool, ok, toolContext } from './agent-tools.ts';
import { advance, finish } from './chat-activity.ts';
import type { Db } from './db.ts';
import { ensureWorktree } from './git.ts';
import type { ChatActivity, ChatCard, ChatLive, ChatMessage, Pr } from './model.ts';
import { prName } from './prs.ts';
import { instruct, roleOf } from './roles/index.ts';
import { FILE_TOOLS, READ_DENY, READ_TOOLS, sessionError, sessionOptions } from './session.ts';
import { chatPrompt, setting } from './settings.ts';
import { bus, changed, errorMessage } from './util.ts';

/** What a chat may use besides reading: pages linked in comments, and my skills such as `grilling`. */
const CHAT_TOOLS = [...READ_TOOLS, 'WebFetch', 'Skill', `mcp__${AGENT_TOOL_SERVER}`];

export type Chat = ReturnType<typeof createChat>;

/**
 * My chat about a PR: a read-only session, forked from the working session when there is one, in which I ask
 * questions until we agree. The agreement comes back as a card (`settle`); accepting it changes the open
 * decisions, sends the instruction to the agent and ends the chat. It runs beside the queue: it neither waits
 * for a session slot nor marks the PR as running.
 */
export function createChat({ db }: { db: Db }) {
  /** Chat turns in flight, keyed by PR id; one per PR. `live` is what the turn did so far. */
  const running = new Map<number, { abort: AbortController; live: ChatLive }>();

  const say = (prId: number, author: ChatMessage['author'], text: string, card?: ChatCard, activity?: ChatActivity) =>
    db.insert('chat_messages', {
      pr_id: prId,
      author,
      text,
      card: card ? JSON.stringify(card) : null,
      card_state: card ? 'open' : null,
      activity: activity ? JSON.stringify(activity) : null,
    });

  /** The worktree the chat reads; a PR without one gets it like before its first run. */
  async function worktree(pr: Pr): Promise<string> {
    if (pr.worktree && existsSync(pr.worktree)) return pr.worktree;
    const path = await ensureWorktree(pr);
    db.updatePr(pr.id, { worktree: path });
    return path;
  }

  /** The `settle` tool of one turn; the card waits in `pending` so that it follows the turn's text. */
  function settleTool(pr: Pr, pending: { card?: ChatCard }) {
    const role = roleOf(pr);
    return def(
      'settle',
      `Records what we agreed on, as a card I accept or discard. instruction: what my agent does next and why, on its own, since the agent never sees this chat. ${role.chat.help}`,
      { instruction: z.string(), ...role.chat.shape },
      async (input: Record<string, unknown>) => {
        const { instruction, ...changes } = input as { instruction: string } & Record<string, unknown>;
        if (!instruction.trim()) return fail('The instruction is empty.');
        const current = db.pr(pr.id)!;
        try {
          const items = role.chat.items(db, current, changes);
          pending.card = { instruction: instruction.trim(), changes, items, snapshot: role.chat.snapshot(db, current, changes) };
        } catch (e) {
          return fail(errorMessage(e));
        }
        return ok('The card is ready and shows when your turn ends. End your turn now with one short sentence.');
      },
    );
  }

  async function turn(start: Pr, prompt: string) {
    const abort = new AbortController();
    const texts: string[] = [];
    let activity: ChatActivity = { started_at: new Date().toISOString(), ended_at: null, steps: [] };
    const turnState = { abort, live: { activity, text: '' } };
    running.set(start.id, turnState);
    changed(start.id);
    const pending: { card?: ChatCard } = {};
    const fresh = !start.chat_session_id;
    let error: string | undefined;
    try {
      const path = await worktree(start);
      const pr = db.pr(start.id)!;
      const role = roleOf(pr);
      // The first message forks the working session, so the chat knows what the agent did and why.
      const sessionId = pr.chat_session_id ?? randomUUID();
      const session: Options = pr.chat_session_id
        ? { resume: sessionId }
        : pr.session_id
          ? { resume: pr.session_id, forkSession: true, sessionId }
          : { sessionId };
      db.updatePr(pr.id, { chat_session_id: sessionId });
      const ctx = toolContext(db, pr.id);
      const model = setting('model').trim();
      const options: Options = {
        ...sessionOptions(pr, path, ' chat', abort),
        ...session,
        permissionMode: 'default',
        ...(model ? { model } : {}),
        allowedTools: CHAT_TOOLS,
        disallowedTools: ['AskUserQuestion', ...FILE_TOOLS],
        settings: { permissions: { deny: READ_DENY } },
        mcpServers: {
          [AGENT_TOOL_SERVER]: createSdkMcpServer({
            name: AGENT_TOOL_SERVER,
            version: '1.0.0',
            tools: [
              getPrTool(ctx, () => role.chat.describe(ctx)),
              dashboardTool(ctx, () => {
                const current = db.pr(pr.id)!;
                return { ...role.summary(db, current), ...role.chat.status(db, current) };
              }),
              settleTool(pr, pending),
            ],
          }),
        },
        canUseTool: async (name) => ({
          behavior: 'deny',
          message: `${name} is not allowed in this chat: it only reads. Continue without it.`,
        }),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: chatPrompt() },
      };
      let result: SDKResultMessage | undefined;
      for await (const message of query({ prompt, options })) {
        if (message.type === 'assistant')
          for (const b of message.message.content) if (b.type === 'text' && b.text.trim()) texts.push(b.text.trim());
        if (message.type === 'result') result = message;
        activity = advance(activity, message, path);
        turnState.live = { activity, text: texts.join('\n\n') };
        bus.emit('event', { type: 'chat', prId: pr.id, live: turnState.live });
      }
      error = abort.signal.aborted ? undefined : sessionError('chat', result);
    } catch (e) {
      error = abort.signal.aborted ? undefined : errorMessage(e);
    }
    running.delete(start.id);
    // A first turn that failed leaves no session to resume; the next message starts afresh.
    if (error && fresh) db.updatePr(start.id, { chat_session_id: null });
    // A chat I ended while it answered is gone; nothing of its turn is kept.
    if (db.chatMessages(start.id).length) {
      if (texts.length || activity.steps.length)
        say(
          start.id,
          'agent',
          texts.join('\n\n'),
          undefined,
          activity.steps.length ? finish(activity, new Date().toISOString()) : undefined,
        );
      if (pending.card) {
        db.run(`UPDATE chat_messages SET card_state = 'discarded' WHERE pr_id = ? AND card_state = 'open'`, start.id);
        say(start.id, 'agent', '', pending.card);
      }
      if (abort.signal.aborted) say(start.id, 'daemon', 'Stopped.');
      if (error) say(start.id, 'daemon', `The chat failed: ${error}`);
    }
    if (error) console.warn(`chat on ${prName(start)}: ${error}`);
    changed(start.id);
  }

  function start(pr: Pr, prompt: string) {
    void turn(pr, prompt).catch((e) => console.error(`chat on ${prName(pr)}:`, e));
  }

  /** Ends the chat: its messages and its session go, the next message starts a new one. */
  async function end(pr: Pr) {
    running.get(pr.id)?.abort.abort();
    const { chat_session_id: sessionId, worktree } = db.pr(pr.id) ?? pr;
    db.transaction(() => {
      db.run('DELETE FROM chat_messages WHERE pr_id = ?', pr.id);
      db.updatePr(pr.id, { chat_session_id: null });
    });
    if (sessionId && worktree)
      await deleteSession(sessionId, { dir: worktree }).catch((e) =>
        console.warn(`delete chat session of ${prName(pr)}: ${errorMessage(e)}`),
      );
    changed(pr.id);
  }

  function openCard(pr: Pr, id: number): { message: ChatMessage; card: ChatCard } {
    const message = db.chatMessages(pr.id).find((m) => m.id === id);
    if (!message?.card || message.card_state !== 'open') throw new Error('This card is no longer open.');
    return { message, card: JSON.parse(message.card) as ChatCard };
  }

  return {
    stopAll() {
      for (const { abort } of running.values()) abort.abort();
    },

    messages: (pr: Pr) => ({ messages: db.chatMessages(pr.id), live: running.get(pr.id)?.live ?? null }),

    send(pr: Pr, text: string) {
      if (pr.state !== 'open') throw new Error('A closed PR has no chat.');
      if (running.has(pr.id)) throw new Error('The chat is still answering.');
      say(pr.id, 'me', text);
      start(pr, text);
    },

    stop(pr: Pr) {
      running.get(pr.id)?.abort.abort();
    },

    end,

    /** I discarded a card; the chat goes on. */
    discardCard(pr: Pr, id: number) {
      openCard(pr, id);
      db.update('chat_messages', id, { card_state: 'discarded' });
      changed(pr.id);
    },

    /**
     * Applies an accepted card: the role's changes, then the instruction, which the agent takes up when it is
     * next in line. A card whose entries changed since is not applied in part: the chat settles anew.
     */
    async accept(pr: Pr, id: number) {
      if (running.has(pr.id)) throw new Error('Wait until the chat has answered.');
      const { card } = openCard(pr, id);
      const role = roleOf(pr);
      if (role.chat.snapshot(db, pr, card.changes) !== card.snapshot) {
        db.update('chat_messages', id, { card_state: 'stale' });
        const note = 'The card is out of date: an entry it changes was decided or edited since. Settle again on the current state.';
        say(pr.id, 'daemon', note);
        start(pr, note);
        return { stale: true };
      }
      await role.chat.prepare?.(db, pr, card.changes);
      db.transaction(() => {
        role.chat.apply(db, pr, card.changes);
        db.update('chat_messages', id, { card_state: 'applied' });
      });
      instruct(db, db.pr(pr.id)!, card.instruction);
      await end(pr);
      return { stale: false };
    },
  };
}
