import { expect, it } from 'vitest';
import { runsLeftToday, selectStories } from '../../src/domain/selection.js';
import type { SelectedToday, SelectionCandidate, SelectionLimits } from '../../src/domain/selection.js';

const hour = 60 * 60 * 1000;
const now = Date.UTC(2027, 0, 1, 12);
const limits: SelectionLimits = {
  bar: 1, newsMark: 60, findsPerDay: 20, findsPerSource: 12, papersPerDay: 2, findMark: 55, newsPerDay: 3,
};
const find: Omit<SelectionCandidate, 'storyId' | 'kind'> & { kind: 'find' } = {
  kind: 'find', score: 55, hot: 0.05, pinned: false, safe: true,
  sourceId: 'github', sourceKind: 'github', createdAt: now, lastItemJoinedAt: now,
};
const news = { ...find, kind: 'news', score: 60, hot: 1 } as const;

it('selects Finds at the mark below the bar, in score, creation time and Story ID order', () => {
  const candidates: SelectionCandidate[] = [
    { ...find, storyId: 'older', createdAt: now - hour },
    { ...find, storyId: 'b' },
    { ...find, storyId: 'highest', score: 56, createdAt: now - 2 * hour },
    { ...find, storyId: 'a' },
    { ...find, storyId: 'below-mark', score: 54 },
  ];
  expect(selectStories({ candidates, selectedToday: [], now, runsLeftToday: 1 }, limits)).toEqual([
    { storyId: 'highest', reason: 'find' },
    { storyId: 'a', reason: 'find' },
    { storyId: 'b', reason: 'find' },
    { storyId: 'older', reason: 'find' },
  ]);
});

it('skips capped Sources and papers without spending the run’s Find share', () => {
  const candidates: SelectionCandidate[] = [
    { ...find, storyId: 'full-source', score: 99 },
    { ...find, storyId: 'paper-a', score: 95, sourceId: 'papers-a', sourceKind: 'hf_papers' },
    { ...find, storyId: 'paper-b', score: 92, sourceId: 'papers-b', sourceKind: 'hf_papers' },
    { ...find, storyId: 'other-source', score: 90, sourceId: 'hn', sourceKind: 'hn' },
    { ...find, storyId: 'below-share', score: 80, sourceId: 'rss', sourceKind: 'rss' },
  ];
  const selectedToday: SelectedToday[] = [
    { kind: 'find', sourceId: 'github', sourceKind: 'github' },
    { kind: 'find', sourceId: 'papers-y', sourceKind: 'hf_papers' },
    { kind: 'pin', sourceId: 'papers-a', sourceKind: 'hf_papers' },
    { kind: 'news', sourceId: 'hn', sourceKind: 'hn' },
  ];
  expect(selectStories({ candidates, selectedToday, now, runsLeftToday: 2 }, {
    ...limits, findsPerDay: 5, findsPerSource: 1,
  })).toEqual([{ storyId: 'paper-a', reason: 'find' }, { storyId: 'other-source', reason: 'find' }]);
});

it.each([
  ['a regular run', Date.UTC(2027, 0, 1, 15), 1, 1],
  ['after a missed run leaves more of the same day’s limit', Date.UTC(2027, 0, 1, 15), 0, 2],
  ['the last run of the day', Date.UTC(2027, 0, 1, 21, 6), 1, 3],
  ['the day’s limit is already spent', now, 4, 0],
] as const)('uses the UTC day’s remaining Find allowance for %s', (_name, at, alreadySelected, expected) => {
  const candidates = ['a', 'b', 'c', 'd', 'e'].map(storyId => ({ ...find, storyId }));
  const selectedToday: SelectedToday[] = Array.from({ length: alreadySelected }, () => find);
  expect(selectStories({ candidates, selectedToday, now: at, runsLeftToday: runsLeftToday(at) }, {
    ...limits, findsPerDay: 4,
  })).toEqual(candidates.slice(0, expected).map(({ storyId }) => ({ storyId, reason: 'find' })));
});

it('treats fewer than one remaining run as one and caps Finds at the rest of the Source limit', () => {
  const candidates = ['b', 'a', 'c'].map(storyId => ({ ...find, storyId }));
  const selectedToday: SelectedToday[] = [find];
  expect(selectStories({ candidates, selectedToday, now, runsLeftToday: 0 }, {
    ...limits, findsPerDay: 10, findsPerSource: 3,
  })).toEqual([{ storyId: 'a', reason: 'find' }, { storyId: 'b', reason: 'find' }]);
});

