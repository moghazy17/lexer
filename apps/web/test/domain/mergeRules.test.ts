import { expect, it } from 'vitest';
import { checkMerge, type MergeSide } from '../../src/domain/mergeRules.js';

const closing: MergeSide = { id: 'a', isActive: true, isHidden: false, isMerged: false, isPublished: false };
const survivor: MergeSide = { ...closing, id: 'b' };

it.each([
  ['same_story', { id: 'b', isActive: false }, { isHidden: true }, true],
  ['not_active', { isActive: false, isHidden: true }, {}, true],
  ['hidden', { isHidden: true }, { isMerged: true }, true],
  ['already_merged', { isMerged: true, isPublished: true }, {}, true],
  ['survivor_not_published', { isPublished: true }, {}, true],
  ['run_in_progress', {}, {}, true],
  ['not_active', {}, { isActive: false }, false],
  ['hidden', {}, { isHidden: true }, false],
  ['already_merged', {}, { isMerged: true }, false],
] as const)('returns %s as the first refusal for %j and %j', (reason, closingState, survivorState, runInProgress) => {
  expect(checkMerge({ ...closing, ...closingState }, { ...survivor, ...survivorState }, runInProgress)).toBe(reason);
});

it.each([[false, false], [false, true], [true, true]])(
  'allows a Merge with Published states %s and %s',
  (closingPublished, survivorPublished) => {
    expect(checkMerge({ ...closing, isPublished: closingPublished }, { ...survivor, isPublished: survivorPublished }, false))
      .toBeUndefined();
  },
);
