import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanDraft, projectOf, relatedTickets, ticketDraftError } from '../server/ticket.ts';

test('the tickets of a PR are the relates-to footers of its commits, in commit order, each once', () => {
  const messages = [
    'feat: a\n\nbody mentions SKALOS-1\n\nrelates-to: SKALOS-1234',
    'fix: b\n\nRelates-To: time-191\nrelates-to: SKALOS-1234',
    'chore: c',
    'fix: d\n\nrelates-to: GRID-7 ',
  ];
  assert.deepEqual(relatedTickets(messages), ['SKALOS-1234', 'TIME-191', 'GRID-7']);
  assert.deepEqual(relatedTickets(['no footer']), []);
});

test('the project of a key', () => {
  assert.equal(projectOf('SKALOS-1234'), 'SKALOS');
  assert.equal(projectOf('MY_PRJ-1'), 'MY_PRJ');
});

test('a draft needs a project key and a one-line summary', () => {
  const ok = { project: 'SKALOS', summary: 'Handle empty names', description: '' };
  assert.equal(ticketDraftError(ok), null);
  assert.match(ticketDraftError({ ...ok, project: '' })!, /project/);
  assert.match(ticketDraftError({ ...ok, project: 'skalos-1' })!, /project/);
  assert.match(ticketDraftError({ ...ok, summary: '  ' })!, /summary/);
  assert.match(ticketDraftError({ ...ok, summary: 'a\nb' })!, /one line/);
  assert.match(ticketDraftError(undefined)!, /missing/);
});

test('a draft is trimmed and its project upper-cased before it is created', () => {
  assert.deepEqual(cleanDraft({ project: ' skalos ', summary: ' S ', description: '\nD\n' }), {
    project: 'SKALOS',
    summary: 'S',
    description: 'D',
  });
  assert.deepEqual(cleanDraft({}), { project: '', summary: '', description: '' });
});
