import { expect, test, type APIRequestContext } from '@playwright/test';
import { SAMPLE } from '../scripts/seedData.js';
import { hotLevel, querySql, sqlString, storyHeadline, storySummary } from './support/db.js';

const unknownStoryId = `s_${'0'.repeat(26)}`;

async function storyHtml(request: APIRequestContext, id: string) {
  return request.get(`/stories/${id}`, { maxRedirects: 0 });
}

test('a Story page shows every part of FR-013', async ({ page }) => {
  const id = SAMPLE.allSourcesStoryId;
  const headline = storyHeadline(id);
  const summary = storySummary(id);
  const items = querySql<{ title: string; source_name: string; kind: string; author: string | null }>(
    `SELECT items.title, sources.name AS source_name, sources.kind, items.author FROM items JOIN sources ON sources.id = items.source_id WHERE items.story_id = ${sqlString(id)} AND items.removed_at IS NULL ORDER BY items.first_seen_at, items.id`,
  );
  const story = querySql<{ topic: string; hot_score: number; state: string; published_at: number }>(
    `SELECT topic, hot_score, state, published_at FROM stories WHERE id = ${sqlString(id)}`,
  )[0]!;

  await page.goto(`/stories/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: headline })).toBeVisible();
  if (summary) await expect(page.getByText(summary, { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: story.topic })).toBeVisible();
  const hot = story.state === 'active' && story.hot_score >= hotLevel();
  const badge = page.locator('.story-page').getByText('Hot', { exact: true });
  if (hot) await expect(badge).toBeVisible();
  else await expect(badge).toHaveCount(0);
  await expect(page.locator('.story-page-details .story-time')).toContainText('Published');
  await expect(page.locator('.story-page-details .story-time')).toContainText('UTC');
  await expect(page.getByRole('heading', { name: 'Items' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bump timeline' })).toBeVisible();

  for (const item of items) {
    const label = item.kind === 'x' ? `Post by @${item.author} on X` : item.title;
    const row = page.locator('.story-item').filter({
      has: page.locator('.story-item-source', { hasText: item.source_name }),
    });
    await expect(row.getByText(label, { exact: true })).toBeVisible();
    await expect(row.locator('.story-item-source')).toHaveText(item.source_name);
  }
});

test('Previously links to a readable older Story, skips a hidden one, and follows a Merge', async ({ page }) => {
  await page.goto(`/stories/${SAMPLE.previousStoryId}`);
  const previous = page.getByRole('link', { name: storyHeadline(SAMPLE.previousClosedStoryId) });
  await expect(page.getByText('Previously:')).toBeVisible();
  await expect(previous).toHaveAttribute('href', `/stories/${SAMPLE.previousClosedStoryId}`);

  await page.goto(`/stories/${SAMPLE.previousHiddenStoryId}`);
  await expect(page.getByText('Previously:')).toHaveCount(0);
  await expect(page.locator(`a[href="/stories/${SAMPLE.hiddenStoryId}"]`)).toHaveCount(0);

  await page.goto(`/stories/${SAMPLE.previousMergedStoryId}`);
  await expect(page.getByText('Previously:')).toBeVisible();
  await expect(page.getByRole('link', { name: storyHeadline(SAMPLE.mergeSurvivorId) }))
    .toHaveAttribute('href', `/stories/${SAMPLE.mergeSurvivorId}`);
});

test('a Merged chain answers 301 straight to the survivor', async ({ request }) => {
  for (const id of [SAMPLE.mergedStoryId, SAMPLE.mergeChainMiddleId]) {
    const response = await storyHtml(request, id);
    expect(response.status(), id).toBe(301);
    expect(new URL(response.headers().location ?? '', 'http://127.0.0.1').pathname)
      .toBe(`/stories/${SAMPLE.mergeSurvivorId}`);
  }
});

test('hidden, unpublished, no Headline, Merged into a hidden Story and an unknown id share one 404', async ({ request }) => {
  const paths = [
    SAMPLE.hiddenStoryId,
    SAMPLE.hiddenPinnedStoryId,
    SAMPLE.unpublishedHotStoryId,
    SAMPLE.unpublishedLowStoryId,
    SAMPLE.noHeadlineStoryId,
    SAMPLE.mergedIntoHiddenStoryId,
    unknownStoryId,
  ];
  const bodies: string[] = [];
  for (const id of paths) {
    const response = await storyHtml(request, id);
    expect(response.status(), id).toBe(404);
    const body = await response.text();
    expect(body).not.toContain(id);
    const headline = querySql<{ headline: string | null }>(`SELECT headline FROM stories WHERE id = ${sqlString(id)}`)[0]?.headline;
    if (headline) expect(body).not.toContain(headline);
    bodies.push(body);
  }
  for (const body of bodies) expect(body).toBe(bodies[0]);
});

test('a links-only Story shows its Headline and Item links', async ({ page }) => {
  await page.goto(`/stories/${SAMPLE.linksOnlyStoryId}`);
  await expect(page.getByRole('heading', { level: 1, name: storyHeadline(SAMPLE.linksOnlyStoryId) })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Items' })).toBeVisible();
  await expect(page.locator('.story-item a, .story-item span.story-item-label').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Not found' })).toHaveCount(0);
});

test('X Items read Post by @handle on X and link to x.com', async ({ page }) => {
  const items = querySql<{ author: string; source_key: string }>(
    `SELECT items.author, items.source_key FROM items JOIN sources ON sources.id = items.source_id WHERE items.story_id = ${sqlString(SAMPLE.allSourcesStoryId)} AND sources.kind = 'x' AND items.removed_at IS NULL`,
  );
  expect(items.length).toBeGreaterThan(0);
  await page.goto(`/stories/${SAMPLE.allSourcesStoryId}`);
  await expect(page.getByText(SAMPLE.xTitle)).toHaveCount(0);
  for (const item of items) {
    const link = page.getByRole('link', { name: `Post by @${item.author} on X` });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `https://x.com/${item.author}/status/${item.source_key}`);
  }
});

