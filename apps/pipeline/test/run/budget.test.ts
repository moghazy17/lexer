import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { fetchStage } from '../../src/run/stages/fetch.js';
import { summarizeStage } from '../../src/run/stages/summarize.js';
import { alertStage } from '../../src/run/stages/alert.js';
import { embedStage } from '../../src/run/stages/embed.js';
import { runPipeline } from '../../src/run/runPipeline.js';
import { Http } from '../../src/sources/http.js';
import tweets from '../fixtures/x/tweets.json';
import user from '../fixtures/x/user.json';
import { GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, HaikuSummarizer, ModelError } from '../../src/ports/summarizer.js';
import { SUMMARY_REQUEST_VERSION } from '../../src/domain/summaryPrompt.js';
import { context, now, reset, story, item, embedder } from '../fixtures/vectors/setup.js';
import settings from '../../seed/settings.json';

const raw = { headline: 'Local tools gain offline support', summary: 'The developer tool now runs on local machines. Its latest release supports offline development.', topic: 'Tools', key_names: [] };
const haiku = { mode: 'haiku' as const, async summarize() { return { raw, costUsd: 0.001 }; } };
const fallback = { mode: 'fallback' as const, async summarize() { return { raw, costUsd: 0, neurons: 100 }; } };
async function seedSettings() {
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)').bind(key, JSON.stringify(value))));
}

beforeEach(async () => { await reset(); await env.DB.prepare('DELETE FROM alerts').run(); await env.DB.prepare('DELETE FROM watchlist').run(); });

async function monthlySpend(service: 'haiku' | 'x'): Promise<number> {
  return await env.DB.prepare("SELECT spent FROM spend WHERE period = '2026-10' AND service = ?").bind(service).first<number>('spent') ?? 0;
}

it.each([
  { direction: 'down', costUsd: 0.0001 },
  { direction: 'up', costUsd: 0.002 },
])('corrects the Haiku estimate $direction to the actual charge', async ({ direction, costUsd }) => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  let reserved = 0;
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() {
    reserved = await monthlySpend('haiku');
    return { raw, costUsd };
  } } });
  expect(reserved).toBeGreaterThan(0);
  expect(Math.sign(costUsd - reserved)).toBe(direction === 'down' ? -1 : 1);
  expect(await monthlySpend('haiku')).toBeCloseTo(costUsd, 10);
});

it('keeps the Haiku estimate when execution stops before correction and honors it on resume', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const original = context();
  const ctx = { ...original, cfg: { ...original.cfg, budget: { ...original.cfg.budget, haikuUsd: 0.002 } } };
  const summaryNeeds = [{ storyId: 'a', need: 'first' as const }];
  ctx.stats.summaryNeeds = summaryNeeds;
  let reserved = 0;
  const interrupted = { mode: 'haiku' as const, async summarize() {
    reserved = await monthlySpend('haiku');
    throw new TypeError('execution interrupted after sending');
  } };
  await expect(summarizeStage(ctx, { haiku: interrupted, fallback })).rejects.toThrow('execution interrupted');
  expect(reserved).toBeGreaterThan(ctx.cfg.budget.haikuUsd / 2);
  expect(await monthlySpend('haiku')).toBe(reserved);
  const resumed = { ...ctx, now: now + 60_000, stats: { summaryNeeds } };
  await summarizeStage(resumed, { haiku: interrupted, fallback });
  expect(await monthlySpend('haiku')).toBe(reserved);
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'fallback' });
});

it.each([{ status: 401, free: true }, { status: 500, free: false }, { status: 200, free: false }])(
  'uses the known billing outcome of a Haiku failure (HTTP $status)', async ({ status, free }) => {
    await story('a');
    await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
    const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
    let reserved = 0;
    const adapter = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'fixture', fetch: async () => {
      reserved = await monthlySpend('haiku');
      return new Response('unreadable response', { status });
    } });
    await summarizeStage(ctx, { haiku: adapter, fallback });
    expect(reserved).toBeGreaterThan(0);
    expect(await monthlySpend('haiku')).toBe(free ? 0 : reserved);
    expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'fallback' });
  },
);

it('releases a refused X lookup and its unused post reserve', async () => {
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
  const ctx = { ...context(), http: new Http(async () => Response.json({ reason: 'client-not-enrolled' }, { status: 403 })) };
  await fetchStage(ctx);
  expect(await monthlySpend('x')).toBe(0);
  expect(ctx.stats.paidSpend).toBeUndefined();
  expect(await env.DB.prepare("SELECT status FROM run_sources WHERE source_id = 'x'").first()).toEqual({ status: 'failed' });
});

