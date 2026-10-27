import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { runPipeline } from '../../src/run/runPipeline.js';
import type { EmbedItem } from '../../src/ports/embedder.js';
import { offlineSummarizers } from '../fixtures/vectors/setup.js';
import type { FetchImplementation } from '../../src/sources/http.js';
import settings from '../../seed/settings.json';
import sourceRows from '../../seed/sources.json';
import hn from '../fixtures/hn/items.json';
import top from '../fixtures/hn/topstories.json';
import models from '../fixtures/hf-models/models.json';
import papers from '../fixtures/hf-papers/papers.json';
import search from '../fixtures/github/search.json';
import repo from '../fixtures/github/repo.json';
import user from '../fixtures/x/user.json';
import tweets from '../fixtures/x/tweets.json';
import rss from '../fixtures/rss/rss.xml?raw';
import atom from '../fixtures/rss/atom.xml?raw';

const now = Date.parse('2026-10-25T12:00:00Z');
const slotMs = 3 * 3600000;
let changed = false;
let failed = false;
const requested: string[] = [];
const replay: FetchImplementation = async (input, init) => {
  const url = new URL(String(input));
  requested.push(url.toString());
  if (url.hostname === 'hacker-news.firebaseio.com') {
    if (url.pathname.endsWith('topstories.json')) return Response.json(top);
    const key = url.pathname.split('/').at(-1)!.replace('.json', '') as keyof typeof hn;
    const item = key === '1' ? { ...hn[key], url: 'https://github.com/Linked/Repo?utm_source=hn' } : hn[key];
    return Response.json(changed && key === '1' ? { ...item, score: 21 } : item);
  }
  if (url.pathname === '/api/models') return failed ? new Response('', { status: 403 }) : Response.json(models);
  if (url.pathname === '/api/daily_papers') return Response.json([{ paper: { ...papers[0]!.paper, githubRepo: 'Other/Repo' } }]);
  if (url.hostname === 'api.github.com') {
    if (url.pathname.startsWith('/repos/')) return Response.json({ ...repo, full_name: url.pathname.slice(7) });
    return Response.json(search);
  }
  if (url.pathname.includes('/username/')) return Response.json(user);
  if (url.hostname === 'api.x.com') return Response.json(tweets);
  if (url.hostname === 'rss.test') {
    if (new Headers(init?.headers).get('If-None-Match') === 'version1') return new Response(null, { status: 304 });
    return new Response(url.pathname === '/atom' ? atom : rss, { headers: { etag: 'version1', 'last-modified': 'Sun, 25 Oct 2026 00:00:00 GMT' } });
  }
  throw new Error(`unrecorded URL: ${url}`);
};

beforeEach(async () => {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  for (const table of ['story_keys', 'bumps', 'stories', 'item_embeddings', 'observations', 'star_snapshots', 'run_sources', 'items', 'runs', 'sources', 'watchlist', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  changed = false; failed = false; requested.length = 0;
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').bind(key, JSON.stringify(value), now)));
  await env.DB.batch(sourceRows.filter(source => ['hn', 'hf_models', 'hf_papers', 'github', 'x'].includes(source.kind))
    .map(source => env.DB.prepare('INSERT INTO sources (id, kind, name) VALUES (?, ?, ?)').bind(source.id, source.kind, source.name)));
  await env.DB.batch(['rss', 'atom'].map(id => env.DB.prepare("INSERT INTO sources (id, kind, name, url) VALUES (?, 'rss', ?, ?)").bind(id, id, `https://rss.test/${id}`)));
  await env.DB.prepare("INSERT INTO watchlist (handle, added_at) VALUES ('alice', 0)").run();
});

function countingDb(db: D1Database): { db: D1Database; queries: () => number } {
  let count = 0;
  return { queries: () => count, db: new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => { count++; return target.prepare(sql); };
    if (key === 'batch') return (statements: D1PreparedStatement[]) => target.batch(statements);
    if (key === 'exec') return (sql: string) => { count++; return target.exec(sql); };
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } }) };
}

