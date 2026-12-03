import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commentExcerpts, cut, excerpt, fromHunk } from '../server/excerpt.ts';

const file = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].join('\n');

test('three lines of context on each side, clipped at the file edges', () => {
  assert.deepEqual(cut(file, 5), { start: 2, line: 5, text: 'b\nc\nd\ne\nf\ng\nh' });
  assert.deepEqual(cut(file, 1), { start: 1, line: 1, text: 'a\nb\nc\nd' });
  assert.deepEqual(cut(file, 9), { start: 6, line: 9, text: 'f\ng\nh\ni' });
});

test('no excerpt for a line the file does not have', () => {
  assert.equal(cut(file, 0), null);
  assert.equal(cut(file, 10), null);
});

test('no excerpt for a path outside the worktree', () => {
  assert.equal(excerpt('/tmp/wt', '../etc/passwd', 1), null);
  assert.equal(excerpt('/tmp/wt', '/etc/passwd', 1), null);
});

test('a hunk gives the commented line and the lines above it on the new side', () => {
  const hunk = ['@@ -10,4 +10,5 @@ fun f() {', ' a', '-b', '+B', '+C', ' d'].join('\n');
  assert.deepEqual(fromHunk(hunk), { start: 10, line: 13, text: 'a\nB\nC\nd' });
  assert.deepEqual(fromHunk(hunk, 1), { start: 12, line: 13, text: 'C\nd' });
});

test('a hunk ending in a removed line gives the old side', () => {
  const hunk = ['@@ -10,3 +10,2 @@', ' a', '+X', '-b'].join('\n');
  assert.deepEqual(fromHunk(hunk), { start: 10, line: 11, text: 'a\nb' });
});

test('an outdated comment takes the hunk, not the current file', async () => {
  const hunk = ['@@ -1,1 +1,1 @@', '-old', '+new'].join('\n');
  const c = { path: 'x.ts', line: 1, outdated: 1, diff_hunk: hunk };
  assert.deepEqual(await commentExcerpts('/tmp/wt', 'HEAD', [c]), [{ start: 1, line: 1, text: 'new' }]);
  assert.deepEqual(await commentExcerpts(null, 'HEAD', [{ ...c, outdated: 0 }]), [{ start: 1, line: 1, text: 'new' }]);
});

test('a comment line refers to the PR head, not to the worktree with unpushed agent changes', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'pr-manager-excerpt-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: wt, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(wt, 'x.ts'), 'a\nb\nc\n');
  git('add', 'x.ts');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'head');
  const head = git('rev-parse', 'HEAD');
  writeFileSync(join(wt, 'x.ts'), 'new\na\nb\nc\n');
  const c = { path: 'x.ts', line: 2, outdated: 0, diff_hunk: null };
  assert.deepEqual(await commentExcerpts(wt, head, [c]), [{ start: 1, line: 2, text: 'a\nb\nc\n' }]);
  assert.deepEqual(await commentExcerpts(wt, '0'.repeat(40), [c]), [null]);
});
