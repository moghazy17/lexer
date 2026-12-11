import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { embedStage } from '../../src/run/stages/embed.js';
import { matchStage } from '../../src/run/stages/match.js';
import { runPipeline } from '../../src/run/runPipeline.js';
import settings from '../../seed/settings.json';
import hn from '../fixtures/hn/items.json';
import models from '../fixtures/hf-models/models.json';
import papers from '../fixtures/hf-papers/papers.json';
import search from '../fixtures/github/search.json';
import repo from '../fixtures/github/repo.json';
import user from '../fixtures/x/user.json';
import tweets from '../fixtures/x/tweets.json';
import rss from '../fixtures/rss/rss.xml?raw';
import { context, day, embedder, item, now, reset, story, offlineSummarizers } from '../fixtures/vectors/setup.js';

beforeEach(reset);
it.each(['url', 'repo', 'model'] as const)('links a recurrence by %s to a Story closed over 30 days ago without its embeddings', async kind => {
  await story('old', { at: now - 50 * day, closed: now - 40 * day });
  const key = kind === 'url' ? 'https://example.test/old' : 'lab/old';
  await env.DB.prepare('INSERT INTO story_keys (kind, key, story_id) VALUES (?, ?, ?)').bind(kind, key, 'old').run();
  await env.DB.prepare("DELETE FROM item_embeddings WHERE item_id = 'old'").run();
  await item('arrival', { [kind]: key });
  const ctx = context();
  await embedStage(ctx, { embedder });
  await matchStage(ctx);
  expect(await env.DB.prepare("SELECT previous_story_id FROM stories WHERE id = 's_arrival'").first())
    .toEqual({ previous_story_id: 'old' });
});

it.each([
  ['URL', { url: 'https://example.test/model' }],
  ['repo', { repo: 'lab/model' }],
  ['model', { model: 'lab/model' }],
  ['similarity', {}],
])('groups arrivals by %s in the same run and retains the founding anchor', async (_kind, identity) => {
  await item('a', identity);
  await item('b', { ...identity, source: 'x', title: _kind === 'similarity' ? 'release' : 'different' });
  const ctx = context();
  await embedStage(ctx, { embedder });
  await matchStage(ctx);
  expect((await env.DB.prepare('SELECT id, story_id FROM items ORDER BY id').all()).results)
    .toEqual([{ id: 'a', story_id: 's_a' }, { id: 'b', story_id: 's_a' }]);
  expect(await env.DB.prepare('SELECT anchor_item_id FROM stories').first()).toEqual({ anchor_item_id: 'a' });
  expect(ctx.stats).toMatchObject({ itemsEmbedded: 2, storiesCreated: 1 });
});

it('chooses a single deterministic Story when two Stories have equally similar vectors', async () => {
  await story('b', { at: now - day });
  await story('a', { at: now - day });
  await item('arrival');
  const ctx = context();
  await embedStage(ctx, { embedder }); await matchStage(ctx);
  expect(await env.DB.prepare("SELECT story_id FROM items WHERE id = 'arrival'").first()).toEqual({ story_id: 'a' });
  expect(await env.DB.prepare('SELECT story_id, reason FROM bumps').first()).toEqual({ story_id: 'a', reason: 'new_item' });
});

it.each([['old active', undefined, null], ['closed', now - day, 'old']] as const)(
  'starts a new Story instead of joining an %s Story outside the similarity window', async (_name, closed, previous) => {
    await story('old', { at: now - 4 * day, closed });
    await item('arrival');
    const ctx = context();
    await embedStage(ctx, { embedder }); await matchStage(ctx);
    expect(await env.DB.prepare("SELECT previous_story_id FROM stories WHERE id = 's_arrival'").first())
      .toEqual({ previous_story_id: previous });
  });

it('retries failed embeddings, holds Items until three failures and then creates a non-relevant Story', async () => {
  await item('a', { attempts: 2 }); await item('b');
  const ctx = context();
  await embedStage(ctx, { embedder: { ...embedder, async embed(items) {
    return { embeddings: [], failures: items.map(item => ({ itemId: item.id, error: 'unavailable' })), neurons: 0, neuronsEstimated: false };
  } } });
  await matchStage(ctx);
  expect((await env.DB.prepare('SELECT id, embed_attempts, story_id FROM items ORDER BY id').all()).results).toEqual([
    { id: 'a', embed_attempts: 3, story_id: 's_a' }, { id: 'b', embed_attempts: 1, story_id: null },
  ]);
  expect(await env.DB.prepare('SELECT relevant, published_at FROM stories').first()).toEqual({ relevant: 0, published_at: null });
  expect(ctx.stats.itemsWaiting).toBe(2);
  await embedStage(context(), { embedder });
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM item_embeddings').first())).toEqual({ n: 2 });
});

