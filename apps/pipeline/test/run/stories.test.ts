import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { loadEngineInput } from '../../src/store/stories.js';
import { finishRelevance, loadCheckItems, loadScoreCheckpoint, loadSelectionSources, saveVerdictWave } from '../../src/store/relevance.js';
import { matchStage } from '../../src/run/stages/match.js';
import { persistFetchResult } from '../../src/store/items.js';
import { embedStage } from '../../src/run/stages/embed.js';
import { context, day, embedder, item, now, reset, story } from '../fixtures/vectors/setup.js';

beforeEach(reset);

it('checkpoints candidates, marks a joined Story stale and records a Pin candidate in the match transaction', async () => {
  await story('existing', { url: 'https://example.test/release' });
  await story('pinned', { pinned: true });
  await item('arrival', { url: 'https://example.test/release' });
  const ctx = context();
  await embedStage(ctx, { embedder });
  await matchStage(ctx);
  const row = await env.DB.prepare("SELECT stage, stats FROM runs WHERE id = 'run'").first<{ stage: string; stats: string }>();
  expect(row?.stage).toBe('matched');
  expect(JSON.parse(row!.stats)).toMatchObject({
    candidates: [{ storyId: 'existing', hot: 1.5 }, { storyId: 'pinned', hot: 1.5 }], storiesPublished: 0,
  });
  expect((await env.DB.prepare('SELECT id, verdict_stale, published_at, published_by FROM stories ORDER BY id').all()).results).toEqual([
    { id: 'existing', verdict_stale: 1, published_at: null, published_by: null },
    { id: 'pinned', verdict_stale: 0, published_at: null, published_by: null },
  ]);
});

it('rechecks candidate eligibility and only appends summary needs for Stories it Publishes', async () => {
  const ids = ['visible', 'hidden', 'pinned', 'merged', 'closed', 'published'];
  for (const id of ids) await story(id);
  await env.DB.batch([
    env.DB.prepare("UPDATE stories SET hidden = 1 WHERE id = 'hidden'"),
    env.DB.prepare("UPDATE stories SET pinned = 1 WHERE id = 'pinned'"),
    env.DB.prepare("UPDATE stories SET merged_into = 'visible' WHERE id = 'merged'"),
    env.DB.prepare("UPDATE stories SET state = 'closed', closed_at = 1 WHERE id = 'closed'"),
    env.DB.prepare("UPDATE stories SET published_at = 1 WHERE id = 'published'"),
  ]);
  const ctx = context();
  const candidateScores = ids.map(storyId => ({ storyId, hot: 2 }));
  ctx.stats.candidates = candidateScores;
  ctx.stats.storiesPublished = 1;
  ctx.stats.summaryNeeds = [{ storyId: 'pinned', need: 'first' }];
  await env.DB.prepare("UPDATE runs SET stage = 'matched', stats = ? WHERE id = ?").bind(JSON.stringify(ctx.stats), ctx.runId).run();
  const { candidates } = await loadScoreCheckpoint(env.DB, ctx.runId, true);
  expect(candidates.map(({ storyId }) => storyId)).toEqual(['pinned', 'visible']);
  const items = await loadCheckItems(env.DB, ['visible'], 1);
  expect(items.get('visible')?.map(item => item.id)).toEqual(['visible']);
  await saveVerdictWave(env.DB, ctx.runId, now, { noAnswerStoryIds: [], pendingVerdicts: [{ storyId: 'visible',
    verdict: { answer: { kind: 'find', score: 90, unsafe: false }, scoreVersion: 'v', version: 'v', unsafe: false, stale: false, failures: 0 },
  }] });
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('publish.live', '1', ?)").bind(now).run();
  await finishRelevance(ctx, ids.map(storyId => ({ storyId, reason: 'find', headline: 'Release' })), true);
  const row = await env.DB.prepare("SELECT stage, stats FROM runs WHERE id = 'run'").first<{ stage: string; stats: string }>();
  expect(row?.stage).toBe('scored');
  expect(JSON.parse(row!.stats)).toMatchObject({
    storiesPublished: 1, summaryNeeds: [{ storyId: 'pinned', need: 'first' }, { storyId: 'visible', need: 'first' }],
  });
  expect(await env.DB.prepare("SELECT published_at, published_by, verdict_score, verdict_at FROM stories WHERE id = 'visible'").first())
    .toEqual({ published_at: now, published_by: 'haiku', verdict_score: 90, verdict_at: now });
});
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

it('counts daily selections by the recorded reason after the Admin changes a Pin', async () => {
  await story('find', { pinned: true });
  await story('pin');
  await env.DB.batch([
    env.DB.prepare("UPDATE stories SET selected_at = ?, selected_as = 'find' WHERE id = 'find'").bind(now),
    env.DB.prepare("UPDATE stories SET selected_at = ?, selected_as = 'pin', verdict_kind = 'find' WHERE id = 'pin'").bind(now),
  ]);
  const { selectedToday } = await loadSelectionSources(env.DB, [], now);
  expect(selectedToday.map(({ storyId, kind }) => [storyId, kind]).sort()).toEqual([['find', 'find'], ['pin', 'pin']]);
});

it('dates a join by its Bump when the Item waited for an embedding first', async () => {
  const joinedAt = now - 67 * 3_600_000;
  await story('waited', { at: now - 73 * 3_600_000 });
  await env.DB.batch([
    env.DB.prepare("UPDATE stories SET last_activity_at = ? WHERE id = 'waited'").bind(joinedAt),
    env.DB.prepare("INSERT INTO bumps (story_id, run_id, at, reason, sources) VALUES ('waited', ?, ?, 'new_item', '[]')").bind(context().runId, joinedAt),
  ]);
  const ctx = context();
  await matchStage(ctx);
  expect((ctx.stats.candidates as { storyId: string }[]).map(({ storyId }) => storyId)).toEqual(['waited']);
});