it('keeps the unknown X charge and carries confirmed spend into a resumed fetch', async () => {
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
  const seen: number[] = [];
  const ctx = { ...context(), http: new Http(async input => {
    seen.push(await monthlySpend('x'));
    if (String(input).includes('/username/')) return Response.json(user);
    throw new Error('connection lost');
  }, { sleep: async () => {} }) };
  await fetchStage(ctx);
  expect(seen).toEqual([0.035, 0.035]);
  expect(await monthlySpend('x')).toBe(0.035);
  expect(ctx.stats.paidSpend).toEqual({ x: 0.01 });
  const saved = await env.DB.prepare('SELECT stats FROM runs WHERE id = ?').bind(ctx.runId).first<string>('stats');
  const resumed = { ...ctx, stats: JSON.parse(saved!), http: new Http(async input =>
    String(input).includes('/username/') ? Response.json(user) : Response.json(tweets)) };
  await fetchStage(resumed);
  const retryCost = 0.01 + tweets.data.length * 0.005;
  expect(await monthlySpend('x')).toBeCloseTo(0.035 + retryCost, 10);
  expect(resumed.stats.paidSpend.x).toBeCloseTo(0.01 + retryCost, 10);
});

it('sends paid requests with options the Workers runtime accepts', async () => {
  const sent: Request[] = [];
  const http = new Http(async (input, init) => { sent.push(new Request(input, init)); return Response.json({}); });
  await http.fetchOnce('https://paid.test/');
  expect(sent).toHaveLength(1);
});

it.each([
  { outage: 'answers 503', reply: async () => new Response('', { status: 503 }), requests: 4, spent: 0 },
  { outage: 'drops connections', reply: async (): Promise<Response> => { throw new Error('connection lost'); }, requests: 2, spent: 0.05 },
])('does not use up the X budget while X $outage', async ({ reply, requests, spent }) => {
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x')").run();
  await env.DB.batch(['a', 'b', 'c', 'd'].map((handle, index) => env.DB.prepare('INSERT INTO watchlist (handle, x_user_id, added_at) VALUES (?, ?, 0)').bind(handle, String(index))));
  let calls = 0;
  await fetchStage({ ...context(), http: new Http(async () => { calls++; return reply(); }) });
  expect(calls).toBe(requests);
  expect(await monthlySpend('x')).toBeCloseTo(spent, 10);
  expect(await env.DB.prepare("SELECT status FROM run_sources WHERE source_id = 'x'").first()).toEqual({ status: 'failed' });
});

it('refuses X partway through a run, records actual cost, preserves the streak and alerts once', async () => {
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x'), consecutive_failures = 2").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, added_at) VALUES ('alice', '1', 0), ('bob', '2', 0)").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'x', 4.97, 5)").run();
  let reads = 0;
  const ctx = { ...context(), http: new Http(async () => {
    reads++;
    return Response.json({ data: Array.from({ length: 5 }, (_, i) => ({ id: String(100 + i), text: 'A developer tool', created_at: new Date(now).toISOString(), public_metrics: { like_count: 1, retweet_count: 0 } })) });
  }) };
  await fetchStage(ctx); await fetchStage(ctx);
  expect(reads).toBe(1);
  expect(await env.DB.prepare("SELECT spent, cap_alerted FROM spend WHERE service = 'x'").first()).toEqual({ spent: 4.995, cap_alerted: 1 });
  expect(await env.DB.prepare('SELECT status FROM run_sources').first()).toEqual({ status: 'skipped_cap' });
  await alertStage(ctx, { alerter: { async send() {} } });
  expect(await env.DB.prepare("SELECT consecutive_failures FROM sources WHERE id = 'x'").first()).toEqual({ consecutive_failures: 2 });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'cap_reached'").first()).toEqual({ n: 1 });
});

