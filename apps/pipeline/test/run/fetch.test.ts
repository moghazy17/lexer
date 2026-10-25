import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchStage, SOURCE_DEADLINE_MS } from '../../src/run/stages/fetch.js';
import { Http } from '../../src/sources/http.js';
import { seededConfig } from '../domain/helpers/config.js';

const now = Date.parse('2026-10-25T12:00:00Z');
async function context(http: Http) {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('fetch', ?, ?, 'running', ?, 'test')").bind(now, now, now + 1000).run();
  return { runId: 'fetch', now, env: { ...env, HF_TOKEN: 'opaque-secret-value' }, db: env.DB, cfg: seededConfig, stats: {}, http } as const satisfies Parameters<typeof fetchStage>[0];
}
beforeEach(async () => {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  for (const table of ['story_keys', 'bumps', 'stories', 'item_embeddings', 'observations', 'star_snapshots', 'run_sources', 'items', 'runs', 'sources', 'watchlist', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});
afterEach(() => vi.useRealTimers());

it('skips disabled Sources and X cap reads, and redacts an isolated failure', async () => {
  await env.DB.batch(['hf_models', 'x', 'hn'].map(id => env.DB.prepare('INSERT INTO sources (id, kind, name, enabled) VALUES (?, ?, ?, ?)').bind(id, id, id, id === 'hn' ? 0 : 1)));
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('rss:opaque-secret-value', 'rss', 'Broken RSS')").run();
  const http = new Http(async () => { throw new Error('opaque-secret-value'); }, { sleep: async () => undefined });
  const ctx = await context(http);
  await fetchStage(ctx, { allowRead: () => false });
  expect(await env.DB.prepare('SELECT source_id, status FROM run_sources ORDER BY source_id').all()).toMatchObject({ results: [{ source_id: 'hf_models', status: 'failed' }, { source_id: 'rss:opaque-secret-value', status: 'failed' }, { source_id: 'x', status: 'skipped_cap' }] });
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


