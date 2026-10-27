import { expect, it } from 'vitest';
import { decidePublication } from '../../src/domain/publication.js';
import type { PublicationInput } from '../../src/domain/publication.js';
import { seededConfig } from './helpers/config.js';

const cfg = seededConfig;
const story: PublicationInput = { published: false, pinned: false, hidden: false, relevant: true,
  hot: 1, active: true, summaryMode: 'none', sourcesAtSummary: [], sourcesNow: ['hn'] };

it.each([
  ['Hide overrides Pin and the bar', { hidden: true, pinned: true }, false],
  ['Pin overrides the Relevance check and bar', { pinned: true, relevant: false, hot: 0 }, true],
  ['Relevance check overrides the bar', { relevant: false, hot: 100 }, false],
  ['below the bar waits', { hot: 0.999 }, false],
  ['at the bar publishes', { hot: 1 }, true],
])('%s', (_name, changes, publishNow) => {
  expect(decidePublication({ ...story, ...changes }, cfg)).toEqual(publishNow
    ? { publishNow: true, summaryNeed: 'first' } : { publishNow: false });
});

it('Published stays sticky below the bar and after a failed Relevance check without publishing again', () => {
  expect(decidePublication({ ...story, published: true, relevant: false, hot: 0, summaryMode: 'haiku' }, cfg))
    .toEqual({ publishNow: false });
  expect(decidePublication({ ...story, published: true, relevant: false, hot: 0 }, cfg))
    .toEqual({ publishNow: false, summaryNeed: 'first' });
});

it.each([
  [['hn'], undefined],
  [['hn', 'x'], undefined],
  [['hn', 'x', 'x'], undefined],
  [['hn', 'x', 'rss:Lab'], 'rewrite'],
  [['x', 'rss:Lab', 'github'], 'rewrite'],
] as const)('rewrites only for two distinct new publisher-deduped Sources: %j', (sourcesNow, summaryNeed) => {
  const decision = decidePublication({ ...story, published: true, summaryMode: 'haiku', sourcesAtSummary: ['hn'], sourcesNow }, cfg);
  expect(decision).toEqual(summaryNeed ? { publishNow: false, summaryNeed } : { publishNow: false });
});

it.each(['fallback'] as const)('upgrades %s only while active, even below the bar', summaryMode => {
  const published = { ...story, published: true, hot: 0, summaryMode };
  expect(decidePublication(published, cfg)).toEqual({ publishNow: false, summaryNeed: 'upgrade' });
  expect(decidePublication({ ...published, active: false }, cfg)).toEqual({ publishNow: false });
  expect(decidePublication({ ...published, sourcesNow: ['hn', 'x', 'github'] }, cfg))
    .toEqual({ publishNow: false, summaryNeed: 'rewrite' });
  expect(decidePublication({ ...published, hidden: true, pinned: true }, cfg)).toEqual({ publishNow: false });
});

it('does not summarize an unpublished Story until it qualifies', () => {
  expect(decidePublication({ ...story, hot: 0, summaryMode: 'links_only', sourcesNow: ['hn', 'x', 'github'] }, cfg))
    .toEqual({ publishNow: false });
});

it('keeps an active links-only Story awaiting its first summary', () => {
  expect(decidePublication({ ...story, published: true, summaryMode: 'links_only' }, cfg)).toEqual({ publishNow: false, summaryNeed: 'first' });
});
