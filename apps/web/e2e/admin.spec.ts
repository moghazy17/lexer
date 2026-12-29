import { expect, test, type Browser, type Page } from '@playwright/test';
import { generateKeyPair, SignJWT } from 'jose';
import { SAMPLE } from '../scripts/seedData.js';
import { accessAdminAud, accessTeamDomain, adminEmail, adminToken, previewPort } from './support/access.js';
import { executeSql, hotFeedIds, queryOne, querySql, sqlString, storyHeadline, utcDay } from './support/db.js';

const origin = `http://127.0.0.1:${previewPort}`;
const adminPaths = ['/admin', '/admin/merge', '/admin/actions', '/Admin'] as const;
const runningRunId = 'e2e-running-run';

async function signedIn(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': await adminToken() },
  });
  return context.newPage();
}

async function forgedToken(): Promise<string> {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: accessTeamDomain,
    aud: [accessAdminAud],
    email: adminEmail,
    nbf: now - 10,
    iat: now - 10,
    exp: now + 300,
  }).setProtectedHeader({ alg: 'RS256', kid: 'lexer-e2e' }).sign(privateKey);
}

function pinTarget(): { id: string; headline: string } {
  return queryOne<{ id: string; headline: string }>(
    `SELECT id, headline FROM stories WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL AND pinned = 0 AND state = 'active' AND id NOT IN (${SAMPLE.mergeCandidates.map(sqlString).join(', ')}) ORDER BY hot_score DESC, id LIMIT 1`,
  );
}

function hideTarget(): { id: string; headline: string; day: string } {
  const row = queryOne<{ id: string; headline: string; published_at: number }>(
    `SELECT id, headline, published_at FROM stories WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL AND pinned = 0 AND id NOT IN (${SAMPLE.mergeCandidates.map(sqlString).join(', ')}) ORDER BY published_at DESC, id LIMIT 1`,
  );
  return { id: row.id, headline: row.headline, day: utcDay(row.published_at) };
}

async function openAdminStory(page: Page, headline: string): Promise<void> {
  await page.goto(`/admin?q=${encodeURIComponent(headline.split(' ').slice(0, 3).join(' '))}`);
  await expect(page.locator(`[data-story-id]`).filter({ hasText: headline })).toBeVisible();
}

