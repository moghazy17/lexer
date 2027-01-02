import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import settings from '../../seed/settings.json';
import { runPipeline } from '../../src/run/runPipeline.js';
import { matchStage } from '../../src/run/stages/match.js';
import { maintainStage } from '../../src/run/stages/maintain.js';
import { periodFor } from '../../src/domain/budget.js';
import { GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL } from '../../src/ports/summarizer.js';
import { context, day, embedder, item, now, reset, story, offlineSummarizers } from '../fixtures/vectors/setup.js';

beforeEach(reset);
it('closes inactive Stories, preserves a failed Source Story and records activity Bumps without refreshing old evidence', async () => {
  await story('quiet', { at: now - 8 * day, pinned: true });
  await story('failed', { at: now - 8 * day });
  await env.DB.prepare("UPDATE items SET source_id = 'github' WHERE id = 'failed'").run();
  await env.DB.prepare("INSERT INTO run_sources (run_id, source_id, status) VALUES ('run', 'github', 'failed')").run();
  await story('rising', { at: now - day });
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('observation', 0, 0, 'completed', 0, 'test')").run();
  await env.DB.prepare("INSERT INTO observations (item_id, run_id, observed_at, activity) VALUES ('rising', 'observation', ?, 10001)").bind(now).run();
  const ctx = context(); await matchStage(ctx); await maintainStage(ctx);
  expect((await env.DB.prepare('SELECT id, state, last_activity_at, closed_at FROM stories ORDER BY id').all()).results).toEqual([
    { id: 'failed', state: 'active', last_activity_at: now - 8 * day, closed_at: null },
    { id: 'quiet', state: 'closed', last_activity_at: now - 8 * day, closed_at: now },
    { id: 'rising', state: 'active', last_activity_at: now, closed_at: null },
  ]);
  expect((await env.DB.prepare('SELECT story_id, reason FROM bumps').all()).results).toEqual([{ story_id: 'rising', reason: 'activity' }]);
  expect(ctx.stats).toMatchObject({ storiesClosed: 1, storiesBumped: 1 });
  const hot = await env.DB.prepare("SELECT hot_score FROM stories WHERE id = 'rising'").first<{ hot_score: number }>();
  expect(hot!.hot_score).toBeLessThan(1);
});

it('clears only expired X text and deletes expired closed Story embeddings while retaining Items and keys', async () => {
  await story('expired', { at: now - 40 * day, closed: now - 31 * day, url: 'https://example.test/old' });
  await story('retained', { at: now - 35 * day, closed: now - 29 * day });
  await env.DB.prepare("UPDATE items SET source_id = 'x', excerpt = 'text' WHERE id IN ('expired', 'retained')").run();
  const ctx = context(); await maintainStage(ctx); await maintainStage(ctx);
  expect((await env.DB.prepare('SELECT id, title, excerpt, text_cleared_at FROM items ORDER BY id').all()).results).toEqual([
    { id: 'expired', title: '', excerpt: null, text_cleared_at: now },
    { id: 'retained', title: 'release', excerpt: 'text', text_cleared_at: null },
  ]);
  expect((await env.DB.prepare('SELECT item_id FROM item_embeddings').all()).results).toEqual([{ item_id: 'retained' }]);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM story_keys').first()).toEqual({ n: 1 });
});

async function pipelineFixture(): Promise<void> {
  await story('existing', { at: now - day }); await item('arrival');
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .bind(key, JSON.stringify(key === 'publish.live' ? 1 : value), now)));
}
async function state() {
  const tables = ['items', 'item_embeddings', 'stories', 'story_keys', 'bumps', 'baselines'];
  const rows = await Promise.all(tables.map(async table => (await env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results));
  // summarized_at is the wall-clock time of the summary attempt; a resumed summarize really runs later.
  const spend = await env.DB.prepare('SELECT * FROM spend ORDER BY period, service')
    .all<{ period: string; service: string; spent: number }>();
  return { rows: rows.map(table => table.map(({ summarized_at: _attemptedAt, ...row }) => row)), spend: spend.results };
}
it('resumes a throwing stage after matched with exactly the uninterrupted grouping, Bumps, scores and publication', async () => {
  const options = { clock: () => now, embedder, summarizers: offlineSummarizers,
    relevance: { judge: { async judge() { return { reply: { kind: 'find' as const, score: 100, unsafe: false }, costUsd: 0 }; } } },
    stages: { fetched: async () => {}, alerted: async () => {} } };
  await pipelineFixture(); await runPipeline({ scheduledTime: now }, env, options);
  const uninterrupted = await state();
  await reset(); await pipelineFixture();
  await expect(runPipeline({ scheduledTime: now }, env, { ...options, stages: { ...options.stages, scored: async () => { throw new Error('crash after matched'); } } }))
    .rejects.toThrow('crash after matched');
  await runPipeline({ scheduledTime: now }, env, { ...options, clock: () => now + day });
  const resumed = await state();
  const workersAi = uninterrupted.spend.find(row => row.service === 'workers_ai' && row.period === periodFor('workers_ai', now))!;
  const estimate = GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL;
  expect(resumed).toEqual({ ...uninterrupted, spend: [
    ...uninterrupted.spend.map(row => row === workersAi ? { ...row, spent: row.spent - estimate } : row),
    { ...workersAi, period: periodFor('workers_ai', now + day), spent: estimate },
  ] });
  expect((await env.DB.prepare('SELECT story_id, reason FROM bumps').all()).results).toEqual([{ story_id: 'existing', reason: 'new_item' }]);
  const stats = await env.DB.prepare("SELECT stats FROM runs WHERE id != 'run'").first<{ stats: string }>();
  expect(JSON.parse(stats!.stats)).toMatchObject({ storiesBumped: 1, storiesPublished: 1, summaryNeeds: [{ storyId: 'existing', need: 'first' }] });
});
