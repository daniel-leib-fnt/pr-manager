import type { ChatActivity, ChatStep } from './model.ts';

type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean };

/** The input fields that name what a tool works on, in the order they are looked for. */
const TARGET_KEYS = ['command', 'file_path', 'pattern', 'path', 'url', 'query', 'skill', 'commentId'];

/** `mcp__pr__get_pr` becomes `pr.get_pr`. */
const toolName = (name: string) => name.replace(/^mcp__/, '').replace('__', '.');

function target(input: Record<string, unknown>, root: string): string {
  const key = TARGET_KEYS.find((k) => input[k] !== undefined && input[k] !== '');
  if (!key) return '';
  const text = String(input[key]).replaceAll(`${root}/`, '').replaceAll(root, '.').replace(/\s+/g, ' ').trim();
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/**
 * The activity after one SDK message of a chat turn: a tool call adds a running step, its result marks it done
 * or failed. Paths in the worktree `root` are shown relative to it.
 */
export function advance(activity: ChatActivity, message: unknown, root: string): ChatActivity {
  const m = message as { type?: string; message?: { content?: unknown } };
  const content = m.message?.content;
  if (!Array.isArray(content)) return activity;
  let steps = activity.steps;
  for (const b of content as Block[]) {
    if (m.type === 'assistant' && b.type === 'tool_use' && b.id)
      steps = [...steps, { id: b.id, tool: toolName(String(b.name)), target: target(b.input ?? {}, root), state: 'running' }];
    if (m.type === 'user' && b.type === 'tool_result')
      steps = steps.map((s): ChatStep => (s.id === b.tool_use_id ? { ...s, state: b.is_error ? 'failed' : 'done' } : s));
  }
  return steps === activity.steps ? activity : { ...activity, steps };
}

/** The activity of a turn that ended at `at`; a call that never got its result, as when I stopped the turn, failed. */
export function finish(activity: ChatActivity, at: string): ChatActivity {
  return { ...activity, ended_at: at, steps: activity.steps.map((s) => (s.state === 'running' ? { ...s, state: 'failed' } : s)) };
}
