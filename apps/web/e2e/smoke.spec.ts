import { expect, test } from '@playwright/test';
import { adminToken } from './support/access.js';

const readerCache = {
  'cache-control': 'no-cache',
  'cloudflare-cdn-cache-control': 'max-age=30, stale-if-error=30',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};

test('Hot feed answers with a Story and the reader headers', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Hot' })).toBeVisible();
  await expect(page.locator('[data-story-id]').first()).toBeVisible();
  for (const [name, value] of Object.entries(readerCache)) {
    expect(response?.headers()[name]).toBe(value);
  }
  expect(response?.headers()['content-security-policy']).toContain("default-src 'none'");
});

test('an unknown address is 404', async ({ request }) => {
  const response = await request.get('/no-such-page');
  expect(response.status()).toBe(404);
});

test('/page/1 redirects to the Hot feed', async ({ request }) => {
  const response = await request.get('/page/1', { maxRedirects: 0 });
  expect(response.status()).toBe(301);
  expect(new URL(response.headers().location ?? '', 'http://127.0.0.1').pathname).toBe('/');
});

test('/admin refuses a request without a token', async ({ request }) => {
  const response = await request.get('/admin');
  expect(response.status()).toBe(403);
  expect(response.headers()['cache-control']).toBe('no-store');
});

test('/admin accepts a signed Admin token', async ({ request }) => {
  const response = await request.get('/admin', {
    headers: { 'Cf-Access-Jwt-Assertion': await adminToken() },
  });
  expect(response.status()).toBe(200);
});

test('a hashed stylesheet is cached for a year and marked nosniff', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="stylesheet"]').first().getAttribute('href');
  expect(href).toMatch(/^\/_astro\/.+\.css$/);
  const response = await request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toMatch(/max-age=31536000/);
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
});
