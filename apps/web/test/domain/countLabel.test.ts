import { expect, it } from 'vitest';
import { countLabel } from '../../src/domain/countLabel.js';

it.each([
  [1, 'Source', 'Sources', '1 Source'],
  [0, 'Source', 'Sources', '0 Sources'],
  [2, 'Source', 'Sources', '2 Sources'],
  [1, 'Item', 'Items', '1 Item'],
  [3, 'Item', 'Items', '3 Items'],
  [1, 'Story', 'Stories', '1 Story'],
] as const)('returns %s for a count of %i', (count, one, many, expected) => {
  expect(countLabel(count, one, many)).toBe(expected);
});
