import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { SAMPLE } from '../scripts/seedData.js';
import {
  archiveDays,
  feedPagePath,
  hotFeedIds,
  hotLevel,
  latestIds,
  listedStoryIds,
  querySql,
  sqlString,
} from './support/db.js';

const pageSize = 30;

const neverSeenIds = [
  SAMPLE.hiddenStoryId,
  SAMPLE.hiddenPinnedStoryId,
  SAMPLE.mergedIntoHiddenStoryId,
  SAMPLE.mergedStoryId,
  SAMPLE.mergeChainMiddleId,
  SAMPLE.unpublishedHotStoryId,
  SAMPLE.unpublishedLowStoryId,
  SAMPLE.noHeadlineStoryId,
] as const;

async function htmlOf(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  return response.text();
}

async function allFeedHtml(request: APIRequestContext, tab: 'hot' | 'latest'): Promise<string[]> {
  const pages: string[] = [];
  for (let page = 1; ; page += 1) {
    const path = feedPagePath(tab, page);
    const response = await request.get(path);
    if (page > 1 && response.status() === 404) break;
    expect(response.status(), path).toBe(200);
    pages.push(await response.text());
    if (listedStoryIds(pages[pages.length - 1]!).length < pageSize) break;
  }
  return pages;
}

function listedIds(page: Page) {
  return page.locator('[data-story-list] [data-story-id]');
}

async function idsOn(page: Page): Promise<string[]> {
  return listedIds(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-story-id')!));
}

test('Hot feed lists Pinned Stories first, then falling Hot score', async ({ page, request }) => {
  const expected = hotFeedIds();
  const shown: string[] = [];
  for (let pageNumber = 1; ; pageNumber += 1) {
    const path = feedPagePath('hot', pageNumber);
    const response = await request.get(path);
    if (pageNumber > 1 && response.status() === 404) break;
    expect(response.status(), path).toBe(200);
    const ids = listedStoryIds(await response.text());
    shown.push(...ids);
    if (ids.length < pageSize) break;
  }
  expect(shown).toEqual(expected);
  expect(shown.slice(0, 2)).toEqual([SAMPLE.closedPinnedStoryId, SAMPLE.pinnedStoryId]);
  await page.goto('/');
  expect(await idsOn(page)).toEqual(expected.slice(0, pageSize));
});

test('Hot badge is on when the Hot score reaches the Hot level, and off below it', async ({ page }) => {
  const level = hotLevel();
  const rows = querySql<{ id: string; hot_score: number; state: string }>(
    `SELECT id, hot_score, state FROM stories WHERE id IN (${hotFeedIds().slice(0, pageSize).map(sqlString).join(', ')})`,
  );
  const byId = new Map(rows.map(row => [row.id, row]));
  await page.goto('/');
  for (const id of await idsOn(page)) {
    const story = byId.get(id);
    expect(story, id).toBeDefined();
    const hot = story!.state === 'active' && story!.hot_score >= level;
    const badge = page.locator(`[data-story-id="${id}"]`).getByText('Hot', { exact: true });
    if (hot) await expect(badge).toBeVisible();
    else await expect(badge).toHaveCount(0);
  }
  expect([...byId.values()].some(row => row.state === 'active' && row.hot_score >= level)).toBe(true);
  expect([...byId.values()].some(row => row.hot_score < level)).toBe(true);
});

test('a Topic chip filters the Hot feed and has its own address', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'Security' }).click();
  await expect(page).toHaveURL('/topics/security');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hot: Security');
  const expected = hotFeedIds('Security');
  expect(await idsOn(page)).toEqual(expected.slice(0, pageSize));
  for (const topic of await page.locator('[data-story-id] .story-topic').allTextContents()) {
    expect(topic).toBe('Security');
  }
});

