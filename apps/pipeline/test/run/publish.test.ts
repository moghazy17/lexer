import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { embedStage } from '../../src/run/stages/embed.js';
import { matchStage } from '../../src/run/stages/match.js';
import { scoreStage } from '../../src/run/stages/score.js';
import { context, day, embedder, item, now, reset, story, vector } from '../fixtures/vectors/setup.js';

beforeEach(reset);
it('publishes once, preserves publication after score decay and persists the Relevance check score', async () => {
  await item('a');
  const ctx = context(); await embedStage(ctx, { embedder }); await matchStage(ctx);
  await scoreStage(ctx, { judge: { async judge() { return { reply: { kind: 'score', score: 100 }, costUsd: 0 }; } } });
  expect(await env.DB.prepare('SELECT published_at, relevant, relevance_score FROM stories').first())
    .toEqual({ published_at: now, relevant: 1, relevance_score: 1 });
  expect(ctx.stats.storiesPublished).toBe(1);
  expect(ctx.stats.summaryNeeds).toEqual([{ storyId: 's_a', need: 'first' }]);
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('next', ?, ?, 'running', 0, 'test')").bind(now + 3 * day, now + 3 * day).run();
  const next = context(now + 3 * day, 'next'); await matchStage(next); await scoreStage(next);
  expect(await env.DB.prepare('SELECT published_at FROM stories').first()).toEqual({ published_at: now });
  expect(next.stats.storiesPublished).toBe(0);
});

it('rechecks cached Items when a reference embedding recovers without a relevance version change', async () => {
  await env.DB.prepare('UPDATE relevance_references SET vector = NULL').run();
  await item('a');
  const ctx = context();
  await embedStage(ctx, { embedder: { ...embedder, async embed(items) {
    const embedded = items.filter(item => item.id !== 'positive');
    return { ...await embedder.embed(embedded), failures: items.filter(item => item.id === 'positive').map(item => ({ itemId: item.id, error: 'temporary failure' })) };
  } } });
  expect(await env.DB.prepare('SELECT rel_pos FROM item_embeddings').first()).toEqual({ rel_pos: 0 });
  await embedStage(context(), { embedder });
  expect(await env.DB.prepare('SELECT rel_pos FROM item_embeddings').first()).toEqual({ rel_pos: 1 });
});

it('keeps a hidden Story unpublished while it absorbs matching Items', async () => {
  await story('hidden', { hidden: true, pinned: true, at: now - day, url: 'https://example.test/model' });
  await item('new', { url: 'https://example.test/model' });
  const ctx = context(); await embedStage(ctx, { embedder }); await matchStage(ctx); await scoreStage(ctx);
  expect(await env.DB.prepare("SELECT story_id FROM items WHERE id = 'new'").first()).toEqual({ story_id: 'hidden' });
  expect(await env.DB.prepare('SELECT published_at FROM stories').first()).toEqual({ published_at: null });
});

it('embeds missing references and refreshes recent cached relevance after a version change without embedding Items again', async () => {
  await item('recent'); await item('old', { at: now - 4 * day });
  const ctx = context(); await embedStage(ctx, { embedder });
  await env.DB.prepare('UPDATE relevance_references SET vector = ?').bind(vector(1).buffer).run();
  await env.DB.prepare('INSERT INTO relevance_references (id, polarity, "group", text) VALUES (?, ?, ?, ?)')
    .bind('negative', 'negative', 'test', 'release').run();
  const changed = { ...ctx, cfg: { ...ctx.cfg, relevance: { ...ctx.cfg.relevance, version: 'changed' } }, stats: {} };
  await embedStage(changed, { embedder });
  expect((await env.DB.prepare('SELECT item_id, rel_pos, rel_neg, rel_version FROM item_embeddings ORDER BY item_id').all()).results).toEqual([
    { item_id: 'old', rel_pos: 1, rel_neg: 0, rel_version: ctx.cfg.relevance.version },
    { item_id: 'recent', rel_pos: 0, rel_neg: 1, rel_version: 'changed' },
  ]);
  expect(changed.stats).toMatchObject({ itemsEmbedded: 0 });
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'workers_ai'").first()).toEqual({ spent: 3 });
});