it('stops before a refused Workers AI batch, keeps the Items waiting and counts the missed run (FR-011a)', async () => {
  await item('a');
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10-25', 'workers_ai', 9500, 10000)").run();
  const ctx = context(); await embedStage(ctx, { embedder });
  expect(await env.DB.prepare('SELECT embed_attempts FROM items').first()).toEqual({ embed_attempts: 1 });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM item_embeddings').first()).toEqual({ n: 0 });
  expect(ctx.stats).toMatchObject({ itemsEmbedded: 0, itemsWaiting: 1 });
});

it('records actual Neurons before deciding whether the next embedding batch fits the daily guard', async () => {
  await env.DB.batch(Array.from({ length: 51 }, (_, index) => env.DB.prepare(`INSERT INTO items
    (id, source_id, source_key, title, first_seen_at) VALUES (?, 'hn', ?, 'release', ?)`)
    .bind(`item${index.toString().padStart(2, '0')}`, String(index), now)));
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10-25', 'workers_ai', 9450, 10000)").run();
  const ctx = context(); await embedStage(ctx, { embedder });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM item_embeddings').first()).toEqual({ n: 50 });
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'workers_ai'").first()).toEqual({ spent: 9500 });
  expect(await env.DB.prepare("SELECT embed_attempts FROM items WHERE id = 'item50'").first()).toEqual({ embed_attempts: 1 });
  expect(ctx.stats).toMatchObject({ itemsEmbedded: 50, itemsWaiting: 1 });
});

it('processes a 300 Item multi-Source fixture through the production defaults in fewer than 200 D1 queries', async () => {
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .bind(key, JSON.stringify(value), now)));
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hf-papers', 'hf_papers', 'papers')").run();
  await env.DB.prepare("UPDATE sources SET url = 'https://rss.test/feed' WHERE kind = 'rss'").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
  let queries = 0;
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => { queries++; return target.prepare(sql); };
    const member: unknown = Reflect.get(target, key);
    return typeof member === 'function' ? member.bind(target) : member;
  } });
  await runPipeline({ scheduledTime: now }, { ...env, DB: db }, { clock: () => now, embedder, summarizers: offlineSummarizers, fetchImpl: async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('topstories.json')) return Response.json([1]);
    if (url.hostname === 'hacker-news.firebaseio.com') return Response.json(hn['1']);
    if (url.pathname === '/api/models') return Response.json(models);
    if (url.pathname === '/api/daily_papers') return Response.json(papers);
    if (url.hostname === 'rss.test') return new Response(rss);
    if (url.pathname.includes('/username/')) return Response.json(user);
    if (url.hostname === 'api.x.com') return Response.json(tweets);
    if (url.pathname === '/search/repositories') return Response.json({ items: Array.from({ length: 100 }, (_, index) => ({
      ...search.items[0], full_name: `org/repo${url.searchParams.get('page')}_${index}`,
      html_url: `https://github.com/org/repo${url.searchParams.get('page')}_${index}`,
    })) });
    if (url.pathname.startsWith('/repos/')) return Response.json({ ...repo, full_name: url.pathname.slice(7) });
    throw new Error(`Unrecorded URL: ${url}`);
  } });
  expect(queries).toBeLessThan(200);
  const embeddings = await env.DB.prepare('SELECT COUNT(*) AS n FROM item_embeddings').first<{ n: number }>();
  expect(embeddings!.n).toBeGreaterThan(300);
  const outcomes = await env.DB.prepare('SELECT source_id, status FROM run_sources ORDER BY source_id').all();
  expect(outcomes.results).toEqual(['github', 'hf-models', 'hf-papers', 'hn', 'rss:lab', 'x'].map(source_id => ({ source_id, status: 'ok' })));
});

it('skips arrivals still unassigned past the 72h match window instead of grouping them', async () => {
  await item('stale', { at: now - 4 * day });
  await item('fresh');
  const ctx = context();
  await embedStage(ctx, { embedder });
  await matchStage(ctx);
  expect((await env.DB.prepare('SELECT id, story_id, skipped_at FROM items ORDER BY id').all()).results)
    .toEqual([{ id: 'fresh', story_id: 's_fresh', skipped_at: null }, { id: 'stale', story_id: null, skipped_at: now }]);
  expect(ctx.stats).toMatchObject({ itemsSkipped: 1, storiesCreated: 1 });
});

it('does not embed a skipped Item', async () => {
  await item('stale', { at: now - 4 * day });
  await env.DB.prepare("UPDATE items SET skipped_at = ? WHERE id = 'stale'").bind(now).run();
  await embedStage(context(), { embedder });
  expect(await env.DB.prepare('SELECT count(*) AS n FROM item_embeddings').first()).toEqual({ n: 0 });
});