test('Latest keeps the chosen Topic and lists newest Published first', async ({ page }) => {
  await page.goto('/topics/security');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Latest' }).click();
  await expect(page).toHaveURL('/latest/topics/security');
  const expected = latestIds('Security');
  expect(await idsOn(page)).toEqual(expected.slice(0, pageSize));
  await expect(page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'Security' }))
    .toHaveAttribute('aria-current', 'page');
});

test('Load more adds the next 30 Stories without duplicates and disappears at the end', async ({ page }) => {
  const expected = hotFeedIds();
  expect(expected.length).toBeGreaterThan(pageSize);
  await page.goto('/');
  await expect(listedIds(page)).toHaveCount(pageSize);
  await page.getByRole('link', { name: 'Load more' }).click();
  await expect(listedIds(page)).toHaveCount(Math.min(pageSize * 2, expected.length));
  const afterMore = await idsOn(page);
  expect(new Set(afterMore).size).toBe(afterMore.length);
  expect(afterMore).toEqual(expected.slice(0, afterMore.length));

  while (await page.getByRole('link', { name: 'Load more' }).count()) {
    const before = (await idsOn(page)).length;
    await page.getByRole('link', { name: 'Load more' }).click();
    await expect(listedIds(page)).toHaveCount(Math.min(before + pageSize, expected.length));
  }
  expect(await idsOn(page)).toEqual(expected);
  await expect(page.getByRole('link', { name: 'Load more' })).toHaveCount(0);
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false });

  test('Load more opens /page/2 with the Stories the button would have added', async ({ page }) => {
    const expected = hotFeedIds();
    await page.goto('/');
    const first = await idsOn(page);
    expect(first).toEqual(expected.slice(0, pageSize));
    await page.getByRole('link', { name: 'Load more' }).click();
    await expect(page).toHaveURL('/page/2');
    expect(await idsOn(page)).toEqual(expected.slice(pageSize, pageSize * 2));
  });
});

test('a failed fetch during Load more falls back to opening the next page', async ({ page }) => {
  const expected = hotFeedIds();
  await page.goto('/');
  await page.route('**/page/2', route => {
    if (route.request().resourceType() === 'document') return route.continue();
    return route.abort();
  });
  await page.getByRole('link', { name: 'Load more' }).click();
  await expect(page).toHaveURL('/page/2');
  expect(await idsOn(page)).toEqual(expected.slice(pageSize, pageSize * 2));
});

test('a page past the end, a malformed page and a capitalised Topic are 404', async ({ request }) => {
  const last = Math.ceil(hotFeedIds().length / pageSize);
  for (const path of [`/page/${last + 1}`, '/page/0', '/page/02', '/topics/Security']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test('/latest/page/1 redirects to Latest', async ({ request }) => {
  const response = await request.get('/latest/page/1', { maxRedirects: 0 });
  expect(response.status()).toBe(301);
  expect(new URL(response.headers().location ?? '', 'http://127.0.0.1').pathname).toBe('/latest');
});

test('readers never see hidden, Merged, unpublished or Headline-less Stories, X text or excerpts', async ({ request }) => {
  const forbiddenText = [
    SAMPLE.xTitle,
    SAMPLE.excerpt,
    ...querySql<{ headline: string | null }>(
      `SELECT headline FROM stories WHERE id IN (${neverSeenIds.map(sqlString).join(', ')})`,
    ).map(row => row.headline).filter((headline): headline is string => !!headline),
  ];
  const day = archiveDays()[0];
  expect(day).toBeDefined();
  const pages = [
    ...await allFeedHtml(request, 'hot'),
    ...await allFeedHtml(request, 'latest'),
    await htmlOf(request, `/archive/${day}`),
    await htmlOf(request, `/stories/${SAMPLE.allSourcesStoryId}`),
    await htmlOf(request, `/stories/${SAMPLE.htmlStoryId}`),
  ];
  for (const html of pages) {
    for (const id of neverSeenIds) expect(html, id).not.toContain(id);
    for (const text of forbiddenText) expect(html).not.toContain(text);
  }
});
