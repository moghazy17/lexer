import { expect, it } from 'vitest';
import { CandidatePool, decideMatch, type MatchStory } from '../../src/domain/matching.js';
import { cfg, item, now, vector, version } from './helpers/grouping.js';

function story(id: string, overrides: Partial<MatchStory> = {}): MatchStory {
  return { id, state: 'active', keys: [], anchor: { vector: vector(), vectorVersion: version },
    items: [{ itemId: `${id}_item`, at: now, vector: vector(), vectorVersion: version }], ...overrides };
}
function match(stories: readonly MatchStory[], arrival = item('arrival')) {
  return decideMatch(arrival, new CandidatePool(stories, now, version), cfg);
}

it.each([
  [{ canonicalUrl: 'url', repo: 'o/r', hfModel: 'o/m' }, 'url-story'],
  [{ repo: 'o/r', hfModel: 'o/m' }, 'repo-story'],
  [{ hfModel: 'o/m' }, 'model-story'],
])('prefers URL then repo then model for %j', (keys, storyId) => {
  expect(match([
    story('model-story', { keys: [{ kind: 'model', key: 'o/m' }] }),
    story('repo-story', { keys: [{ kind: 'repo', key: 'o/r' }] }),
    story('url-story', { keys: [{ kind: 'url', key: 'url' }] }),
  ], item('arrival', keys))).toEqual({ kind: 'join', storyId, via: 'identity' });
});

it.each([
  [0.9, 0.7, true], [0.9, 0.5, false], [0.7, 1, false], [1, 1, true],
])('requires both recent cosine %s and anchor cosine %s', (recent, anchor, joins) => {
  const result = match([story('s', {
    anchor: { vector: vector(anchor, Math.sqrt(1 - anchor * anchor)), vectorVersion: version },
    items: [{ itemId: 'tangent', at: now, vector: vector(recent, Math.sqrt(1 - recent * recent)), vectorVersion: version }],
  })]);
  expect(result.kind).toBe(joins ? 'join' : 'new');
});

it.each([[-72 * 3600000 - 1, false], [-72 * 3600000, true], [0, true], [1, false]])('uses inclusive 72-hour window at offset %s', (offset, joins) => {
  expect(match([story('s', { items: [{ itemId: 'old', at: now + offset, vector: vector(), vectorVersion: version }] })]).kind).toBe(joins ? 'join' : 'new');
});

it('chooses the best maximum, then the smaller Story id independently of pool order', () => {
  const weaker = story('a', { items: [{ itemId: 'weak', at: now, vector: vector(0.9, Math.sqrt(0.19)), vectorVersion: version }] });
  expect(match([story('z'), weaker, story('b')])).toEqual({ kind: 'join', storyId: 'b', via: 'similarity', similarity: 1 });
  expect(match([story('b'), weaker, story('z')])).toEqual({ kind: 'join', storyId: 'b', via: 'similarity', similarity: 1 });
});

it.each([true, false])('links a closed Story by identity when present, otherwise similarity (%s)', identity => {
  expect(match([story('closed', { state: 'closed', keys: [{ kind: 'repo', key: 'o/r' }] })], item('arrival', identity ? { repo: 'o/r' } : {})))
    .toEqual({ kind: 'new', previousStoryId: 'closed' });
});

it('routes merged Story keys through to the active survivor', () => {
  expect(match([story('merged', { state: 'closed', mergedInto: 'survivor', keys: [{ kind: 'repo', key: 'o/r' }] }), story('survivor')], item('arrival', { repo: 'o/r' })))
    .toEqual({ kind: 'join', storyId: 'survivor', via: 'identity' });
});

it('includes both threshold boundaries and every Float32 component', () => {
  const last = new Float32Array(1024);
  last[1023] = 1;
  const pool = new CandidatePool([story('s', {
    anchor: { vector: last, vectorVersion: version },
    items: [{ itemId: 'last', at: now, vector: last, vectorVersion: version }],
  })], now, version);
  expect(decideMatch(item('a', { vector: last }), pool, { ...cfg, match: { tMatch: 1, tAnchor: 1 } }))
    .toEqual({ kind: 'join', storyId: 's', via: 'similarity', similarity: 1 });
});

it('identity still joins an active Story whose vectors are outside the similarity window', () => {
  expect(match([story('s', { keys: [{ kind: 'repo', key: 'o/r' }], items: [] })], item('a', { repo: 'O/R' })))
    .toEqual({ kind: 'join', storyId: 's', via: 'identity' });
});
