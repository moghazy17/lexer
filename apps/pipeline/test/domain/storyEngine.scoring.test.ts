import { expect, it } from 'vitest';
import { advance } from '../../src/domain/storyEngine.js';
import { arrival, cfg, input, now, story } from './helpers/storyEngine.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

it('does not count tracked-only GitHub Items as new summary Sources', () => {
  const result = advance(input({ stories: [story('s', { published: true, summaryMode: 'haiku', summarySources: ['hn'],
    itemFacts: [arrival('hn'), arrival('hf', { sourceId: 'hf-models', sourceKind: 'hf_models' }),
      arrival('tracked', { sourceId: 'github', sourceKind: 'github', trackedOnly: true })] })] }), cfg, now);
  expect(result.summaryNeeds).toEqual([]);
});

it('scores assigned arrivals and queues the Relevance check in the same run', () => {
  const state = input({ arrivals: [arrival('a')] });
  const before = structuredClone(state);
  const result = advance(state, cfg, now);
  expect(result.scores).toEqual([{ storyId: 's_a', hot: 1.5, breakdown: { hn: 1.5 }, relevant: true }]);
  expect(result.summaryNeeds).toEqual([]);
  expect(result.candidates).toEqual([{ storyId: 's_a', hot: 1.5 }]);
  expect(state).toEqual(before);
  expect(advance(state, cfg, now)).toEqual(result);
});

it('fits historical samples with configured defaults and gives equal activity more Hot score against a lower baseline', () => {
  const configured = { ...cfg, hot: { ...cfg.hot, defaults: { ...cfg.hot.defaults, high: { median: 12, mad: 1 } } } };
  const result = advance(input({
    stories: [story('low', { itemFacts: [arrival('l', { normKey: 'low' })] }),
      story('high', { itemFacts: [arrival('h', { normKey: 'high' })] })],
    baselineKeys: ['low', 'high'],
    baselineSamples: [
      ...Array.from({ length: 10 }, () => ({ normKey: 'high', velocity: Math.expm1(8), at: now - 2 * DAY })),
      { normKey: 'high', velocity: 1e12, at: now - DAY },
      { normKey: 'high', velocity: 1e12, at: now - 15 * DAY - 1 },
    ],
  }), configured, now);
  expect(result.baselines).toEqual([
    { normKey: 'low', median: 0, mad: 1, n: 0, fittedAt: now },
    { normKey: 'high', median: 10, mad: 0.5, n: 10, fittedAt: now },
  ]);
  expect(result.scores.find(score => score.storyId === 'low')!.hot).toBeGreaterThan(result.scores.find(score => score.storyId === 'high')!.hot);
});

it('adds distinct Sources, keeps the best Item per Source, and decays without new activity', () => {
  const one = story('one', { itemFacts: [arrival('hn')] });
  const three = story('three', { itemFacts: [arrival('hn'), arrival('duplicate'),
    arrival('hf', { sourceId: 'hf-models', sourceKind: 'hf_models' }), arrival('gh', { sourceId: 'github', sourceKind: 'github' })] });
  const result = advance(input({ stories: [one, three] }), cfg, now);
  expect(result.scores.map(score => score.hot)).toEqual([1.5, 4.5]);
  const later = advance(input({ stories: [three] }), cfg, now + DAY);
  expect(later.scores[0]!.hot).toBeCloseTo(4.5 / Math.E);
});

it.each([
  ['AI regulation at the boundary', 0.6, 0.6, false, false, true],
  ['politics mentioning an AI company', 0.5, 0.7, false, false, true],
  ['Pinned off-topic', 0.1, 0.9, true, false, true],
  ['Hidden and Pinned', 0.9, 0.1, true, true, true],
  ['no embedding', 0.9, 0.1, false, false, false],
] as const)('%s preserves the free check and matches by repo', (_name, relPos, relNeg, pinned, hidden, embedded) => {
  const joined = advance(input({ arrivals: [arrival('a', { repo: 'o/r', relPos, relNeg,
    ...(embedded ? {} : { vector: undefined, embedAttempts: 3 }) })],
  stories: [story('existing', { pinned, hidden, keys: [{ kind: 'repo', key: 'o/r' }] })] }), cfg, now);
  expect(joined.assignments).toEqual([{ itemId: 'a', storyId: 'existing', via: 'identity' }]);
  expect(joined.scores[0]!.relevant).toBe(embedded && relPos >= relNeg);
  expect(joined.summaryNeeds).toEqual([]);
  expect(joined.candidates.map(candidate => candidate.storyId)).toEqual(hidden ? [] : ['existing']);
});

it('rechecks a growing off-topic Story when a relevant Item joins', () => {
  const initial = story('growing', { keys: [{ kind: 'repo', key: 'o/r' }],
    itemFacts: [arrival('old', { relPos: 0.1, relNeg: 0.5 })] });
  const result = advance(input({ stories: [initial], arrivals: [arrival('new', { repo: 'o/r' })] }), cfg, now);
  expect(result.candidates).toEqual([{ storyId: 'growing', hot: 1.5 }]);
});

it('keeps an existing publication below the bar without republishing or requesting a summary', () => {
  const archived = advance(input({ stories: [story('archive', { published: true, summaryMode: 'haiku',
    itemFacts: [arrival('removed', { removed: true })] })] }), cfg, now);
  expect(archived.scores[0]!.hot).toBe(0);
  expect(archived.summaryNeeds).toEqual([]);
});

