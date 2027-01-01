import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchStage, SOURCE_DEADLINE_MS } from '../../src/run/stages/fetch.js';
import { Http } from '../../src/sources/http.js';
import { seededConfig } from '../domain/helpers/config.js';
import sources from '../../seed/sources.json';

const now = Date.parse('2026-10-25T12:00:00Z');
async function context(http: Http) {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('fetch', ?, ?, 'running', ?, 'test')").bind(now, now, now + 1000).run();
  return { runId: 'fetch', now, env: { ...env, HF_TOKEN: 'opaque-secret-value' }, db: env.DB, cfg: seededConfig, stats: {} as Parameters<typeof fetchStage>[0]['stats'], http } as const satisfies Parameters<typeof fetchStage>[0];
}
beforeEach(async () => {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  for (const table of ['story_keys', 'bumps', 'stories', 'item_embeddings', 'observations', 'star_snapshots', 'run_sources', 'items', 'runs', 'sources', 'watchlist', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});
afterEach(() => vi.useRealTimers());

it('tracks repos linked by active Stories and new arrivals, excluding closed and removed Items', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN'), ('github', 'github', 'GitHub')").run();
  await env.DB.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at, repo, removed_at) VALUES
    ('active', 'hn', '1', 'Active', ?, 'lab/active', NULL), ('closed', 'hn', '2', 'Closed', ?, 'lab/closed', NULL),
    ('removed', 'hn', '3', 'Removed', ?, 'lab/removed', 1), ('waiting', 'hn', '4', 'Waiting', ?, 'lab/waiting', NULL)`)
    .bind(now, now, now, now - 1).run();
  await env.DB.prepare(`INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at, state) VALUES
    ('active', 'active', ?, ?, 'active'), ('closed', 'closed', ?, ?, 'closed')`).bind(now, now, now, now).run();
  await env.DB.prepare("UPDATE items SET story_id = CASE id WHEN 'closed' THEN 'closed' WHEN 'waiting' THEN NULL ELSE 'active' END").run();
  const repos: string[] = [];
  const ctx = await context(new Http(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('topstories.json')) return Response.json([5]);
    if (url.hostname === 'hacker-news.firebaseio.com') return Response.json({ id: Number(url.pathname.split('/').pop()!.split('.')[0]), type: 'story', title: 'Release', score: 30, url: url.pathname.endsWith('/5.json') ? 'https://github.com/lab/new' : undefined });
    if (url.pathname === '/search/repositories') return Response.json({ items: [] });
    repos.push(url.pathname.slice('/repos/'.length));
    return Response.json({ full_name: repos.at(-1), html_url: `https://github.com/${repos.at(-1)}`, created_at: '2026-10-24T00:00:00Z', stargazers_count: 5 });
  }, { sleep: async () => undefined }));
  await fetchStage(ctx);
  expect(repos.sort()).toEqual(['lab/active', 'lab/new']);
  repos.length = 0;
  await env.DB.prepare("UPDATE sources SET enabled = 0 WHERE id = 'hn'").run();
  await fetchStage({ ...ctx, now: now + 1 });
  expect(repos.sort()).toEqual(['lab/active', 'lab/new']);
});

it('rechecks HF Items in active Stories after they leave discovery lists', async () => {
  await env.DB.batch(sources.filter(source => source.kind === 'hf_models' || source.kind === 'hf_papers')
    .map(source => env.DB.prepare('INSERT INTO sources (id, kind, name) VALUES (?, ?, ?)').bind(source.id, source.kind, source.name)));
  await env.DB.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('model', 'hf-models', 'Acme/Model', 'Model', ?), ('paper', 'hf-papers', '2510.00001', 'Paper', ?)").bind(now, now).run();
  await env.DB.prepare("INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at) VALUES ('active', 'model', ?, ?)").bind(now, now).run();
  await env.DB.prepare("UPDATE items SET story_id = 'active'").run();
  const ctx = await context(new Http(async input => {
    const url = new URL(String(input));
    if (url.pathname === '/api/models/Acme/Model') return Response.json({ id: 'Acme/Model', likes: 25, createdAt: '2026-10-25T00:00:00Z' });
    if (url.pathname === '/api/papers/2510.00001') return Response.json({ id: '2510.00001', title: 'Paper', upvotes: 15 });
    return Response.json([]);
  }));
  await fetchStage(ctx);
  expect((await env.DB.prepare('SELECT item_id, activity FROM observations ORDER BY item_id').all()).results)
    .toEqual([{ item_id: 'model', activity: 25 }, { item_id: 'paper', activity: 15 }]);
});

it('skips disabled Sources and X cap reads, and redacts an isolated failure', async () => {
  await env.DB.batch(sources.filter(source => ['hf_models', 'x', 'hn'].includes(source.kind))
    .map(source => env.DB.prepare('INSERT INTO sources (id, kind, name, enabled) VALUES (?, ?, ?, ?)').bind(source.id, source.kind, source.name, source.kind === 'hn' ? 0 : 1)));
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('rss:opaque-secret-value', 'rss', 'Broken RSS')").run();
  const http = new Http(async () => { throw new Error('opaque-secret-value'); }, { sleep: async () => undefined });
  const ctx = await context(http);
  await fetchStage(ctx, { allowRead: () => false });
  expect(await env.DB.prepare('SELECT source_id, status FROM run_sources ORDER BY source_id').all()).toMatchObject({ results: [{ source_id: 'hf-models', status: 'failed' }, { source_id: 'rss:opaque-secret-value', status: 'failed' }, { source_id: 'x', status: 'skipped_cap' }] });
  const error = await env.DB.prepare("SELECT error FROM run_sources WHERE source_id = 'rss:opaque-secret-value'").first<{ error: string }>();
  expect(error!.error.length).toBeLessThanOrEqual(300);
  expect(error!.error).not.toContain('opaque-secret-value');
  expect(error!.error).toContain('[redacted]');
});