test('an Item with a javascript: link is shown without a link', async ({ page }) => {
  const item = querySql<{ title: string }>(
    `SELECT title FROM items WHERE story_id = ${sqlString(SAMPLE.htmlStoryId)} AND url = 'javascript:alert(1)'`,
  )[0]!;
  await page.goto(`/stories/${SAMPLE.htmlStoryId}`);
  const unsafe = page.locator('.story-item').filter({ has: page.locator('span.story-item-label', { hasText: item.title }) });
  await expect(unsafe.locator('span.story-item-label')).toBeVisible();
  await expect(unsafe.locator('a')).toHaveCount(0);
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
});

test('markup in a Headline is shown as text and runs nothing', async ({ page }) => {
  const dialogs: string[] = [];
  const errors: string[] = [];
  page.on('dialog', dialog => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  page.on('pageerror', error => errors.push(error.message));
  const headline = storyHeadline(SAMPLE.htmlStoryId);
  expect(headline).toContain('<script>alert(1)</script>');
  await page.goto(`/stories/${SAMPLE.htmlStoryId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(headline);
  expect(await page.locator('script').evaluateAll(nodes => nodes.map(node => node.textContent ?? ''))).not.toContain('alert(1)');
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test('Bump timeline names only the Sources that are new at each of the 6 Bumps', async ({ page }) => {
  const id = SAMPLE.allSourcesStoryId;
  const bumps = querySql<{ n: number }>(
    `SELECT COUNT(*) AS n FROM bumps WHERE story_id = ${sqlString(id)}`,
  )[0]!;
  expect(bumps.n).toBe(6);

  await page.goto(`/stories/${id}`);
  await expect(page.getByRole('heading', { name: 'Bump timeline' })).toBeVisible();
  await expect(page.locator('.bump-entry')).toHaveCount(6);
  expect(await page.locator('.bump-reason').allTextContents()).toEqual([
    'New Item from GitHub',
    'New Item from X Watchlist',
    'New Item from Hugging Face Blog',
    'New Item from Hugging Face Daily Papers',
    'New Item from Hugging Face Models',
    'New Item from Hacker News',
  ]);
});

test('40 Bumps fold older days', async ({ page }) => {
  const bumps = querySql<{ n: number }>(
    `SELECT COUNT(*) AS n FROM bumps WHERE story_id = ${sqlString(SAMPLE.manyBumpsStoryId)}`,
  )[0]!;
  expect(bumps.n).toBe(40);
  await page.goto(`/stories/${SAMPLE.manyBumpsStoryId}`);
  await expect(page.getByRole('heading', { name: 'Bump timeline' })).toBeVisible();
  const older = page.locator('details.bump-older');
  await expect(older).toBeVisible();
  await expect(older.locator('summary')).toContainText('Earlier Bumps');
  await expect(older).not.toHaveAttribute('open', '');
});

test('a Story page names its canonical address and Open Graph tags', async ({ page }) => {
  const id = SAMPLE.allSourcesStoryId;
  const headline = storyHeadline(id);
  const summary = storySummary(id);
  const canonical = `https://lexer.news/stories/${id}`;
  await page.goto(`/stories/${id}`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', canonical);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', new RegExp(headline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  if (summary) await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', summary);
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
});
