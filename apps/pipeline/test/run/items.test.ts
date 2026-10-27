import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { Db } from '../../src/store/db.js';
import { knownKeys, listRecheck, persistFetchResult } from '../../src/store/items.js';

const now = Date.parse('2026-10-25T12:00:00Z');
async function run(id: string) {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES (?, ?, ?, 'running', ?, 'test')").bind(id, now, now, now + 1000).run();
}
beforeEach(async () => {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  for (const table of ['story_keys', 'bumps', 'stories', 'item_embeddings', 'observations', 'star_snapshots', 'run_sources', 'items', 'runs', 'sources', 'watchlist', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN')").run();
  await run('first');
});

it('upserts identities, preserves first sighting and stores only changed numeric activity', async () => {
  const item = { sourceId: 'hn', sourceKey: '1', title: 'Repo', url: 'https://github.com/Owner/Repo?utm_source=hn', publishedAt: now - 72 * 3600000 };
  const result = { items: [item, { ...item, sourceKey: '2', publishedAt: item.publishedAt - 1, repo: 'explicit/repo' }], observations: [{ sourceKey: '1', activity: 10, raw: { score: 10, title: 'private', nested: { count: 1 }, invalid: Infinity } }], malformed: 0, removals: [], starSnapshots: [{ repo: 'owner/repo', stars: 10 }] };
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'first', now, result });
  const first = await env.DB.prepare("SELECT * FROM items WHERE source_key = '1'").first();
  expect(first).toMatchObject({ canonical_url: 'https://github.com/Owner/Repo', repo: 'owner/repo', backfill: 0, first_seen_at: now });
  expect(String(first?.id)).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(await env.DB.prepare("SELECT repo, backfill FROM items WHERE source_key = '2'").first()).toEqual({ repo: 'explicit/repo', backfill: 1 });
  await run('second');
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'second', now: now + 1000, result });
  expect(await env.DB.prepare("SELECT id, first_seen_at, backfill FROM items WHERE source_key = '1'").first()).toEqual({ id: first?.id, first_seen_at: now, backfill: 0 });
  expect(await env.DB.prepare('SELECT raw FROM observations').all()).toMatchObject({ results: [{ raw: '{"score":10}' }] });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM star_snapshots').first()).toEqual({ n: 2 });
  await run('third');
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'third', now: now + 2000, result: { items: [], observations: [{ sourceKey: '1', activity: 11, raw: { score: 11 } }], malformed: 0, removals: ['2'] } });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM observations').first()).toEqual({ n: 2 });
  expect(await env.DB.prepare("SELECT title, excerpt, removed_at FROM items WHERE source_key = '2'").first()).toEqual({ title: '', excerpt: null, removed_at: now + 2000 });
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'third', now: now + 3000, result });
  expect(await env.DB.prepare("SELECT title FROM items WHERE source_key = '2'").first()).toEqual({ title: '' });
  expect(await knownKeys(env.DB, 'hn', now)).toEqual(new Set(['1', '2']));
});

it('rechecks only nonremoved Items in active Stories', async () => {
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'first', now, result: { items: [1, 2, 3].map(n => ({ sourceId: 'hn', sourceKey: String(n), title: 'Repo', repo: `owner/repo${n}` })), observations: [], malformed: 0, removals: ['3'] } });
  await env.DB.prepare("INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at) SELECT 'active', id, ?, ? FROM items WHERE source_key = '1'").bind(now, now).run();
  await env.DB.prepare("INSERT INTO stories (id, state, anchor_item_id, created_at, last_activity_at) SELECT 'closed', 'closed', id, ?, ? FROM items WHERE source_key = '2'").bind(now, now).run();
  await env.DB.prepare("UPDATE items SET story_id = CASE source_key WHEN '2' THEN 'closed' ELSE 'active' END").run();
  expect(await listRecheck(env.DB)).toEqual({ hnIds: ['1'], hfModelIds: [], hfPaperIds: [], repos: ['owner/repo1'] });
});

it('compares activity to the latest reading, including a return to the initial value', async () => {
  for (const [index, activity] of [10, 11, 10, 10].entries()) {
    const runId = index === 0 ? 'first' : `run${index}`;
    if (index > 0) await run(runId);
    await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId, now: now + index, result: {
      items: [{ sourceId: 'hn', sourceKey: '1', title: 'Model', url: 'https://huggingface.co/Org/Model' },
        { sourceId: 'hn', sourceKey: '2', title: 'Model', url: 'https://huggingface.co/Org/Model', hfModel: 'explicit/model' }],
      observations: [{ sourceKey: '1', activity, raw: { score: activity } }], malformed: 0, removals: [],
    } });
  }
  expect(await env.DB.prepare('SELECT activity FROM observations ORDER BY observed_at').all()).toMatchObject({ results: [{ activity: 10 }, { activity: 11 }, { activity: 10 }] });
  expect(await env.DB.prepare('SELECT hf_model FROM items ORDER BY source_key').all()).toMatchObject({ results: [{ hf_model: 'org/model' }, { hf_model: 'explicit/model' }] });
});


