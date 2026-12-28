import { isStoryId, storyPath, storyUrl } from '@lexer/shared';
import { expect, it } from 'vitest';

const storedId = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNE';
const brokenIds = [
  's_01JG3Q6V8ZK4T0M2R9XW5BHDN', // 25 characters
  's_01JG3Q6V8ZK4T0M2R9XW5BHDNEF', // 27 characters
  's_01jg3q6v8zk4t0m2r9xw5bhdne', // lower case
  's_01JG3Q6V8ZK4T0M2R9XW5BHDNI', // I is not in the ULID alphabet
  's_01JG3Q6V8ZK4T0M2R9XW5BHDNL', // L
  's_01JG3Q6V8ZK4T0M2R9XW5BHDNO', // O
  's_01JG3Q6V8ZK4T0M2R9XW5BHDNU', // U
  'x_01JG3Q6V8ZK4T0M2R9XW5BHDNE', // wrong prefix
  '01JG3Q6V8ZK4T0M2R9XW5BHDNE', // no prefix
  's_01JG3Q6V8ZK4T0M2R9XW5BHDN-', // character outside the alphabet
  `${storedId}\n`, // trailing newline
  '',
];

it.each([storedId, 's_0123456789ABCDEFGHJKMNPQRS'])('accepts %s as a Story id', id => {
  expect(isStoryId(id)).toBe(true);
});

it.each(brokenIds)('rejects %j as a Story id', id => {
  expect(isStoryId(id)).toBe(false);
});

it('builds the Story page path', () => {
  expect(storyPath(storedId)).toBe('/stories/s_01JG3Q6V8ZK4T0M2R9XW5BHDNE');
});

it('builds the absolute address from ADR-0012', () => {
  expect(storyUrl(storedId)).toBe('https://lexer.news/stories/s_01JG3Q6V8ZK4T0M2R9XW5BHDNE');
});

it.each(brokenIds)('refuses to build a path for %j', id => {
  expect(() => storyPath(id)).toThrow('Story id');
});

it('refuses to build an address for an id that is not a stored Story id', () => {
  expect(() => storyUrl('s_broken')).toThrow('Story id');
});
