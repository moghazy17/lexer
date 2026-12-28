import { expect, it } from 'vitest';
import { TOPICS, archivePath, feedPath, parseDay, parseFeedPath, parsePage, parseTopic, type FeedView } from '../../src/domain/feedPath.js';

it.each([
  [{ tab: 'hot', page: 1 }, '/'],
  [{ tab: 'hot', page: 3 }, '/page/3'],
  [{ tab: 'hot', topic: 'Security', page: 1 }, '/topics/security'],
  [{ tab: 'hot', topic: 'Security', page: 3 }, '/topics/security/page/3'],
  [{ tab: 'latest', page: 1 }, '/latest'],
  [{ tab: 'latest', page: 3 }, '/latest/page/3'],
  [{ tab: 'latest', topic: 'Security', page: 1 }, '/latest/topics/security'],
  [{ tab: 'latest', topic: 'Security', page: 3 }, '/latest/topics/security/page/3'],
] as const)('builds %j as %s', (view: FeedView, path: string) => {
  expect(feedPath(view)).toBe(path);
});

it('lists the Topics in display order', () => {
  expect(TOPICS).toEqual(['Models', 'Tools', 'Repos', 'Security', 'Industry']);
});

it.each([['1', 1], ['2', 2], ['100000', 100000]] as const)('parses page %s as %i', (value, page) => {
  expect(parsePage(value)).toBe(page);
});

it.each(['0', '02', '-1', '1.5', '1e3', '', ' 2', '2 ', '+2', 'x', '100001'])('rejects page %j', value => {
  expect(parsePage(value)).toBeUndefined();
});

it.each([
  ['models', 'Models'],
  ['tools', 'Tools'],
  ['repos', 'Repos'],
  ['security', 'Security'],
  ['industry', 'Industry'],
] as const)('parses Topic %s as %s', (value, topic) => {
  expect(parseTopic(value)).toBe(topic);
});

it.each(['Security', 'SECURITY', 'security ', '', 'ai', 'security/models'])('rejects Topic %j', value => {
  expect(parseTopic(value)).toBeUndefined();
});

it.each([
  ['2026-12-27', 1798329600000, 1798416000000],
  ['2024-02-29', 1709164800000, 1709251200000],
  ['2026-12-31', 1798675200000, 1798761600000],
] as const)('parses day %s as the UTC range from %i to %i, end exclusive', (day, start, end) => {
  expect(parseDay(day)).toEqual({ start, end });
});

it.each(['2026-02-30', '2026-2-3', '20261227', '2026-02-29', '2026-13-01', '2026-00-10', '2026-01-00',
  '2026-01-32', '', '2026-12-27T00:00:00Z', '2026-12-27\n', '2026/12/27'])('rejects day %j', value => {
  expect(parseDay(value)).toBeUndefined();
});

it.each([
  [{ day: '2026-12-27' }, '/archive/2026-12-27'],
  [{ day: '2026-12-27', topic: 'Security' }, '/archive/2026-12-27/security'],
  [{ day: '2024-02-29', topic: 'Models' }, '/archive/2024-02-29/models'],
] as const)('builds archive path %j as %s', (parts: { day: string; topic?: 'Security' | 'Models' }, path: string) => {
  expect(archivePath(parts)).toBe(path);
});

it.each([
  ['/', { tab: 'hot', page: 1 }],
  ['/page/1', { tab: 'hot', page: 1 }],
  ['/page/3', { tab: 'hot', page: 3 }],
  ['/topics/security', { tab: 'hot', topic: 'Security', page: 1 }],
  ['/topics/security/page/3', { tab: 'hot', topic: 'Security', page: 3 }],
  ['/latest', { tab: 'latest', page: 1 }],
  ['/latest/page/1', { tab: 'latest', page: 1 }],
  ['/latest/page/3', { tab: 'latest', page: 3 }],
  ['/latest/topics/models', { tab: 'latest', topic: 'Models', page: 1 }],
  ['/latest/topics/models/page/2', { tab: 'latest', topic: 'Models', page: 2 }],
] as const)('parses feed path %s as %j', (pathname, view: FeedView) => {
  expect(parseFeedPath(pathname)).toEqual(view);
});

it.each([
  '/page/0',
  '/page/02',
  '/page/x',
  '/page/2/extra',
  '/topics/Security',
  '/topics/ai',
  '/topics/security/page/0',
  '/latest/topics/Security',
  '/latest/page/02',
  '/archive',
  '/about',
  '',
])('rejects feed path %j', pathname => {
  expect(parseFeedPath(pathname)).toBeUndefined();
});