function countReturnedRows(db: D1Database) {
  const counts = { rows: 0, reads: 0 };
  const statement = (prepared: D1PreparedStatement): D1PreparedStatement => new Proxy(prepared, {
    get(target, property) {
      if (property === 'bind') return (...values: unknown[]) => {
        expect(values.length).toBeLessThanOrEqual(100);
        return statement(target.bind(...values));
      };
      if (property === 'all') return async () => {
        const result = await target.all();
        counts.rows += result.results.length;
        counts.reads++;
        return result;
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { counts, db: new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => statement(target.prepare(sql));
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) };
}

it('reads only result keys across parameter-limited chunks despite historic Items', async () => {
  await new Db(env.DB).insertMany('items', ['id', 'source_id', 'source_key', 'title', 'first_seen_at'],
    Array.from({ length: 600 }, (_, n) => [`historic-${n}`, 'hn', String(n), 'Historic', now - 30 * 86400000]), 'DO NOTHING');
  await env.DB.prepare("INSERT INTO observations (item_id, run_id, observed_at, activity) VALUES ('historic-100', 'first', ?, 10)").bind(now).run();
  await run('bounded');
  const measured = countReturnedRows(env.DB);
  await persistFetchResult(measured.db, { sourceId: 'hn', sourceKind: 'hn', runId: 'bounded', now: now + 1, result: {
    items: Array.from({ length: 100 }, (_, n) => ({ sourceId: 'hn', sourceKey: String(n), title: 'Current' })),
    observations: [{ sourceKey: '100', activity: 10, raw: {} }], malformed: 0, removals: ['101'],
  } });
  expect(measured.counts.rows).toBe(102);
  expect(measured.counts.reads).toBe(2);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM observations').first()).toEqual({ n: 1 });
  expect(await env.DB.prepare("SELECT removed_at FROM items WHERE source_key = '101'").first()).toEqual({ removed_at: now + 1 });
});

it('recognizes X Items even when a replay is older than seven days', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await new Db(env.DB).insertMany('items', ['id', 'source_id', 'source_key', 'title', 'first_seen_at'], [
    ['old', 'x', 'old', 'Old', now - 7 * 86400000 - 1],
    ['boundary', 'x', 'boundary', 'Boundary', now - 7 * 86400000],
    ['recent', 'x', 'recent', 'Recent', now],
  ], 'DO NOTHING');
  expect(await knownKeys(env.DB, 'x', now)).toEqual(new Set(['old', 'boundary', 'recent']));
});

it.each(['hf-papers', 'papers-renamed'])('retains a paper repo link learned on recheck for Source %s', async sourceId => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES (?, 'hf_papers', 'Papers')").bind(sourceId).run();
  const paper = { sourceId, sourceKey: 'paper', title: 'Paper' };
  const result = { items: [paper], observations: [], malformed: 0, removals: [] };
  await persistFetchResult(env.DB, { sourceId, sourceKind: 'hf_papers', runId: 'first', now, result });
  await env.DB.prepare("INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at) SELECT 'paper', id, ?, ? FROM items WHERE source_key = 'paper'").bind(now, now).run();
  await env.DB.prepare("UPDATE items SET story_id = 'paper' WHERE source_key = 'paper'").run();
  await persistFetchResult(env.DB, { sourceId, sourceKind: 'hf_papers', runId: 'first', now,
    result: { ...result, items: [{ ...paper, repo: 'lab/paper' }] } });
  expect((await listRecheck(env.DB)).repos).toEqual(['lab/paper']);
  expect((await env.DB.prepare("SELECT kind, key, story_id FROM story_keys WHERE kind = 'repo'").all()).results)
    .toEqual([{ kind: 'repo', key: 'lab/paper', story_id: 'paper' }]);
});

it('never stores a second X reading even when a caller replays a known Item with changed engagement', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('watchlist', 'x', 'X')").run();
  const result = { items: [{ sourceId: 'watchlist', sourceKey: '12', title: 'Release', author: 'alice' }],
    observations: [{ sourceKey: '12', activity: 8, raw: { like_count: 8 } }], malformed: 0, removals: [] };
  await persistFetchResult(env.DB, { sourceId: 'watchlist', sourceKind: 'x', runId: 'first', now, result });
  await run('second');
  await persistFetchResult(env.DB, { sourceId: 'watchlist', sourceKind: 'x', runId: 'second', now: now + 3600000,
    result: { ...result, observations: [{ sourceKey: '12', activity: 80, raw: { like_count: 80 } }] } });
  expect((await env.DB.prepare('SELECT activity FROM observations').all()).results).toEqual([{ activity: 8 }]);
  expect(await env.DB.prepare("SELECT author FROM items WHERE source_id = 'watchlist'").first()).toEqual({ author: 'alice' });
});

it('keeps first-seen content when an Item is edited', async () => {
  const item = { sourceId: 'hn', sourceKey: 'edit', title: 'Original', excerpt: 'First', url: 'https://example.com/first', publishedAt: now - 100 };
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'first', now, result: { items: [item], observations: [], malformed: 0, removals: [] } });
  await run('second');
  await persistFetchResult(env.DB, { sourceId: 'hn', sourceKind: 'hn', runId: 'second', now: now + 1, result: { items: [{ ...item, title: 'Edited', excerpt: 'Changed', url: 'https://example.com/changed', publishedAt: now }], observations: [], malformed: 0, removals: [] } });
  expect(await env.DB.prepare("SELECT title, excerpt, url, published_at FROM items WHERE source_key = 'edit'").first()).toEqual({ title: 'Original', excerpt: 'First', url: 'https://example.com/first', published_at: now - 100 });
});
