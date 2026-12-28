import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { SAMPLE } from '../scripts/seedData.js';
import { adminToken, previewPort } from './support/access.js';
import { archiveDays } from './support/db.js';

const origin = `http://127.0.0.1:${previewPort}`;
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** `@axe-core/playwright` types `page` against a different playwright-core copy than `@playwright/test`. */
function axeOn(page: Page): AxeBuilder {
  return new AxeBuilder({ page: page as never }).withTags(wcagTags);
}

async function publicPaths(): Promise<string[]> {
  const day = archiveDays()[0]!;
  return ['/', '/latest', '/topics/security', '/archive', `/archive/${day}`, `/stories/${SAMPLE.allSourcesStoryId}`, '/about', '/privacy', '/no-such-page'];
}

async function adminPage(browser: Browser, path: string): Promise<Page> {
  const context = await browser.newContext({
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': await adminToken() },
    bypassCSP: true,
  });
  const page = await context.newPage();
  await page.goto(path);
  return page;
}

test('footer links open About and Privacy', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Site information' }).getByRole('link', { name: 'About' }).click();
  await expect(page).toHaveURL('/about');
  await expect(page.getByRole('heading', { level: 1, name: 'About Lexer' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Site information' }).getByRole('link', { name: 'Privacy' }).click();
  await expect(page).toHaveURL('/privacy');
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
});

test('About names the fetcher and the contact address', async ({ page }) => {
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'The fetcher' })).toBeVisible();
  await expect(page.locator('#fetcher')).toBeVisible();
  await expect(page.getByRole('link', { name: 'hello@lexer.news' })).toHaveAttribute('href', 'mailto:hello@lexer.news');
});

test('no page sets a cookie', async ({ page, context }) => {
  for (const path of await publicPaths()) {
    const response = await page.goto(path);
    expect(response?.headers()['set-cookie'], path).toBeUndefined();
  }
  expect(await context.cookies()).toEqual([]);
});

test('no request leaves the site origin', async ({ page }) => {
  const foreign: string[] = [];
  page.on('request', request => {
    const url = request.url();
    if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) return;
    if (!url.startsWith(origin)) foreign.push(url);
  });
  for (const path of await publicPaths()) await page.goto(path);
  expect(foreign).toEqual([]);
});

test('pages have no console errors or CSP violations', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', error => problems.push(error.message));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      console.error(`CSP ${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  for (const path of (await publicPaths()).filter(path => path !== '/no-such-page')) {
    await page.goto(path);
  }
  const missing = await page.goto('/no-such-page');
  expect(missing?.status()).toBe(404);
  expect(problems.filter(text => text !== 'Failed to load resource: the server responded with a status of 404 (Not Found)')).toEqual([]);
});

test('WCAG 2.2 AA holds on every page type in light and dark', async ({ page, browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'Desktop Chrome', 'axe once per colour scheme is enough');
  const day = archiveDays()[0]!;
  const reader = ['/', '/latest', '/topics/security', '/archive', `/archive/${day}`, `/stories/${SAMPLE.allSourcesStoryId}`, '/about', '/privacy', '/no-such-page'];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const path of reader) {
      await page.goto(path);
      const results = await axeOn(page).analyze();
      expect(results.violations, `${path} ${colorScheme}`).toEqual([]);
    }
    for (const path of ['/admin', `/admin/merge?story=${SAMPLE.allSourcesStoryId}`]) {
      const admin = await adminPage(browser, path);
      await admin.emulateMedia({ colorScheme });
      const results = await axeOn(admin).analyze();
      expect(results.violations, `${path} ${colorScheme}`).toEqual([]);
      await admin.context().close();
    }
  }
});

test('pages do not scroll sideways at 320px', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'Desktop Chrome', 'one 320px pass is enough');
  await page.setViewportSize({ width: 320, height: 640 });
  const day = archiveDays()[0]!;
  const paths = ['/', '/latest', '/topics/security', '/archive', `/archive/${day}`, `/stories/${SAMPLE.allSourcesStoryId}`, '/about', '/privacy', '/no-such-page'];
  for (const path of paths) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  for (const path of ['/admin', `/admin/merge?story=${SAMPLE.allSourcesStoryId}`]) {
    const admin = await adminPage(page.context().browser()!, path);
    await admin.setViewportSize({ width: 320, height: 640 });
    const overflow = await admin.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
    await admin.context().close();
  }
});
