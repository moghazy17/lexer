import { expect, it } from 'vitest';
import { publishedSummaryNeed, type PublicationInput } from '../../src/domain/publication.js';

const story: PublicationInput = { published: true, hidden: false, active: true, summaryMode: 'none',
  sourcesAtSummary: [], sourcesNow: ['hn'] };

it.each([
  ['a Published Story without a summary', {}, 'first'],
  ['a hidden Story', { hidden: true }, undefined],
  ['an unpublished Story', { published: false }, undefined],
  ['an active links-only Story', { summaryMode: 'links_only' }, 'first'],
  ['a closed links-only Story', { summaryMode: 'links_only', active: false }, undefined],
] as const)('determines whether %s needs a first summary', (_name, changes, need) => {
  expect(publishedSummaryNeed({ ...story, ...changes })).toBe(need);
});

it.each([
  [['hn'], undefined],
  [['hn', 'x'], undefined],
  [['hn', 'x', 'x'], undefined],
  [['hn', 'x', 'rss:Lab'], 'rewrite'],
  [['x', 'rss:Lab', 'github'], 'rewrite'],
] as const)('rewrites only for two distinct new publisher-deduped Sources: %j', (sourcesNow, summaryNeed) => {
  expect(publishedSummaryNeed({ ...story, summaryMode: 'haiku', sourcesAtSummary: ['hn'], sourcesNow })).toBe(summaryNeed);
});

it('upgrades a fallback summary while active and rewrites it if two Sources joined', () => {
  const published = { ...story, summaryMode: 'fallback' as const, sourcesAtSummary: ['hn'] };
  expect(publishedSummaryNeed(published)).toBe('upgrade');
  expect(publishedSummaryNeed({ ...published, active: false })).toBeUndefined();
  expect(publishedSummaryNeed({ ...published, sourcesNow: ['hn', 'x', 'github'] })).toBe('rewrite');
});
