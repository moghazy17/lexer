import { expect, test } from '@playwright/test';
import { archiveDayIds, archiveDays, querySql, utcDay } from './support/db.js';

test('the Archive lists every day that has Stories, newest day first', async ({ page }) => {
  const days = archiveDays();
  expect(days.length).toBeGreaterThan(1);
  await page.goto('/archive');
  await expect(page.getByRole('heading', { level: 1, name: 'Archive' })).toBeVisible();
  const hrefs = await page.locator('.archive-days a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
  expect(hrefs).toEqual(days.map(day => `/archive/${day}`));
});

test('an Archive day lists every Story Published that UTC day, closed ones included, newest first', async ({ page }) => {
  const closedDay = querySql<{ published_at: number }>(
    `SELECT published_at FROM stories WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL AND state = 'closed' AND pinned = 0 ORDER BY published_at DESC LIMIT 1`,
  )[0];
  const day = closedDay ? utcDay(closedDay.published_at) : archiveDays()[0]!;
  const expected = archiveDayIds(day);
  await page.goto(`/archive/${day}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('UTC');
  const shown = await page.locator('[data-story-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-story-id')));
  expect(shown).toEqual(expected);
});

test('an Archive day Topic chip keeps only that Topic', async ({ page }) => {
  const day = archiveDays().find(candidate => archiveDayIds(candidate, 'Security').length > 0) ?? archiveDays()[0]!;
  await page.goto(`/archive/${day}`);
  await page.getByRole('navigation', { name: 'Topics' }).getByRole('link', { name: 'Security' }).click();
  await expect(page).toHaveURL(`/archive/${day}/security`);
  const shown = await page.locator('[data-story-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-story-id')));
  expect(shown).toEqual(archiveDayIds(day, 'Security'));
  for (const topic of await page.locator('[data-story-id] .story-topic').allTextContents()) {
    expect(topic).toBe('Security');
  }
});

test('an impossible, empty, malformed or future day is 404', async ({ request }) => {
  const empty = '2020-01-01';
  expect(archiveDays()).not.toContain(empty);
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  for (const path of ['/archive/2026-02-31', `/archive/${empty}`, '/archive/2026-13-01', '/archive/26-01-01', `/archive/${future}`, '/archive/not-a-day']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});
