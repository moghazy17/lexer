import { expect, test, type APIRequestContext } from '@playwright/test';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { SAMPLE } from '../scripts/seedData.js';
import { archiveDays, latestIds, querySql, sqlString } from './support/db.js';
import { neverSeenIds } from './support/neverSeen.js';

const readerCache = {
  'cache-control': 'no-cache',
  'cloudflare-cdn-cache-control': 'max-age=30, stale-if-error=30',
};

const crawlerAddresses = [
  { path: '/feed.xml', type: 'application/rss+xml' },
  { path: '/feed.json', type: 'application/feed+json' },
  { path: '/sitemap.xml', type: 'application/xml' },
  { path: '/sitemaps/pages.xml', type: 'application/xml' },
  { path: '/sitemaps/stories-1.xml', type: 'application/xml' },
  { path: '/robots.txt', type: 'text/plain' },
] as const;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: name => name === 'item' || name === 'url' || name === 'sitemap',
});

function parseXml<T>(xml: string): T {
  expect(XMLValidator.validate(xml), xml).toBe(true);
  return parser.parse(xml) as T;
}

function storyIdFromUrl(url: string): string {
  const path = new URL(url).pathname;
  expect(path.startsWith('/stories/'), url).toBe(true);
  return path.slice('/stories/'.length);
}

async function bodyOf(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  return response.text();
}

test('feed and crawler addresses answer 200 with their types and reader cache headers', async ({ request }) => {
  for (const { path, type } of crawlerAddresses) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain(type);
    for (const [name, value] of Object.entries(readerCache)) {
      expect(response.headers()[name], `${path} ${name}`).toBe(value);
    }
  }
});

test('HEAD works on feed and crawler addresses', async ({ request }) => {
  for (const { path, type } of crawlerAddresses) {
    const response = await request.head(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain(type);
    for (const [name, value] of Object.entries(readerCache)) {
      expect(response.headers()[name], `${path} ${name}`).toBe(value);
    }
    expect(await response.text(), path).toBe('');
  }
});

test('unknown Story sitemap files are 404', async ({ request }) => {
  for (const path of ['/sitemaps/stories-2.xml', '/sitemaps/stories-0.xml', '/sitemaps/stories-01.xml', '/sitemaps/stories-x.xml']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test('both feeds hold exactly the 50 newest Stories in order and entry links open', async ({ request }) => {
  const expected = latestIds().slice(0, 50);
  expect(expected).toHaveLength(50);

  const rss = parseXml<{ rss: { channel: { item: { link: string }[] } } }>(await bodyOf(request, '/feed.xml'));
  const rssIds = rss.rss.channel.item.map(item => storyIdFromUrl(item.link));
  expect(rssIds).toEqual(expected);

  const json = JSON.parse(await bodyOf(request, '/feed.json')) as { items: { url: string }[] };
  const jsonIds = json.items.map(item => storyIdFromUrl(item.url));
  expect(jsonIds).toEqual(expected);

  for (const id of expected) {
    const page = await request.get(`/stories/${id}`);
    expect(page.status(), id).toBe(200);
  }
});

test('the sitemap holds exactly the visible Stories and every Archive day', async ({ request }) => {
  const visible = latestIds();
  const days = archiveDays();
  expect(visible.length).toBeGreaterThan(50);
  expect(days.length).toBeGreaterThan(1);

  const index = parseXml<{ sitemapindex: { sitemap: { loc: string }[] } }>(await bodyOf(request, '/sitemap.xml'));
  expect(index.sitemapindex.sitemap.map(entry => new URL(entry.loc).pathname)).toEqual([
    '/sitemaps/pages.xml',
    '/sitemaps/stories-1.xml',
  ]);

  const stories = parseXml<{ urlset: { url: { loc: string }[] } }>(await bodyOf(request, '/sitemaps/stories-1.xml'));
  const storyIds = stories.urlset.url.map(entry => storyIdFromUrl(entry.loc));
  expect([...storyIds].sort()).toEqual([...visible].sort());

  const pages = parseXml<{ urlset: { url: { loc: string }[] } }>(await bodyOf(request, '/sitemaps/pages.xml'));
  const archiveLocs = pages.urlset.url
    .map(entry => new URL(entry.loc).pathname)
    .filter(path => /^\/archive\/\d{4}-\d{2}-\d{2}$/.test(path));
  expect(archiveLocs).toEqual(days.map(day => `/archive/${day}`));
});

test('feeds are discoverable from a reader page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="alternate"][type="application/rss+xml"]')).toHaveAttribute('href', '/feed.xml');
  await expect(page.locator('link[rel="alternate"][type="application/feed+json"]')).toHaveAttribute('href', '/feed.json');
  await expect(page.getByRole('navigation', { name: 'Site information' }).getByRole('link', { name: 'RSS' }))
    .toHaveAttribute('href', '/feed.xml');
  await expect(page.getByRole('navigation', { name: 'Site information' }).getByRole('link', { name: 'JSON feed' }))
    .toHaveAttribute('href', '/feed.json');
});

test('feeds and sitemaps omit Stories readers cannot see, X text and excerpts', async ({ request }) => {
  const forbiddenHeadlines = querySql<{ headline: string | null }>(
    `SELECT headline FROM stories WHERE id IN (${neverSeenIds.map(sqlString).join(', ')})`,
  ).map(row => row.headline).filter((headline): headline is string => !!headline);
  const bodies = await Promise.all([
    bodyOf(request, '/feed.xml'),
    bodyOf(request, '/feed.json'),
    bodyOf(request, '/sitemap.xml'),
    bodyOf(request, '/sitemaps/pages.xml'),
    bodyOf(request, '/sitemaps/stories-1.xml'),
    bodyOf(request, '/robots.txt'),
  ]);
  for (const body of bodies) {
    for (const id of neverSeenIds) expect(body, id).not.toContain(id);
    for (const headline of forbiddenHeadlines) expect(body).not.toContain(headline);
    expect(body).not.toContain(SAMPLE.xTitle);
    expect(body).not.toContain(SAMPLE.excerpt);
  }
});
