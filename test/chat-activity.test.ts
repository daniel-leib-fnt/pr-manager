import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance, finish } from '../server/chat-activity.ts';
import type { ChatActivity } from '../server/model.ts';

const ROOT = '/work/skalos.worktrees/pr-4182';
const start: ChatActivity = { started_at: '2026-12-10T09:00:00.000Z', ended_at: null, steps: [] };
const call = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const result = (id: string, isError = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: '' }] },
});

test('a tool call adds a running step that names its target relative to the worktree', () => {
  const a = advance(start, call('t1', 'Read', { file_path: `${ROOT}/asset/AssetRepository.java` }), ROOT);
  assert.deepEqual(a.steps, [{ id: 't1', tool: 'Read', target: 'asset/AssetRepository.java', state: 'running' }]);
  assert.equal(advance(a, call('t2', 'Grep', { pattern: 'findByTenant', path: ROOT }), ROOT).steps[1]?.target, 'findByTenant');
});

test('an MCP tool shows as server.tool, and a call without a target has an empty one', () => {
  const a = advance(start, call('t1', 'mcp__pr__get_pr', {}), ROOT);
  assert.deepEqual(a.steps[0], { id: 't1', tool: 'pr.get_pr', target: '', state: 'running' });
});

test('a result marks its own call done or failed, also when parallel calls finish out of order', () => {
  let a = advance(start, call('t1', 'Read', { file_path: 'a' }), ROOT);
  a = advance(a, call('t2', 'Bash', { command: 'git log\n-5' }), ROOT);
  a = advance(a, result('t2', true), ROOT);
  assert.deepEqual(
    a.steps.map((s) => [s.id, s.state, s.target]),
    [
      ['t1', 'running', 'a'],
      ['t2', 'failed', 'git log -5'],
    ],
  );
  assert.equal(advance(a, result('t1'), ROOT).steps[0]?.state, 'done');
});

test('a message without tool calls leaves the activity as it is', () => {
  assert.equal(advance(start, { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } }, ROOT), start);
  assert.equal(advance(start, { type: 'result' }, ROOT), start);
});

test('a finished turn has an end, and a call still running then failed', () => {
  const a = finish(advance(start, call('t1', 'Read', { file_path: 'a' }), ROOT), '2026-12-10T09:00:38.000Z');
  assert.equal(a.ended_at, '2026-12-10T09:00:38.000Z');
  assert.equal(a.steps[0]?.state, 'failed');
});