it('uses links-only when fallback validation fails and still tries fallback for the next Story', async () => {
  await story('a'); await story('b');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare(`UPDATE stories SET summary_failures = 2, summary_failure_version = ?,
    summary_failure_sources = '["Lab"]' WHERE id = 'a'`).bind(SUMMARY_REQUEST_VERSION).run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  const ctx = context(); ctx.stats.summaryNeeds = ['a', 'b'].map(storyId => ({ storyId, need: 'first' }));
  let attempts = 0;
  await summarizeStage(ctx, { fallback: { mode: 'fallback', async summarize() { return { raw: attempts++ === 0 ? {} : raw, neurons: 100, costUsd: 0 }; } } });
  expect(await env.DB.prepare("SELECT headline, summary, summary_mode, summarized_at, summary_failures FROM stories WHERE id = 'a'").first())
    .toEqual({ headline: 'Release', summary: null, summary_mode: 'links_only', summarized_at: now, summary_failures: 2 });
  expect(await env.DB.prepare("SELECT summary_mode FROM stories WHERE id = 'b'").first()).toEqual({ summary_mode: 'fallback' });
  expect(ctx.stats).toMatchObject({ summaries: { rejected: { fallback: 1 }, written: { fallback: 1, links_only: 1 } }, spend: { haiku: 3, workers_ai: 200 } });
});

it('re-reads actual Haiku spend before the next Story and falls back in the same run', async () => {
  await story('a'); await story('b');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 2.9984, 3)").run();
  const ctx = context(); ctx.stats.summaryNeeds = ['a', 'b'].map(storyId => ({ storyId, need: 'first' }));
  await summarizeStage(ctx, { haiku, fallback });
  expect((await env.DB.prepare('SELECT id, summary_mode FROM stories ORDER BY id').all()).results)
    .toEqual([{ id: 'a', summary_mode: 'haiku' }, { id: 'b', summary_mode: 'fallback' }]);
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1, fallback: 1 } }, spend: { haiku: 2.9994, workers_ai: 100 } });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'cap_reached' AND subject = 'haiku'").first()).toEqual({ n: 1 });
});

it.each(['error', 'daily cap'] as const)('drops to links-only when fallback is unavailable through %s', async reason => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  if (reason === 'daily cap') await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10-25', 'workers_ai', 8000, 10000)").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { fallback: { mode: 'fallback', async summarize() {
    if (reason === 'error') throw new ModelError('Model unavailable');
    return { raw, costUsd: 0, neurons: 100 };
  } } });
  expect(await env.DB.prepare('SELECT summary, summary_mode FROM stories').first()).toEqual({ summary: null, summary_mode: 'links_only' });
  expect(ctx.stats.spend).toMatchObject({ workers_ai: reason === 'daily cap' ? 8000 : GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL });
});

it('reserves fallback Neurons below 80 percent and defers embeddings at 95 percent until the next UTC day', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await item('waiting', { source: 'rss:lab' });
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3), ('2026-10-25', 'workers_ai', 7890, 10000)").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { fallback });
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'links_only' });
  await embedStage(ctx, { embedder });
  expect(await env.DB.prepare("SELECT embed_attempts FROM items WHERE id = 'waiting'").first()).toEqual({ embed_attempts: 0 });
  await item('deferred', { source: 'rss:lab' });
  await env.DB.prepare("UPDATE spend SET spent = 9500 WHERE service = 'workers_ai'").run();
  await embedStage(ctx, { embedder });
  expect(await env.DB.prepare("SELECT embed_attempts FROM items WHERE id = 'deferred'").first()).toEqual({ embed_attempts: 1 });
  expect(await env.DB.prepare("SELECT item_id FROM item_embeddings WHERE item_id = 'deferred'").first()).toBeNull();
  await embedStage({ ...ctx, now: now + 86400000 }, { embedder });
  expect(await env.DB.prepare("SELECT item_id FROM item_embeddings WHERE item_id = 'deferred'").first()).toEqual({ item_id: 'deferred' });
  expect(ctx.stats.spend).toMatchObject({ workers_ai: 1 });
});

it('leaves upgrades unchanged until Haiku is available and leaves closed Stories in their existing mode', async () => {
  for (const id of ['a', 'b', 'closed']) await story(id, { closed: id === 'closed' ? now : undefined });
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET summary_mode = 'fallback', summary = 'Previous summary', hot_score = CASE id WHEN 'closed' THEN 100 WHEN 'b' THEN 10 ELSE 1 END").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  const ctx = context(); ctx.stats.summaryNeeds = ['a', 'b', 'closed'].map(storyId => ({ storyId, need: 'upgrade' }));
  await summarizeStage(ctx, { haiku, fallback });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM stories WHERE summary = 'Previous summary'").first()).toEqual({ n: 3 });
  await env.DB.prepare('DELETE FROM spend').run();
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, summary: { maxPerRun: 1 } } }, { haiku, fallback });
  expect((await env.DB.prepare('SELECT id, summary_mode FROM stories ORDER BY id').all()).results)
    .toEqual([{ id: 'a', summary_mode: 'fallback' }, { id: 'b', summary_mode: 'haiku' }, { id: 'closed', summary_mode: 'fallback' }]);
});