it('fetches independent Sources concurrently', async () => {
  await env.DB.batch(['first', 'second'].map(id => env.DB.prepare("INSERT INTO sources (id, kind, name, url) VALUES (?, 'rss', ?, ?)").bind(id, id, `https://${id}.test`)));
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  const ctx = await context(new Http(async () => {
    if (++requests === 2) release();
    await barrier;
    return new Response('<rss><channel/></rss>');
  }));
  await fetchStage(ctx);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM run_sources WHERE status = 'ok'").first()).toEqual({ n: 2 });
});

it('bounds a Source that never finishes by its three minute deadline', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN')").run();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const ctx = await context(new Http(async () => { started(); return new Response(new ReadableStream()); }));
  vi.useFakeTimers();
  const pending = fetchStage(ctx);
  await ready;
  await vi.advanceTimersByTimeAsync(SOURCE_DEADLINE_MS);
  vi.useRealTimers();
  await pending;
  expect(await env.DB.prepare('SELECT status, error FROM run_sources').first()).toMatchObject({ status: 'failed', error: expect.stringContaining('deadline') });
});



it('records X spend and earlier Items when a later response breaks the field contract', async () => {
  await env.DB.prepare("DELETE FROM spend").run();
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, added_at) VALUES ('alice', '42', 0), ('bob', '43', 0)").run();
  const ctx = await context(new Http(async input => Response.json({ data: String(input).includes('/42/')
    ? [{ id: '12', text: 'Valid', created_at: '2026-10-25T00:00:00Z', public_metrics: { like_count: 1, retweet_count: 0 } }]
    : [{ id: '13', text: 'Broken' }] }), { sleep: async () => undefined }));
  await fetchStage(ctx);
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'x'").first()).toEqual({ spent: 0.01 });
  expect(await env.DB.prepare("SELECT title FROM items WHERE source_id = 'x'").first()).toEqual({ title: 'Valid' });
  expect(await env.DB.prepare("SELECT status, error FROM run_sources WHERE source_id = 'x'").first()).toMatchObject({ status: 'failed', error: expect.stringContaining('public_metrics') });
});

it('fails X with the API\'s reason when every request is refused', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0), ('bob', 0)").run();
  const ctx = await context(new Http(async () => Response.json({ reason: 'client-not-enrolled' }, { status: 403 }), { sleep: async () => undefined }));
  await fetchStage(ctx);
  const outcome = await env.DB.prepare("SELECT status, error FROM run_sources WHERE source_id = 'x'").first<{ status: string; error: string }>();
  expect(outcome).toMatchObject({ status: 'failed', error: expect.stringContaining('2 requests failed: alice: HTTP 403') });
  expect(outcome!.error).toContain('client-not-enrolled');
  expect(outcome!.error).not.toContain('malformed');
});

it.each([
  { quietAccount: true, status: 'ok' },
  { quietAccount: false, status: 'failed' },
])('records a free X account error with Source status $status', async ({ quietAccount, status }) => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'x', 1, 5) ON CONFLICT(period, service) DO UPDATE SET spent = excluded.spent").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, added_at) VALUES ('GroqInc', '42', 0)").run();
  if (quietAccount) await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, added_at) VALUES ('quiet', '43', 0)").run();
  const ctx = await context(new Http(async input => Response.json(String(input).includes('/43/')
    ? { meta: { result_count: 0 } }
    : { errors: [{ title: 'Authorization Error opaque-secret-value' }] })));
  await fetchStage(ctx);
  expect.soft(await env.DB.prepare("SELECT status, error FROM run_sources WHERE source_id = 'x'").first())
    .toEqual({ status, error: '1 requests failed: GroqInc: Authorization Error [redacted]' });
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'x'").first<number>('spent')).toBeCloseTo(1, 10);
});

it.each([true, false])('reports malformed HN records without alerting when valid data exists (%s)', async hasValid => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN')").run();
  const ctx = await context(new Http(async input => {
    const url = String(input);
    if (url.endsWith('/topstories.json')) return Response.json([1, 2, 3]);
    if (hasValid && url.endsWith('/1.json')) return Response.json({ id: 1, type: 'story', title: 'Valid', score: 30 });
    return Response.json(null);
  }));
  await fetchStage(ctx);
  const outcome = await env.DB.prepare("SELECT status, error FROM run_sources WHERE source_id = 'hn'").first<{ status: string; error: string }>();
  expect(outcome).toMatchObject({ status: hasValid ? 'ok' : 'failed', error: expect.stringContaining('malformed') });
  expect(ctx.stats.sources).toMatchObject({ hn: { status: outcome!.status, error: outcome!.error, malformed: hasValid ? 2 : 3 } });
});
