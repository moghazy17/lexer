import { expect, it } from 'vitest';
import { parseStoryRef, pickDefaultSurvivor } from '../../src/domain/mergePick.js';

const storyId = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNE';

it.each([
  [storyId, storyId],
  [`  ${storyId}  `, storyId],
  [`https://lexer.news/stories/${storyId}`, storyId],
  [`/stories/${storyId}?from=admin`, storyId],
  [`https://lexer.news/stories/${storyId}#items`, storyId],
] as const)('reads a Story id from %s', (value, expected) => {
  expect(parseStoryRef(value)).toBe(expected);
});

it.each([
  '',
  'not-an-id',
  's_short',
  'https://lexer.news/latest',
  `https://lexer.news/stories/${storyId.toLowerCase()}`,
] as const)('rejects %s', value => {
  expect(parseStoryRef(value)).toBeUndefined();
});

it.each([
  ['only the first is Published', { isPublished: true, itemCount: 1 }, { isPublished: false, itemCount: 9 }, 'a'],
  ['only the second is Published', { isPublished: false, itemCount: 9 }, { isPublished: true, itemCount: 1 }, 'b'],
  ['both Published and the second has more Items', { isPublished: true, itemCount: 2 }, { isPublished: true, itemCount: 5 }, 'b'],
  ['neither Published and the first has more Items', { isPublished: false, itemCount: 5 }, { isPublished: false, itemCount: 2 }, 'a'],
  ['Item counts tie', { isPublished: true, itemCount: 3 }, { isPublished: true, itemCount: 3 }, 'a'],
] as const)('picks the default survivor when %s', (_kind, first, second, expected) => {
  expect(pickDefaultSurvivor(
    { id: 'a', ...first },
    { id: 'b', ...second },
  )).toBe(expected);
});
