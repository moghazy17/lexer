import { expect, it } from 'vitest';
import { parseActionForm } from '../../src/admin/actionForm.js';

const id = 'e1c49a60-4e83-4704-a654-d4dc4f404441';
const a = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNE';
const b = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNF';

function form(fields: Record<string, string>) {
  const submitted = new FormData();
  for (const [name, field] of Object.entries(fields)) submitted.set(name, field);
  return submitted;
}

it.each(['pin', 'unpin', 'hide', 'unhide'])('parses %s for one Story', kind => {
  expect(parseActionForm(form({ id, action: kind, story: a }))).toEqual({ id, kind, storyId: a });
});

it.each([[b, a, b], [b, b, a], [a, a, a]])('parses a Merge with second Story %s, survivor %s and closing Story %s',
  (storyB, survivor, closing) => {
    expect(parseActionForm(form({ id, action: 'merge', a, b: storyB, survivor }))).toEqual({
      id, kind: 'merge', storyId: closing, survivorId: survivor,
    });
  });

it.each([
  { action: 'pin', story: a },
  { id: 'invalid', action: 'pin', story: a },
  { id, action: 'Pin', story: a },
  { id, action: 'pin' },
  { id, action: 'pin', story: a.toLowerCase() },
  { id, action: 'pin', story: a, extra: '' },
  { id, action: 'merge', a, b },
  { id, action: 'merge', a, b: 'invalid', survivor: a },
  { id, action: 'merge', a, b, survivor: 's_01JG3Q6V8ZK4T0M2R9XW5BHDNG' },
])('refuses malformed fields %j', fields => {
  const submitted = new FormData();
  for (const [name, field] of Object.entries(fields)) submitted.set(name, field);
  expect(parseActionForm(submitted)).toBeUndefined();
});

it.each(['id', 'action', 'a', 'b', 'survivor'])('refuses duplicated %s even when both copies match', name => {
  const submitted = form({ id, action: 'merge', a, b, survivor: b });
  submitted.append(name, submitted.get(name) as string);
  expect(parseActionForm(submitted)).toBeUndefined();
});

it('refuses a file whose name is a valid Story id', () => {
  const submitted = form({ id, action: 'hide' });
  submitted.set('story', new File([], a));
  expect(parseActionForm(submitted)).toBeUndefined();
});
