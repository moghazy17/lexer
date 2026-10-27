import { expect, it } from 'vitest';
import { advance, type Arrival, type EngineInput, type EngineStory } from '../../src/domain/storyEngine.js';
import { cfg, item, now, vector, version } from './helpers/grouping.js';

function input(arrivals: readonly Arrival[], stories: readonly EngineStory[] = []): EngineInput {
  return { arrivals, stories, baselineSamples: [], priorBaselines: [], failedSourceIds: new Set(), references: { positives: [], negatives: [] }, vectorVersion: version };
}
function arrival(id: string, overrides: Partial<Arrival> = {}): Arrival {
  return { ...item(id), embedAttempts: 0, relPos: 0.8, relNeg: 0.1, ...overrides };
}
function story(id: string, overrides: Partial<EngineStory> = {}): EngineStory {
  return { id, state: 'active', anchorItemId: `${id}_anchor`, lastActivityAt: now,
    hotScore: 0, relevant: false, relevanceScore: 0, pinned: false, hidden: false,
    summaryMode: 'none', summarySources: [], keys: [], itemFacts: [], published: false,
    anchor: { vector: vector(), vectorVersion: version }, items: [], ...overrides };
}

it('orders arrivals by firstSeenAt then id, matching same-run Items with deterministic Story ids', () => {
  const arrivals = [arrival('z'), arrival('b', { firstSeenAt: now - 1 }), arrival('a', { firstSeenAt: now - 1 })];
  const result = advance(input(arrivals), cfg, now);
  expect(result.assignments).toEqual([
    { itemId: 'a', storyId: 's_a', via: 'new' },
    { itemId: 'b', storyId: 's_a', via: 'similarity' },
    { itemId: 'z', storyId: 's_a', via: 'similarity' },
  ]);
  expect(result.newStories).toEqual([{ id: 's_a', anchorItemId: 'a' }]);
  expect(advance(input([...arrivals].reverse()), cfg, now)).toEqual(result);
  expect(arrivals.map(item => item.id)).toEqual(['z', 'b', 'a']);
});

it('adds identity keys from joined Items without merging existing Stories', () => {
  const result = advance(input([
    arrival('a', { repo: 'o/a', hfModel: 'o/model' }),
    arrival('b', { hfModel: 'o/model', vector: vector(0, 1) }),
  ], [story('a-story', { keys: [{ kind: 'repo', key: 'o/a' }] }), story('b-story', { keys: [{ kind: 'model', key: 'o/model' }] })]), cfg, now);
  expect(result.assignments).toEqual([
    { itemId: 'a', storyId: 'a-story', via: 'identity' },
    { itemId: 'b', storyId: 'a-story', via: 'identity' },
  ]);
  expect(result.newStories).toEqual([]);
});

it('matches vectorless Items by identity, waits below three attempts, then creates a Story', () => {
  const result = advance(input([
    arrival('identity', { vector: undefined, repo: 'o/r' }),
    arrival('wait', { vector: undefined, embedAttempts: 2 }),
    arrival('exhausted', { vector: undefined, embedAttempts: 3 }),
    arrival('same-key', { vector: undefined, repo: 'o/new', embedAttempts: 3 }),
    arrival('z', { vector: undefined, repo: 'o/new' }),
  ], [story('existing', { keys: [{ kind: 'repo', key: 'o/r' }] })]), cfg, now);
  expect(result.waiting).toEqual(['wait']);
  expect(result.assignments).toEqual([
    { itemId: 'exhausted', storyId: 's_exhausted', via: 'new' },
    { itemId: 'identity', storyId: 'existing', via: 'identity' },
    { itemId: 'same-key', storyId: 's_same-key', via: 'new' },
    { itemId: 'z', storyId: 's_same-key', via: 'identity' },
  ]);
});

it('preserves the closed predecessor without scoring or publishing it', () => {
  const result = advance(input([arrival('new', { repo: 'o/r' })], [story('old', { state: 'closed', keys: [{ kind: 'repo', key: 'o/r' }] })]), cfg, now);
  expect(result.newStories).toEqual([{ id: 's_new', anchorItemId: 'new', previousStoryId: 'old' }]);
  expect(result.scores.map(score => score.storyId)).toEqual(['s_new']);
  expect(result.publish).not.toContain('old');
});

it.each(['arrival-dimension', 'arrival-version', 'anchor-dimension', 'anchor-version', 'item-dimension', 'item-version'])('rejects invalid %s even on identity matches', invalid => {
  const bad = { vector: invalid.endsWith('dimension') ? new Float32Array(3) : vector(), vectorVersion: invalid.endsWith('version') ? 'other' : version };
  const arrivals = [arrival('a', { repo: 'o/r', ...(invalid.startsWith('arrival') ? bad : {}) })];
  const stories = [story('s', { keys: [{ kind: 'repo', key: 'o/r' }],
    ...(invalid.startsWith('anchor') ? { anchor: bad } : {}),
    ...(invalid.startsWith('item') ? { items: [{ itemId: 'i', at: now, ...bad }] } : {}),
  })];
  expect(() => advance(input(arrivals, stories), cfg, now)).toThrow(/dimension|version/);
});

it('rejects observations out of order', () => {
  expect(() => advance(input([arrival('a', { observations: [{ at: now, activity: 1 }, { at: now - 1, activity: 2 }] })]), cfg, now)).toThrow(/observations/i);
});

it('rejects out-of-order observations already attached to a Story', () => {
  expect(() => advance(input([], [story('s', { itemFacts: [arrival('a', {
    observations: [{ at: now, activity: 1 }, { at: now - 1, activity: 2 }],
  })] })]), cfg, now)).toThrow(/observations/i);
});
