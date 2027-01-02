import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { embedStage } from '../../src/run/stages/embed.js';
import { matchStage } from '../../src/run/stages/match.js';
import { scoreStage } from '../../src/run/stages/score.js';
import { context, day, embedder, item, now, reset, story, vector } from '../fixtures/vectors/setup.js';

beforeEach(reset);

async function enablePublishing() {
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('publish.live', '1', ?)").bind(now).run();
}

it('publishes once, preserves publication after score decay and persists the Relevance check score', async () => {
  await item('a');
  await enablePublishing();
  const base = context();
  const ctx = { ...base, cfg: { ...base.cfg, publish: { ...base.cfg.publish, live: true } } };
  await embedStage(ctx, { embedder }); await matchStage(ctx);
  await scoreStage(ctx, { judge: { async judge() { return { reply: { kind: 'find', score: 100, unsafe: false }, costUsd: 0 }; } } });
  expect(await env.DB.prepare('SELECT published_at, relevant, relevance_score, headline FROM stories').first())
    .toEqual({ published_at: now, relevant: 1, relevance_score: 1, headline: 'Release' });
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

it.each([false, true])('requires both live mode and a Headline even for a Pin (live: %s)', async live => {
  await story('pin', { pinned: true });
  if (live) await enablePublishing();
  await env.DB.prepare("UPDATE items SET source_id = 'x' WHERE id = 'pin'").run();
  const base = context();
  const ctx = { ...base, cfg: { ...base.cfg, publish: { ...base.cfg.publish, live } } };
  await matchStage(ctx);
  expect(await env.DB.prepare('SELECT published_at FROM stories').first('published_at')).toBeNull();
  await scoreStage(ctx);
  expect(await env.DB.prepare('SELECT published_at, selected_at, headline FROM stories').first())
    .toEqual({ published_at: null, selected_at: live ? null : now, headline: null });
  expect(ctx.stats.summaryNeeds).toEqual(live ? [{ storyId: 'pin', need: 'held', reason: 'pin' }] : []);
  expect(ctx.stats.heldForHeadline).toBe(live ? 1 : 0);
});

it('gives the place of a Story without a Headline to the next eligible Find', async () => {
  await enablePublishing();
  await story('no-headline');
  await story('with-headline');
  await env.DB.prepare("UPDATE items SET source_id = 'x' WHERE id = 'no-headline'").run();
  const base = context();
  const ctx = { ...base, cfg: { ...base.cfg, publish: { ...base.cfg.publish, live: true, findsPerDay: 1 } } };
  await matchStage(ctx);
  await scoreStage(ctx, { judge: { async judge({ user }) {
    return { reply: { kind: 'find', score: user.includes('"sourceName":"x"') ? 90 : 80, unsafe: false }, costUsd: 0 };
  } } });
  expect(ctx.stats.heldForHeadline).toBe(1);
  expect(await env.DB.prepare("SELECT id, selected_as, published_at FROM stories ORDER BY id").all().then(rows => rows.results))
    .toEqual([{ id: 'no-headline', selected_as: null, published_at: null }, { id: 'with-headline', selected_as: 'find', published_at: now }]);
});

it('renews the time and reason when a previously selected Story is Pinned at launch', async () => {
  await story('launch-pin', { pinned: true });
  const privateRun = context();
  await matchStage(privateRun);
  await scoreStage(privateRun);
  expect(await env.DB.prepare('SELECT selected_as, selected_at, published_at FROM stories').first())
    .toEqual({ selected_as: 'pin', selected_at: now, published_at: null });

  await enablePublishing();
  const at = now + day;
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('launch', ?, ?, 'running', 0, 'test')").bind(at, at).run();
  const base = context(at, 'launch');
  const liveRun = { ...base, cfg: { ...base.cfg, publish: { ...base.cfg.publish, live: true } } };
  await matchStage(liveRun);
  await scoreStage(liveRun);
  expect(await env.DB.prepare('SELECT selected_as, selected_at, published_at FROM stories').first())
    .toEqual({ selected_as: 'pin', selected_at: at, published_at: at });
});