it('counts RSS once per publisher, decays repeated sightings, and queues a check after independent corroboration', () => {
  const rss = arrival('rss', { sourceId: 'rss:lab', sourceKind: 'rss', normKey: 'rss', publisher: 'lab', observations: [] });
  const initial = story('lab', { keys: [{ kind: 'repo', key: 'o/r' }], itemFacts: [rss,
    arrival('rss2', { ...rss, id: 'rss2', sourceId: 'rss:lab2' })] });
  const first = advance(input({ stories: [initial] }), cfg, now);
  expect(first.scores[0]!.hot).toBe(0.9);
  const later = advance(input({ stories: [initial] }), cfg, now + 6 * HOUR);
  expect(later.scores[0]!.hot).toBeCloseTo(0.7009207048);
  const joined = advance(input({ stories: [initial], arrivals: [arrival('hn', { repo: 'o/r', firstSeenAt: now + 6 * HOUR,
    observations: [{ at: now + 6 * HOUR, activity: 10000 }] })] }), cfg, now + 6 * HOUR);
  expect(joined.candidates.map(candidate => candidate.storyId)).toEqual(['lab']);
});

it('keeps backfill below the bar and excludes removed Items from scoring and relevance', () => {
  const result = advance(input({ stories: [story('backfill', { itemFacts: [arrival('old', { backfill: true })] }),
    story('removed', { itemFacts: [arrival('gone', { removed: true })] })] }), cfg, now);
  expect(result.scores.map(score => score.hot)).toEqual([0, 0]);
  expect(result.scores[1]!.relevant).toBe(false);
});

it('orders summary needs by Hot score then Story id, keeping publisher identities for rewrite decisions', () => {
  const result = advance(input({ stories: [
    story('z', { pinned: true, itemFacts: [] }),
    story('b', { published: true, summaryMode: 'links_only', itemFacts: [arrival('b')] }),
    story('a', { published: true, summaryMode: 'haiku', summarySources: ['lab'], itemFacts: [arrival('a'),
      arrival('rss', { sourceId: 'rss:lab', sourceKind: 'rss', normKey: 'rss', publisher: 'lab', removed: true }),
      arrival('hf', { sourceId: 'hf-models', sourceKind: 'hf_models', removed: true }), arrival('gh', { sourceId: 'github', sourceKind: 'github' })] }),
    story('c', { itemFacts: [arrival('c')] }),
  ] }), { ...cfg, summary: { maxPerRun: 1 } }, now);
  expect(result.summaryNeeds).toEqual([
    { storyId: 'a', need: 'rewrite' }, { storyId: 'b', need: 'first' },
  ]);
});

it('queues recent Stories, older Stories at the bar, and Pins', () => {
  const old = now - 4 * DAY;
  const stories = [story('old', { createdAt: old, itemFacts: [arrival('old', { firstSeenAt: old })] }),
    story('pin', { createdAt: old, pinned: true }),
    story('old-below-bar', { createdAt: old }),
    story('joined', { createdAt: old, keys: [{ kind: 'repo', key: 'o/r' }] }),
    story('selected', { selectedAt: now, pinned: true })];
  const state = input({ stories, arrivals: [arrival('a'), arrival('new', { repo: 'o/r' })] });
  expect(advance(state, cfg, now).candidates.map(candidate => candidate.storyId).sort()).toEqual(['joined', 'old', 'pin', 's_a']);
  expect(advance(state, { ...cfg, publish: { ...cfg.publish, live: true } }, now).candidates.map(candidate => candidate.storyId).sort())
    .toEqual(['joined', 'old', 'pin', 's_a', 'selected']);
});

it('counts two RSS Sources from one publisher as only one new summary Source', () => {
  const initial = story('s', { published: true, summaryMode: 'haiku', summarySources: ['hn'], itemFacts: [
    arrival('hn'), arrival('rss1', { sourceId: 'rss:one', sourceKind: 'rss', normKey: 'rss', publisher: 'lab' }),
    arrival('rss2', { sourceId: 'rss:two', sourceKind: 'rss', normKey: 'rss', publisher: 'lab' }),
  ] });
  expect(advance(input({ stories: [initial] }), cfg, now).summaryNeeds).toEqual([]);
  const independent = { ...initial, itemFacts: [...initial.itemFacts,
    arrival('rss3', { sourceId: 'rss:three', sourceKind: 'rss', normKey: 'rss', publisher: 'other-lab' })] };
  expect(advance(input({ stories: [independent] }), cfg, now).summaryNeeds).toEqual([{ storyId: 's', need: 'rewrite' }]);
});

it('orders eligible Stories by Hot score then id, including those that fail the free check', () => {
  const item = arrival('off-topic', { relPos: 0, relNeg: 1 });
  const result = advance(input({ stories: [
    story('b', { itemFacts: [item] }),
    story('a', { itemFacts: [item] }),
    story('hotter', { itemFacts: [item, arrival('repo', { sourceId: 'github' })] }),
    story('hidden', { hidden: true, itemFacts: [item] }),
    story('pinned', { pinned: true, itemFacts: [item] }),
    story('published', { published: true, itemFacts: [item] }),
    story('closed', { state: 'closed', itemFacts: [item] }),
    story('merged', { mergedInto: 'a', itemFacts: [item] }),
  ] }), { ...cfg, publish: { ...cfg.publish, bar: 99 } }, now);
  expect(result.candidates).toEqual([
    { storyId: 'hotter', hot: 3 },
    { storyId: 'a', hot: 1.5 },
    { storyId: 'b', hot: 1.5 },
    { storyId: 'pinned', hot: 1.5 },
  ]);
});