it('does not let an unavailable upgrade consume the limit ahead of a first summary', async () => {
  await story('upgrade'); await story('first');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET summary_mode = 'fallback', hot_score = 10 WHERE id = 'upgrade'").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'upgrade', need: 'upgrade' }, { storyId: 'first', need: 'first' }];
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, summary: { maxPerRun: 1 } } }, { haiku, fallback });
  expect(await env.DB.prepare("SELECT summary_mode FROM stories WHERE id = 'first'").first()).toEqual({ summary_mode: 'fallback' });
  expect(ctx.stats).toMatchObject({ summaries: { written: { fallback: 1 }, deferred: { haiku: 1 } } });
});

it('resets the month: X resumes, alerts close silently and the production summary stage upgrades active Stories', async () => {
  await seedSettings(); await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare('UPDATE stories SET published_at = ?').bind(now).run();
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, added_at) VALUES ('alice', '1', 0)").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3), ('2026-10', 'x', 5, 5)").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await fetchStage(ctx); await summarizeStage(ctx, { haiku, fallback });
  await alertStage(ctx, { alerter: { async send() {} } });
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'fallback' });
  const november = Date.parse('2026-11-01T00:00:00Z'); let reads = 0;
  await runPipeline({ scheduledTime: november }, env, { clock: () => november, embedder, summarizers: { haiku, fallback },
    fetchImpl: async () => { reads++; return Response.json({ data: [] }); }, stages: {
      alerted: ctx => alertStage(ctx, { alerter: { async send(alerts) { expect(alerts).toEqual([]); } } }),
    } });
  expect(reads).toBe(1);
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'haiku' });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'cap_reached' AND resolved_at IS NULL").first()).toEqual({ n: 0 });
  expect(await env.DB.prepare("SELECT status FROM runs WHERE id = '2026-11-01T00'").first()).toEqual({ status: 'completed' });
});

it('never exceeds either cap or fails across 240 runs with bursty summary and X load', async () => {
  await seedSettings();
  for (let index = 0; index < 40; index++) await story(`s${index}`);
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE sources SET enabled = (id = 'x')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0), ('bob', 0)").run();
  let slot = 0; let summarized = 0;
  const start = Date.parse('2026-11-01T00:00:00Z');
  for (slot = 0; slot < 240; slot++) {
    const at = start + slot * 3 * 3600000;
    await runPipeline({ scheduledTime: at }, env, { clock: () => at, embedder,
      summarizers: { haiku: { ...haiku, async summarize() { summarized++; return haiku.summarize(); } }, fallback },
      fetchImpl: async url => String(url).includes('/by/username/') ? Response.json({ data: { id: String(url).includes('alice') ? '1' : '2' } })
        : Response.json({ data: slot % 5 === 0 ? [] : Array.from({ length: slot % 3 === 0 ? 1 : 5 }, (_, index) => ({
          id: String(slot * 10 + index + 1000), text: 'New developer tool', created_at: new Date(at).toISOString(), public_metrics: { like_count: 1, retweet_count: 0 },
        })) }),
      stages: {
        matched: async ctx => { ctx.stats.summaryNeeds = Array.from({ length: slot % 3 === 0 ? 4 : 40 }, (_, index) => ({ storyId: `s${index}`, need: 'rewrite' })); },
        scored: async () => {}, maintained: async () => {},
        alerted: ctx => alertStage(ctx, { alerter: { async send() {} } }),
      },
    });
    const rows = await env.DB.prepare("SELECT service, spent FROM spend WHERE period = '2026-11'").all<{ service: string; spent: number }>();
    for (const row of rows.results) expect(row.spent).toBeLessThanOrEqual(row.service === 'haiku' ? 3 : 5);
  }
  expect(summarized).toBeGreaterThan(2000);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM runs WHERE id LIKE '2026-11%' AND status = 'completed'").first()).toEqual({ n: 240 });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM runs WHERE status = 'failed'").first()).toEqual({ n: 0 });
  expect((await env.DB.prepare("SELECT service FROM spend WHERE cap_alerted = 1 ORDER BY service").all()).results).toEqual([{ service: 'haiku' }, { service: 'x' }]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'cap_reached'").first()).toEqual({ n: 2 });
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM spend WHERE service = 'workers_ai' AND spent > 9500").first()).toEqual({ n: 0 });
}, 240_000);
