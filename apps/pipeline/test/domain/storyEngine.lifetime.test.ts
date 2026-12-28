import { expect, it } from 'vitest';
import { advance } from '../../src/domain/storyEngine.js';
import { arrival, cfg, input, now, story } from './helpers/storyEngine.js';

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;

it('Bumps once for new Items, preferring new_item over rising activity and using assignment time', () => {
  const state = input({ stories: [story('s', { lastActivityAt: now - HOUR, keys: [{ kind: 'repo', key: 'o/r' }],
    itemFacts: [arrival('existing', { observations: [{ at: now - HOUR, activity: 1 }, { at: now, activity: 2 }] })] })],
  arrivals: [arrival('a', { repo: 'o/r', firstSeenAt: now - 2 * HOUR }), arrival('b', { repo: 'o/r' })] });
  const before = structuredClone(state);
  const result = advance(state, cfg, now);
  expect(result.bumps).toEqual([{ storyId: 's', reason: 'new_item' }]);
  expect(result.closures).toEqual([]);
  expect(state).toEqual(before);
  expect(advance(state, cfg, now)).toEqual(result);
});

it.each([
  ['rise', 'hn', false, 2, now, true],
  ['unchanged', 'hn', false, 1, now, false],
  ['fall', 'hn', false, 0, now, false],
  ['already applied', 'hn', false, 2, now - HOUR, false],
  ['future', 'hn', false, 2, now + HOUR, false],
  ['removed', 'hn', true, 2, now, false],
  ['X engagement', 'x', false, 2, now, false],
] as const)('%s activity produces the appropriate Bump', (_name, sourceKind, removed, current, at, bump) => {
  const result = advance(input({ stories: [story('s', { lastActivityAt: now - HOUR,
    itemFacts: [arrival('i', { sourceId: `${sourceKind}-row`, sourceKind, removed, observations: [{ at: now - 2 * HOUR, activity: 1 }, { at, activity: current }] })] })] }), cfg, now);
  expect(result.bumps).toEqual(bump ? [{ storyId: 's', reason: 'activity' }] : []);
});

it.each([WEEK - 1, WEEK, WEEK + 1])('closes only after seven full days (%i ms) and excludes closures from scoring and publication', idle => {
  const result = advance(input({ stories: [story('s', { lastActivityAt: now - idle, pinned: true })] }), cfg, now);
  expect(result.closures).toEqual(idle >= WEEK ? ['s'] : []);
  expect(result.scores.map(score => score.storyId)).toEqual(idle >= WEEK ? [] : ['s']);
  expect(result.publish).toEqual(idle >= WEEK ? [] : ['s']);
  expect(result.summaryNeeds).toEqual(idle >= WEEK ? [] : [{ storyId: 's', need: 'first' }]);
});

it('new activity prevents closure at the boundary', () => {
  const result = advance(input({ stories: [story('s', { lastActivityAt: now - WEEK,
    itemFacts: [arrival('i', { observations: [{ at: now - HOUR, activity: 1 }, { at: now, activity: 2 }] })] })] }), cfg, now);
  expect(result.closures).toEqual([]);
  expect(result.bumps).toEqual([{ storyId: 's', reason: 'activity' }]);
  expect(result.scores.map(score => score.storyId)).toEqual(['s']);
});

it('keeps Stories during a contributing Source outage, decays their score, then closes after recovery', () => {
  const stories = [story('s', { lastActivityAt: now - 2 * WEEK,
    itemFacts: [arrival('hn', { firstSeenAt: now - 2 * WEEK, observations: [{ at: now - 2 * WEEK, activity: 10000 }] })] })];
  const outage = input({ stories, failedSourceIds: new Set(['hn']) });
  const result = advance(outage, cfg, now);
  expect(result.closures).toEqual([]);
  expect(result.bumps).toEqual([]);
  expect(result.scores[0]!.hot).toBeGreaterThan(0);
  expect(advance(outage, cfg, now + HOUR).scores[0]!.hot).toBeLessThan(result.scores[0]!.hot);
  expect(advance(input({ stories, failedSourceIds: new Set(['github']) }), cfg, now).closures).toEqual(['s']);
});

it('never Bumps or republishes closed Stories and links their recurrence to a new Story', () => {
  const result = advance(input({ stories: [story('closed', { state: 'closed', pinned: true,
    keys: [{ kind: 'repo', key: 'o/r' }], itemFacts: [arrival('i', {
      observations: [{ at: now - HOUR, activity: 1 }, { at: now, activity: 2 }],
    })] })], arrivals: [arrival('new', { repo: 'o/r' })] }), cfg, now);
  expect(result.newStories).toEqual([{ id: 's_new', anchorItemId: 'new', previousStoryId: 'closed' }]);
  expect(result.bumps).toEqual([]);
  expect(result.closures).toEqual([]);
  expect(result.scores.map(score => score.storyId)).toEqual(['s_new']);
  expect(result.publish).toEqual([]);
  expect(result.candidates.map(candidate => candidate.storyId)).toEqual(['s_new']);
});

it('does not Bump again when assignments and observations were already applied', () => {
  const item = arrival('i', { repo: 'o/r' });
  const result = advance(input({ stories: [story('s', { lastActivityAt: now, itemFacts: [item],
    keys: [{ kind: 'repo', key: 'o/r' }] })], arrivals: [item] }), cfg, now);
  expect(result.bumps).toEqual([]);
  expect(result.scores[0]!.hot).toBe(1.5);
});