test('a stranger, a forged token, a tester token and an expired token get the same 403', async () => {
  const now = Math.floor(Date.now() / 1000);
  const tokens: Record<string, string | undefined> = {
    stranger: undefined,
    forged: await forgedToken(),
    tester: await adminToken({ aud: ['lexer-web-tester'] }),
    expired: await adminToken({ iat: now - 400, nbf: now - 400, exp: now - 120 }),
  };
  let body: string | undefined;
  for (const [kind, token] of Object.entries(tokens)) {
    for (const path of adminPaths) {
      const headers: Record<string, string> = token ? { 'Cf-Access-Jwt-Assertion': token } : {};
      const method = path === '/admin/actions' ? 'POST' : 'GET';
      const response = await fetch(`${origin}${path}`, {
        method,
        headers: {
          ...headers,
          ...(method === 'POST' ? { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: method === 'POST' ? 'id=e1c49a60-4e83-4704-a654-d4dc4f404441&action=pin&story=' + SAMPLE.pinnedStoryId : undefined,
        redirect: 'manual',
      });
      expect(response.status, `${kind} ${path}`).toBe(403);
      const text = await response.text();
      body ??= text;
      expect(text, `${kind} ${path}`).toBe(body);
    }
  }
});

test('a POST from another origin is refused even with a valid token', async () => {
  const response = await fetch(`${origin}/admin/actions`, {
    method: 'POST',
    headers: {
      'Cf-Access-Jwt-Assertion': await adminToken(),
      Origin: 'https://evil.example',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `id=${crypto.randomUUID()}&action=pin&story=${SAMPLE.pinnedStoryId}`,
    redirect: 'manual',
  });
  expect(response.status).toBe(403);
  expect(await response.text()).toBe('Forbidden');
  expect(queryOne<{ pinned: number }>(`SELECT pinned FROM stories WHERE id = ${sqlString(SAMPLE.pinnedStoryId)}`).pinned).toBe(1);
});

test('a 200-letter search answers 200 with the empty message', async ({ browser }) => {
  const page = await signedIn(browser);
  try {
    const response = await page.goto(`/admin?q=${'a'.repeat(200)}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByText('No Stories match these criteria.')).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('Pin puts a Story on top of the Hot feed and unpin removes it', async ({ browser }) => {
  const target = pinTarget();
  const page = await signedIn(browser);
  try {
    await openAdminStory(page, target.headline);
    await page.locator(`[data-story-id="${target.id}"]`).getByRole('button', { name: 'Pin' }).click();
    await expect(page.getByRole('status')).toHaveText('Story Pinned.');
    await page.goto('/');
    await expect(page.locator('[data-story-id]').first()).toHaveAttribute('data-story-id', target.id);
    await expect(page.locator(`[data-story-id="${target.id}"]`).getByText('Pinned')).toBeVisible();

    await openAdminStory(page, target.headline);
    await page.locator(`[data-story-id="${target.id}"]`).getByRole('button', { name: 'Unpin' }).click();
    await expect(page.getByRole('status')).toHaveText('Story unpinned.');
    expect(hotFeedIds()[0]).not.toBe(target.id);
    await page.goto('/');
    await expect(page.locator(`[data-story-id="${target.id}"]`).getByText('Pinned')).toHaveCount(0);
  } finally {
    executeSql(`UPDATE stories SET pinned = 0 WHERE id = ${sqlString(target.id)}`);
    await page.context().close();
  }
});

test('Hide removes a Story from reader pages and unhide brings it back', async ({ browser }) => {
  const target = hideTarget();
  const page = await signedIn(browser);
  try {
    await openAdminStory(page, target.headline);
    await page.locator(`[data-story-id="${target.id}"]`).getByRole('button', { name: 'Hide' }).click();
    await expect(page.getByRole('status')).toContainText('Story hidden');

    await expect.poll(async () => (await page.request.get('/')).text()).not.toContain(target.id);
    expect(await (await page.request.get('/latest')).text()).not.toContain(target.id);
    expect(await (await page.request.get(`/archive/${target.day}`)).text()).not.toContain(target.id);
    expect((await page.request.get(`/stories/${target.id}`)).status()).toBe(404);

    await page.goto(`/admin?q=${encodeURIComponent(target.headline.split(' ').slice(0, 3).join(' '))}&state=hidden`);
    await page.locator(`[data-story-id="${target.id}"]`).getByRole('button', { name: 'Unhide' }).click();
    await expect(page.getByRole('status')).toHaveText('Story unhidden.');
    await expect.poll(async () => (await page.request.get(`/stories/${target.id}`)).status()).toBe(200);
    expect(await (await page.request.get('/latest')).text()).toContain(target.id);
  } finally {
    executeSql(`UPDATE stories SET hidden = 0 WHERE id = ${sqlString(target.id)}`);
    await page.context().close();
  }
});

test('Pinning an unpublished Story says it appears after the next run', async ({ browser }) => {
  const page = await signedIn(browser);
  const id = SAMPLE.unpublishedLowStoryId;
  try {
    await page.goto('/admin?state=unpublished');
    await page.locator(`[data-story-id="${id}"]`).getByRole('button', { name: 'Pin' }).click();
    await expect(page.getByRole('status')).toHaveText('Story Pinned. It is not Published yet and will appear after the next run.');
    await page.goto('/');
    await expect(page.locator(`[data-story-id="${id}"]`)).toHaveCount(0);
    await page.goto('/admin?state=unpublished');
    await page.locator(`[data-story-id="${id}"]`).getByRole('button', { name: 'Unpin' }).click();
    await expect(page.getByRole('status')).toHaveText('Story unpinned.');
  } finally {
    executeSql(`UPDATE stories SET pinned = 0 WHERE id = ${sqlString(id)}`);
    await page.context().close();
  }
});

function mergePair(): [string, string] {
  const rows = querySql<{ id: string }>(
    `SELECT id FROM stories WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL AND state = 'active' AND id NOT IN (${SAMPLE.mergeCandidates.map(sqlString).join(', ')}) ORDER BY id LIMIT 2`,
  );
  if (rows.length < 2) throw new Error('need two active Stories for a refused Merge');
  return [rows[0]!.id, rows[1]!.id];
}

test('a Merge is refused while a run is in progress and changes nothing', async ({ browser }) => {
  const [left, right] = mergePair();
  const before = querySql<{ id: string; story_id: string }>(
    `SELECT id, story_id FROM items WHERE story_id IN (${sqlString(left)}, ${sqlString(right)}) ORDER BY id`,
  );
  const now = Date.now();
  executeSql(
    `INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version, stats) VALUES (${sqlString(runningRunId)}, ${now}, ${now}, 'running', ${now + 600_000}, 'matched', 'e2e', '{}')`,
  );
  const page = await signedIn(browser);
  try {
    await page.goto(`/admin/merge?story=${left}&with=${right}`);
    await expect(page.getByRole('status')).toContainText('A pipeline run is in progress');
    expect(queryOne<{ merged_into: string | null }>(`SELECT merged_into FROM stories WHERE id = ${sqlString(left)}`).merged_into).toBeNull();
    expect(queryOne<{ merged_into: string | null }>(`SELECT merged_into FROM stories WHERE id = ${sqlString(right)}`).merged_into).toBeNull();
    expect(querySql<{ id: string; story_id: string }>(
      `SELECT id, story_id FROM items WHERE story_id IN (${sqlString(left)}, ${sqlString(right)}) ORDER BY id`,
    )).toEqual(before);
  } finally {
    executeSql(`DELETE FROM runs WHERE id = ${sqlString(runningRunId)}`);
    await page.context().close();
  }
});

test('Merge through the pages joins the Stories, and the same form posted twice acts once', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'Desktop Chrome', 'Merge runs in one project: it cannot be undone');
  const [left, right] = SAMPLE.mergeCandidates;
  const survivor = right;
  const closing = left;
  const itemLabels = querySql<{ title: string; kind: string; author: string | null }>(
    `SELECT items.title, sources.kind, items.author FROM items JOIN sources ON sources.id = items.source_id WHERE items.story_id IN (${sqlString(left)}, ${sqlString(right)}) AND items.removed_at IS NULL ORDER BY items.first_seen_at, items.id`,
  );
  const page = await signedIn(browser);
  try {
    await page.goto(`/admin/merge?story=${closing}`);
    await page.getByLabel('Other Story id or Story page address').fill(survivor);
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.getByRole('heading', { name: 'Merge Stories' })).toBeVisible();
    await expect(page.locator(`[data-story-id="${closing}"]`)).toBeVisible();
    await expect(page.locator(`[data-story-id="${survivor}"]`)).toBeVisible();
    await page.getByRole('radio', { name: new RegExp(storyHeadline(survivor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).check();

    const form = page.locator('form.admin-merge-form');
    const fields = {
      id: await form.locator('input[name="id"]').inputValue(),
      action: 'merge',
      a: await form.locator('input[name="a"]').inputValue(),
      b: await form.locator('input[name="b"]').inputValue(),
      survivor,
    };
    await page.getByRole('button', { name: 'Merge. This cannot be undone.' }).click();
    await expect(page.getByRole('status')).toHaveText('Stories Merged.');

    const moved = await page.request.get(`/stories/${closing}`, { maxRedirects: 0 });
    expect(moved.status()).toBe(301);
    expect(new URL(moved.headers().location ?? '', origin).pathname).toBe(`/stories/${survivor}`);

    await page.goto(`/stories/${survivor}`);
    for (const item of itemLabels) {
      const label = item.kind === 'x' ? `Post by @${item.author} on X` : item.title;
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }

    const replay = await page.request.post('/admin/actions', {
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      form: fields,
      maxRedirects: 0,
    });
    expect(replay.status()).toBe(303);
    expect(replay.headers().location).toBe('/admin?done=merged');
    expect(querySql<{ n: number }>(
      `SELECT COUNT(*) AS n FROM admin_actions WHERE action = 'merge' AND story_id = ${sqlString(closing)}`,
    )[0]!.n).toBe(1);
    expect(queryOne<{ merged_into: string }>(`SELECT merged_into FROM stories WHERE id = ${sqlString(closing)}`).merged_into).toBe(survivor);
  } finally {
    await page.context().close();
  }
});