// Ingest is under test here; models are unreachable, as with no binding: embedding fails and Items wait.
const offline = {
  summarizers: offlineSummarizers,
  embedder: {
    version: 'bge-m3@1',
    recipe: 't+e500@1',
    async embed(items: readonly EmbedItem[]) {
      return { embeddings: [], failures: items.map(item => ({ itemId: item.id, error: 'offline in tests' })), neurons: 0, neuronsEstimated: false };
    },
  },
};

it('ingests every Source, tracks discovered repos, deduplicates slots and records only changed activity', async () => {
  const counted = countingDb(env.DB);
  const bindings = { ...env, DB: counted.db };
  await runPipeline({ scheduledTime: now }, bindings, { clock: () => now, fetchImpl: replay, ...offline });
  expect(counted.queries()).toBeLessThan(200);
  const sources = await env.DB.prepare('SELECT DISTINCT source_id FROM items ORDER BY source_id').all<{ source_id: string }>();
  expect(sources.results.map(row => row.source_id)).toEqual(['atom', 'github', 'hf-models', 'hf-papers', 'hn', 'rss', 'x']);
  expect(requested).toContain('https://api.github.com/repos/other/repo');
  expect(requested).toContain('https://api.github.com/repos/linked/repo');
  expect(await env.DB.prepare('SELECT repo, stars FROM star_snapshots ORDER BY repo').all()).toMatchObject({ results: [{ repo: 'acme/repo', stars: 9 }, { repo: 'linked/repo', stars: 7 }, { repo: 'other/repo', stars: 7 }] });
  expect(await env.DB.prepare("SELECT etag FROM sources WHERE id = 'rss'").first()).toEqual({ etag: 'version1' });
  expect(await env.DB.prepare("SELECT since_id, x_user_id FROM watchlist WHERE handle = 'alice'").first()).toEqual({ since_id: '12', x_user_id: user.data.id });
  const initial = await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first();
  const observations = await env.DB.prepare('SELECT COUNT(*) AS n FROM observations').first<{ n: number }>();
  const calls = requested.length;
  await runPipeline({ scheduledTime: now }, bindings, { clock: () => now, fetchImpl: replay, ...offline });
  expect(requested).toHaveLength(calls);
  await runPipeline({ scheduledTime: now + slotMs }, bindings, { clock: () => now + slotMs, fetchImpl: replay, ...offline });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first()).toEqual(initial);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM observations').first()).toEqual(observations);
  changed = true; failed = true;
  await runPipeline({ scheduledTime: now + 2 * slotMs }, bindings, { clock: () => now + 2 * slotMs, fetchImpl: replay, ...offline });
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM observations').first()).toEqual({ n: observations!.n + 1 });
  expect(await env.DB.prepare("SELECT status FROM run_sources WHERE source_id = 'hf-models' ORDER BY run_id DESC LIMIT 1").first()).toEqual({ status: 'failed' });
  // Embedding is offline, so these Items are still waiting rather than in active Stories.
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM star_snapshots').first()).toEqual({ n: 5 });
  const run = await env.DB.prepare('SELECT stats FROM runs ORDER BY id DESC LIMIT 1').first<{ stats: string }>();
  expect(JSON.parse(run!.stats)).toMatchObject({ sources: { 'hf-models': { status: 'failed' }, hn: { status: 'ok', fetched: 1, newItems: 0 } } });
});

it('keeps a 300 Item run below the D1 query ceiling', async () => {
  const counted = countingDb(env.DB);
  const largeReplay: FetchImplementation = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/search/repositories') {
      const page = Number(url.searchParams.get('page'));
      return Response.json({ items: Array.from({ length: 100 }, (_, n) => ({ ...search.items[0], full_name: `org/repo${page * 100 + n}`, html_url: `https://github.com/org/repo${page * 100 + n}` })) });
    }
    return replay(input, init);
  };
  await runPipeline({ scheduledTime: now }, { ...env, DB: counted.db }, { clock: () => now, fetchImpl: largeReplay, ...offline });
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first<{ n: number }>())!.n).toBeGreaterThan(300);
  expect(counted.queries()).toBeLessThan(200);
});