it('selects Big news at both marks, by score, Hot score and Story ID, up to today’s remainder', () => {
  const selectedToday: SelectedToday[] = [news, find];
  const candidates: SelectionCandidate[] = [
    { ...news, storyId: 'below-mark', score: 59, hot: 5 },
    { ...news, storyId: 'below-bar', score: 99, hot: 0.999 },
    { ...news, storyId: 'at-marks' },
    { ...news, storyId: 'b', score: 70, hot: 2 },
    { ...news, storyId: 'a', score: 70, hot: 2 },
    { ...news, storyId: 'cooler', score: 70 },
    { ...news, storyId: 'highest', score: 80 },
  ];
  expect(selectStories({ candidates, selectedToday, now, runsLeftToday: 4 }, { ...limits, newsPerDay: 6 })).toEqual([
    { storyId: 'highest', reason: 'news' },
    { storyId: 'a', reason: 'news' },
    { storyId: 'b', reason: 'news' },
    { storyId: 'cooler', reason: 'news' },
    { storyId: 'at-marks', reason: 'news' },
  ]);
  expect(selectStories({ candidates, selectedToday, now, runsLeftToday: 4 }, limits)).toEqual([
    { storyId: 'highest', reason: 'news' }, { storyId: 'a', reason: 'news' },
  ]);
});

it('selects safe Pinned Stories first without spending daily limits', () => {
  const pinnedNeither = {
    ...find, kind: 'neither', pinned: true, score: 0, hot: 0, createdAt: 0, lastItemJoinedAt: 0,
  } as const;
  const candidates: SelectionCandidate[] = [
    { ...pinnedNeither, storyId: 'blocked-pin', safe: false },
    { ...pinnedNeither, storyId: 'unknown-pin', safe: undefined },
    { ...pinnedNeither, storyId: 'pin-b' },
    { ...find, storyId: 'unchecked-find', safe: undefined },
    { ...news, storyId: 'unsafe-news', safe: false },
    { ...pinnedNeither, storyId: 'neither', pinned: false },
    { ...find, storyId: 'find' },
    { ...news, storyId: 'news' },
    { ...news, storyId: 'pin-a', pinned: true },
  ];
  expect(selectStories({ candidates, selectedToday: [], now, runsLeftToday: 1 }, {
    ...limits, findsPerDay: 1, newsPerDay: 1,
  })).toEqual([
    { storyId: 'pin-a', reason: 'pin' }, { storyId: 'pin-b', reason: 'pin' },
    { storyId: 'find', reason: 'find' }, { storyId: 'news', reason: 'news' },
  ]);
});

it.each([
  ['Find', find, ['created', 'bumped']],
  ['Big news', news, ['bumped', 'created', 'stale']],
] as const)('applies the 72-hour window only to Finds (%s)', (_name, story, order) => {
  const cutoff = now - 72 * hour;
  const candidates = [
    { ...story, storyId: 'created', createdAt: cutoff, lastItemJoinedAt: cutoff },
    { ...story, storyId: 'bumped', createdAt: cutoff - hour, lastItemJoinedAt: cutoff },
    { ...story, storyId: 'stale', createdAt: cutoff - hour, lastItemJoinedAt: cutoff - 1 },
  ];
  expect(selectStories({ candidates, selectedToday: [], now, runsLeftToday: 1 }, limits))
    .toEqual(order.map(storyId => ({ storyId, reason: story.kind })));
});

it('returns selection decisions for the caller to use during a private week', () => {
  const candidates = [{ ...find, storyId: 'private' }];
  expect(selectStories({ candidates, selectedToday: [], now, runsLeftToday: 1 }, limits))
    .toEqual([{ storyId: 'private', reason: 'find' }]);
});

it.each([
  [Date.UTC(2027, 0, 1, 0), 8],
  [Date.UTC(2027, 0, 1, 2, 59), 8],
  [Date.UTC(2027, 0, 1, 3, 5), 7],
  [Date.UTC(2027, 0, 1, 21, 5), 1],
  [Date.UTC(2027, 0, 2, 0), 8],
] as const)('counts the current UTC run at %s among the day’s remaining slots', (at, expected) => {
  expect(runsLeftToday(at)).toBe(expected);
});
