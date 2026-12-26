import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { loadEngineInput } from '../../src/store/stories.js';
import { persistFetchResult } from '../../src/store/items.js';
import { embedStage } from '../../src/run/stages/embed.js';
import { context, day, embedder, item, now, reset, story } from '../fixtures/vectors/setup.js';

beforeEach(reset);
it('persists tracked-only provenance and promotes it permanently when GitHub Search discovers the repo', async () => {
  const repo = { sourceId: 'github', sourceKey: 'o/r', title: 'Repo', repo: 'o/r', trackedOnly: true };
  const result = { items: [repo], observations: [{ sourceKey: 'o/r', activity: 5, raw: { stars: 5 } }], removals: [], malformed: 0 };
  const options = { sourceId: 'github', sourceKind: 'github' as const, runId: 'run', now };
  await persistFetchResult(env.DB, { ...options, result });
  let loaded = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run' });
  expect(loaded.arrivals[0]?.trackedOnly).toBe(true);
  expect(loaded.arrivals[0]?.observations).toEqual([{ at: now, activity: 5 }]);
  await persistFetchResult(env.DB, { ...options, result: { ...result, items: [{ ...repo, trackedOnly: false }] } });
  await persistFetchResult(env.DB, { ...options, result });
  loaded = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run' });
  expect(loaded.arrivals[0]?.trackedOnly).toBe(false);
});

it('loads waiting arrivals, ordered observations and current little-endian vectors with normalization keys', async () => {
  await item('a', { source: 'hf-models' });
  await item('b', { source: 'x' });
  await item('c', { source: 'rss:lab' });
  await embedStage(context(), { embedder });
  await item('waiting');
  const input = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run' });
  expect(input.arrivals.map(arrival => [arrival.id, arrival.normKey])).toEqual([
    ['a', 'hf-models'], ['b', 'x:alice'], ['c', 'rss:lab'], ['waiting', 'hn'],
  ]);
  expect(input.arrivals[0]!.vector).toBeInstanceOf(Float32Array);
  expect(input.arrivals[0]!.vector![0]).toBe(1);
  expect(input.arrivals[0]!.observations).toEqual([{ at: now, activity: 10000 }]);
  expect(input.arrivals[3]!.vector).toBeUndefined();
});

it('loads a recovered arrival vector even when earlier embedding failures left it outside the 72h window', async () => {
  await item('a', { at: now - 4 * day, attempts: 2 });
  await embedStage(context(), { embedder });
  const input = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run' });
  expect(input.arrivals[0]!.vector![0]).toBe(1);
});

it('fits bounded historical evidence with its preceding observation and loads distinct baseline keys', async () => {
  await story('historical', { at: now - 16 * day, closed: now - 31 * day });
  await env.DB.batch(['sample', 'prior'].map(id => env.DB.prepare(`INSERT INTO runs
    (id, scheduled_for, started_at, status, lease_until, config_version) VALUES (?, 0, 0, 'completed', 0, 'test')`).bind(id)));
  await env.DB.prepare("INSERT INTO observations (item_id, run_id, observed_at, activity) VALUES ('historical', 'sample', ?, 10024)").bind(now - 14 * day).run();
  await env.DB.prepare("INSERT INTO baselines (norm_key, run_id, median, mad, n, fitted_at) VALUES ('hn', 'sample', 2, 1, 10, ?), ('hn', 'prior', 3, 1, 20, ?)")
    .bind(now - day, now - 2 * day).run();
  const input = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run' });
  expect(input.stories).toEqual([]);
  expect(input.baselineSamples).toEqual([{ normKey: 'hn', at: now - 14 * day, velocity: 0.5 }]);
  expect(input.baselineKeys).toEqual(['hn']);
});

it('accepts Security as a Story topic and rejects unknown Topics', async () => {
  await story('sec');
  await env.DB.prepare("UPDATE stories SET topic = 'Security' WHERE id = 'sec'").run();
  expect(await env.DB.prepare("SELECT topic FROM stories WHERE id = 'sec'").first()).toEqual({ topic: 'Security' });
  await expect(env.DB.prepare("UPDATE stories SET topic = 'Unknown' WHERE id = 'sec'").run()).rejects.toThrow(/CHECK constraint failed/i);
});

it('loads every arrival when the Items come back in several pages', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e']) await item(id, { at: now - 60_000 });
  const loaded = await loadEngineInput(env.DB, { now, cfg: context().cfg, runId: 'run', itemPageSize: 2 });
  expect(loaded.arrivals.map(arrival => arrival.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
});
