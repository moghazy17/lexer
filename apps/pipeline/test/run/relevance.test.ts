import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import settings from '../../seed/settings.json';
import { buildRelevancePrompt, RELEVANCE_PROMPT_VERSION } from '../../src/domain/relevancePrompt.js';
import type { Reply } from '../../src/domain/relevanceVerdict.js';
import { ModelError } from '../../src/ports/haiku.js';
import { estimateRelevanceCost, type RelevanceJudge } from '../../src/ports/relevanceJudge.js';
import { runPipeline, type RunOptions } from '../../src/run/runPipeline.js';
import { matchStage } from '../../src/run/stages/match.js';
import { scoreStage } from '../../src/run/stages/score.js';
import { day, embedder, item, now, offlineSummarizers, reset, story } from '../fixtures/vectors/setup.js';

const slot = 3 * 3600_000;
const runId = new Date(now).toISOString().slice(0, 13);
const pass: Reply = { kind: 'find', score: 100, unsafe: false };
const costUsd = 0.00001;
const makeJudge = (reply: Reply = pass) => vi.fn<RelevanceJudge['judge']>(async () => ({ reply, costUsd }));

beforeEach(async () => {
  await reset();
  await env.DB.prepare('DELETE FROM alerts').run();
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .bind(key, JSON.stringify(key === 'publish.live' ? 1 : value), now)));
});

async function setting(key: string, value: number): Promise<void> {
  await env.DB.prepare('UPDATE settings SET value = ? WHERE key = ?').bind(JSON.stringify(value), key).run();
}

async function run(judge?: RelevanceJudge['judge'], offset = 0, overrides: RunOptions = {}, db = env.DB): Promise<void> {
  await runPipeline({ scheduledTime: now + offset }, { ...env, DB: db, ANTHROPIC_VIA_GATEWAY: '0', HEARTBEAT_URL: undefined }, {
    clock: () => now + offset, embedder, summarizers: offlineSummarizers,
    relevance: judge && { judge: { judge } },
    fetchImpl: async () => { throw new Error('Unexpected HTTP request'); },
    stages: { fetched: async () => {} },
    alerter: { async send() {} },
    ...overrides,
  });
}

async function stats(offset = 0) {
  const row = await env.DB.prepare('SELECT stats FROM runs WHERE id = ?')
    .bind(new Date(now + offset).toISOString().slice(0, 13)).first<{ stats: string }>();
  return JSON.parse(row!.stats);
}

function status(id: string) {
  return env.DB.prepare(`SELECT published_at, published_by, verdict_score, verdict_at, verdict_failures, verdict_stale, summary_mode, selected_at, headline
    FROM stories WHERE id = ?`).bind(id).first();
}

function spend() {
  return env.DB.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first<number>('spent');
}

it('rejects an off-topic Story, reuses the verdict, and checks again when an Item joins', async () => {
  const url = 'https://example.test/politics';
  await story('politics', { url });
  const judge = makeJudge({ kind: 'neither', score: 80, unsafe: false });
  await run(judge);
  expect(await status('politics')).toMatchObject({ published_at: null, verdict_score: 0, verdict_at: now });
  expect((await stats()).relevance).toEqual({ asked: 1, answered: 1, find: 0, news: 0, neither: 1, held: 0, unsafe: 0 });
  await run(judge, slot);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await spend()).toBeCloseTo(costUsd, 12);
  expect((await stats(slot)).relevance).toMatchObject({ asked: 0, answered: 0, neither: 1 });
  await item('second', { url, title: 'Second Item', at: now + 2 * slot });
  judge.mockResolvedValue({ reply: pass, costUsd });
  await run(judge, 2 * slot);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(judge.mock.calls[1]![0].user).toContain('Second Item');
  expect(await status('politics')).toMatchObject({ published_at: now + 2 * slot, verdict_stale: 0 });
});

it('Publishes a Pinned Story with a failing verdict and keeps a hidden Story absorbing Items', async () => {
  const url = 'https://example.test/hidden';
  await story('hidden', { url, hidden: true, pinned: true });
  await story('pin', { pinned: true });
  await env.DB.prepare("UPDATE stories SET verdict_score = 0, verdict_score_version = ? WHERE id = 'pin'")
    .bind(RELEVANCE_PROMPT_VERSION).run();
  await item('join', { url });
  const judge = makeJudge();
  await run(judge);
  expect(judge).not.toHaveBeenCalled();
  expect(await status('pin')).toMatchObject({ published_at: now, published_by: 'pin', verdict_score: 0 });
  expect(await status('hidden')).toMatchObject({ published_at: null });
  expect(await env.DB.prepare("SELECT story_id FROM items WHERE id = 'join'").first('story_id')).toBe('hidden');
  expect((await stats()).storiesPublished).toBe(1);
});

it('checks, Publishes and summarizes a Story in the same run', async () => {
  await item('on-topic');
  const judge = makeJudge();
  await run(judge);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await status('s_on-topic')).toMatchObject({ published_at: now, published_by: 'haiku', verdict_score: 100, summary_mode: 'links_only' });
  expect(await stats()).toMatchObject({ storiesPublished: 1, summaryNeeds: [{ storyId: 's_on-topic', need: 'first' }],
    relevance: { asked: 1, answered: 1, find: 1, news: 0, neither: 0, held: 0, unsafe: 0 } });
});

it('holds a Story during a model outage, retains its reservation and retries next run', async () => {
  await story('retry');
  const judge = makeJudge().mockRejectedValueOnce(new ModelError('model offline'));
  await run(judge);
  expect(await status('retry')).toMatchObject({ published_at: null, verdict_at: null });
  expect((await stats()).relevance).toMatchObject({ asked: 1, answered: 0, held: 1 });
  expect(await spend()).toBeCloseTo(estimateRelevanceCost(judge.mock.calls[0]![0]), 12);
  await run(judge, slot);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(await status('retry')).toMatchObject({ published_at: now + slot, published_by: 'haiku' });
});

it('fails the run on a bug in the judge instead of reporting an outage', async () => {
  await story('bug');
  const judge = makeJudge().mockRejectedValueOnce(new TypeError('not a function'));
  await expect(run(judge)).rejects.toThrow('not a function');
  expect(await status('bug')).toMatchObject({ published_at: null, verdict_at: null });
});

it('counts a missing judge without reserving Haiku spend', async () => {
  await story('missing');
  await run(undefined);
  expect((await stats()).relevance).toMatchObject({ asked: 1, answered: 0, held: 1 });
  expect(await spend()).toBeNull();
  expect(await status('missing')).toMatchObject({ verdict_at: null, published_at: null });
});

it('stores and reuses a Big news verdict below the minimum bar', async () => {
  await setting('publish.bar', 99);
  await story('below');
  const judge = makeJudge({ kind: 'news', score: 100, unsafe: false });
  await run(judge);
  expect(await status('below')).toMatchObject({ published_at: null, verdict_at: now, verdict_score: 100 });
  await run(judge, slot);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await spend()).toBeCloseTo(costUsd, 12);
  expect((await stats(slot)).relevance).toMatchObject({ asked: 0, answered: 0, news: 1 });
});

it('holds new selections when concurrent reservations reach the Haiku cap', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) await story(id);
  const prompt = buildRelevancePrompt([{ id: 'a', firstSeenAt: now, title: 'release', excerpt: null,
    canonicalUrl: null, sourceName: 'hn', isFounding: true }])!;
  const estimate = estimateRelevanceCost(prompt);
  await setting('budget.haiku_usd', estimate * 2 + 1e-10);
  await setting('relevance.max_checks_per_run', 3);
  await setting('summary.max_per_run', 0);
  const judge = vi.fn<RelevanceJudge['judge']>(async () => {
    await scheduler.wait(20);
    return { reply: pass };
  });
  await run(judge);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(await spend()).toBeCloseTo(2 * estimate, 12);
  expect((await env.DB.prepare('SELECT published_by, count(*) AS n FROM stories GROUP BY published_by ORDER BY published_by').all()).results)
    .toEqual([{ published_by: null, n: 6 }]);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM alerts WHERE kind = 'cap_reached' AND subject = 'haiku'").first('n')).toBe(1);
  expect((await stats()).relevance).toEqual({ asked: 2, answered: 2, find: 2, news: 0, neither: 0, held: 4, unsafe: 0 });
});

it('selects only Pinned Stories at the Haiku cap, even when every other Story already has a verdict', async () => {
  await story('checked');
  await story('pin', { pinned: true });
  await env.DB.prepare(`UPDATE stories SET verdict_kind = 'find', verdict_score = 90, verdict_version = ?1, verdict_score_version = ?1,
    verdict_at = ?2 WHERE id = 'checked'`).bind(RELEVANCE_PROMPT_VERSION, now - slot).run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  const judge = makeJudge();
  await run(judge);
  expect(judge).not.toHaveBeenCalled();
  expect(await status('checked')).toMatchObject({ selected_at: null, published_at: null });
  expect(await status('pin')).toMatchObject({ published_at: now });
  await env.DB.prepare("UPDATE spend SET spent = 0 WHERE service = 'haiku'").run();
  await run(judge, slot);
  expect(await status('checked')).toMatchObject({ published_at: now + slot });
});

it('applies a cap refusal beyond the check limit and preserves that decision on resume', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'rejected']) await story(id);
  await story('pin', { pinned: true });
  await setting('relevance.max_checks_per_run', 4);
  await setting('summary.max_per_run', 0);
  await env.DB.prepare("UPDATE stories SET verdict_score = 0 WHERE id = 'rejected'").run();
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  await env.DB.prepare(`CREATE TRIGGER fail_scored BEFORE UPDATE OF stage ON runs
    WHEN NEW.stage = 'scored' BEGIN SELECT RAISE(ABORT, 'scored checkpoint interrupted'); END`).run();
  let reservations = 0;
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      if (sql.includes('AND (spend.service')) reservations++;
      return target.prepare(sql);
    };
    const member: unknown = Reflect.get(target, key);
    return typeof member === 'function' ? member.bind(target) : member;
  } });
  const judge = makeJudge();
  await expect(run(judge, 0, {}, db)).rejects.toThrow('scored checkpoint interrupted');
  expect(reservations).toBeGreaterThan(0);
  expect(reservations).toBeLessThanOrEqual(4);
  await env.DB.prepare('DROP TRIGGER fail_scored').run();
  await env.DB.prepare("UPDATE spend SET spent = 0 WHERE service = 'haiku'").run();
  const firstReservations = reservations;
  await run(judge, 0, {}, db);
  expect(reservations).toBe(firstReservations);
  expect(judge).not.toHaveBeenCalled();
  expect((await stats()).relevance).toEqual({ asked: 0, answered: 0, find: 0, news: 0, neither: 0, held: 6, unsafe: 0 });
  expect(await status('rejected')).toMatchObject({ published_at: null, selected_at: null });
  expect(await status('pin')).toMatchObject({ published_at: now, selected_at: now });
  expect(await env.DB.prepare("SELECT count(*) AS n FROM alerts WHERE kind = 'cap_reached' AND subject = 'haiku'").first('n')).toBe(1);
});

it('charges the new UTC month on resume and keeps the original verdict and publication time', async () => {
  const started = Date.parse('2026-10-31T21:00:00Z');
  const resumed = Date.parse('2026-11-01T00:01:00Z');
  await story('candidate', { at: started });
  await env.DB.prepare("INSERT INTO spend (period, service, spent, cap) VALUES ('2026-10', 'haiku', 3, 3)").run();
  const judge = makeJudge();
  const offset = started - now;
  await expect(run(judge, offset, { stages: { fetched: async () => {}, async scored() { throw new Error('interrupted'); } } }))
    .rejects.toThrow('interrupted');
  await run(judge, offset, { clock: () => resumed });
  expect(judge).toHaveBeenCalledTimes(1);
  expect((await env.DB.prepare("SELECT period, spent FROM spend WHERE service = 'haiku' ORDER BY period").all()).results)
    .toEqual([{ period: '2026-10', spent: 3 }, { period: '2026-11', spent: costUsd }]);
  expect(await status('candidate')).toMatchObject({ verdict_at: started, published_at: started, published_by: 'haiku' });
});

it('holds candidates when the check limit is zero', async () => {
  await setting('relevance.max_checks_per_run', 0);
  await story('held');
  const judge = makeJudge();
  await run(judge);
  expect(judge).not.toHaveBeenCalled();
  expect((await stats()).relevance).toEqual({ asked: 0, answered: 0, find: 0, news: 0, neither: 0, held: 1, unsafe: 0 });
  expect(await spend()).toBeNull();
});

it('spends the limit on the hottest Stories with text and reuses a scored checkpoint', async () => {
  await setting('relevance.max_checks_per_run', 1);
  for (const id of ['blank', 'hottest', 'cooler']) await story(id, { at: id === 'cooler' ? now - slot : now });
  await env.DB.prepare("UPDATE items SET title = '', text_cleared_at = ? WHERE id = 'blank'").bind(now).run();
  await env.DB.prepare("UPDATE items SET title = 'Hottest Item' WHERE id = 'hottest'").run();
  const judge = makeJudge();
  await run(judge, 0, { stages: { fetched: async () => {}, async scored(ctx) {
    await scoreStage(ctx, { judge: { judge } });
    const replay = { ...ctx, stats: {} };
    await scoreStage(replay, { judge: { judge } });
    expect(replay.stats).toMatchObject({ storiesPublished: 1, summaryNeeds: [{ storyId: 'hottest', need: 'first' }] });
  } } });
  expect(judge).toHaveBeenCalledTimes(1);
  expect(judge.mock.calls[0]![0].user).toContain('Hottest Item');
  expect((await stats()).relevance).toMatchObject({ asked: 1, held: 2 });
});

it('keeps the reservation for a reply that misses its deadline', async () => {
  await story('timeout');
  let current = now;
  const judge = makeJudge().mockImplementationOnce(async () => {
    current += 20_001;
    return { reply: pass, costUsd: 0 };
  });
  await run(judge, 0, { relevance: { judge: { judge }, clock: () => current } });
  expect(await spend()).toBeCloseTo(estimateRelevanceCost(judge.mock.calls[0]![0]), 12);
  expect(await status('timeout')).toMatchObject({ verdict_at: null, published_at: null });
  expect((await stats()).relevance).toMatchObject({ asked: 1, answered: 0, held: 1 });
});

it('runs four checks in parallel and holds the next Story when the stage deadline elapses', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e']) await story(id);
  let current = now;
  let inFlight = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const judge = vi.fn<RelevanceJudge['judge']>(async () => {
    inFlight++;
    if (inFlight === 4) {
      current += 120_001;
      release();
    }
    await gate;
    return { reply: pass, costUsd: 0 };
  });
  await run(judge, 0, { relevance: { judge: { judge }, clock: () => current } });
  expect(judge).toHaveBeenCalledTimes(4);
  expect((await stats()).relevance).toEqual({ asked: 4, answered: 0, find: 0, news: 0, neither: 0, held: 5, unsafe: 0 });
});

it('stores neither after the second unusable answer', async () => {
  await story('refusals');
  const judge = makeJudge({ kind: 'unusable' });
  await run(judge);
  expect(await status('refusals')).toMatchObject({ verdict_failures: 1, verdict_at: now, published_at: null });
  await run(judge, slot);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(await status('refusals')).toMatchObject({ verdict_failures: 2, verdict_at: now + slot, published_at: null, verdict_score: 0 });
  expect((await stats(slot)).relevance).toEqual({ asked: 1, answered: 1, find: 0, news: 0, neither: 1, held: 0, unsafe: 0 });
});

it('settles in-flight checks after a verdict write fails and resumes an interrupted wave without paying for its replies again', async () => {
  await story('a-score'); await story('b-unusable'); await story('c-write-fails'); await story('d-no-answer');
  for (const id of ['a-score', 'b-unusable', 'c-write-fails', 'd-no-answer']) {
    await env.DB.prepare('UPDATE items SET title = ? WHERE id = ?').bind(id, id).run();
  }
  await env.DB.prepare(`CREATE TRIGGER fail_verdict BEFORE UPDATE OF verdict_at ON stories
    WHEN NEW.id = 'c-write-fails' BEGIN SELECT RAISE(ABORT, 'verdict write interrupted'); END`).run();
  const judge = vi.fn<RelevanceJudge['judge']>(async ({ user }) => {
    if (!user.includes('c-write-fails')) await scheduler.wait(30);
    const reply = user.includes('b-unusable') ? { kind: 'unusable' } as const
      : user.includes('d-no-answer') ? { kind: 'no_answer' } as const : pass;
    return { reply, costUsd };
  });
  await expect(run(judge)).rejects.toThrow('verdict write interrupted');
  expect(judge).toHaveBeenCalledTimes(4);
  expect(await spend()).toBeCloseTo(4 * costUsd, 12);
  expect(await status('a-score')).toMatchObject({ verdict_at: null, published_at: null });
  expect(await status('b-unusable')).toMatchObject({ verdict_at: null, verdict_failures: 0 });
  expect(await env.DB.prepare('SELECT stage FROM runs WHERE id = ?').bind(runId).first('stage')).toBe('matched');
  await env.DB.prepare('DROP TRIGGER fail_verdict').run();
  await run(judge, 0, { clock: () => now + day });
  expect(judge).toHaveBeenCalledTimes(4);
  expect(await spend()).toBeCloseTo(4 * costUsd, 12);
  expect(await status('a-score')).toMatchObject({ published_at: now });
  expect(await status('c-write-fails')).toMatchObject({ published_at: now });
  expect(await status('b-unusable')).toMatchObject({ published_at: null, verdict_failures: 1 });
  expect(await stats()).toMatchObject({ storiesPublished: 2, summaryNeeds: [{ storyId: 'a-score', need: 'first' }, { storyId: 'c-write-fails', need: 'first' }],
    relevance: { asked: 4, answered: 3, find: 2, news: 0, neither: 0, held: 2, unsafe: 0 } });
});

it('drops a Story hidden after matching and before scoring', async () => {
  await story('late-hidden');
  const judge = makeJudge();
  await run(judge, 0, { stages: { fetched: async () => {}, async matched(ctx) {
    await matchStage(ctx);
    await ctx.db.prepare("UPDATE stories SET hidden = 1 WHERE id = 'late-hidden'").run();
  } } });
  expect(judge).not.toHaveBeenCalled();
  expect(await status('late-hidden')).toMatchObject({ published_at: null, verdict_at: null });
});

async function repoStory(id: string, repo: string, pinned = false): Promise<void> {
  await story(id, { pinned });
  await env.DB.batch([
    env.DB.prepare('UPDATE items SET repo = ? WHERE id = ?').bind(repo, id),
    env.DB.prepare("INSERT INTO story_keys (kind, key, story_id) VALUES ('repo', ?, ?)").bind(repo, id),
  ]);
}

it('holds unchecked repos when GitHub is down and never asks Haiku about the fake repo', async () => {
  await repoStory('github-down', 'owner/offline', true);
  await repoStory('fake', 'copycat-owner/unsloth');
  const judge = makeJudge();
  await run(judge, 0, { relevance: { judge: { judge }, readRepoFacts: async repo => repo === 'owner/offline'
    ? { kind: 'no_answer' }
    : { kind: 'facts', stars: 660, forks: 0, ownerCreatedAt: now - 11 * day, ownerFollowers: 3, readme: undefined } } });
  expect(judge).not.toHaveBeenCalled();
  expect(await status('fake')).toMatchObject({ selected_at: null, published_at: null });
  expect(await status('github-down')).toMatchObject({ selected_at: null, published_at: null });
  expect(await stats()).toMatchObject({ safety: { checked: 1, failed: 1, noAnswer: 1 }, safetyStopped: 2 });
});

it('resumes after Safety and Relevance checkpoints and reuses the README', async () => {
  await repoStory('repo', 'owner/project');
  const readRepoFacts = vi.fn(async () => ({
    kind: 'facts' as const, stars: 400, forks: 70, ownerCreatedAt: now - 400 * day, ownerFollowers: 40, readme: 'A reusable workflow',
  }));
  const judge = makeJudge();
  const relevance = { judge: { judge }, readRepoFacts };
  await env.DB.prepare(`CREATE TRIGGER fail_scored BEFORE UPDATE OF stage ON runs
    WHEN NEW.stage = 'scored' BEGIN SELECT RAISE(ABORT, 'selection interrupted'); END`).run();
  await expect(run(judge, 0, { relevance })).rejects.toThrow('selection interrupted');
  expect(judge.mock.calls[0]![0].user).toContain('A reusable workflow');
  expect(await status('repo')).toMatchObject({ selected_at: null, verdict_at: now });
  await env.DB.prepare('DROP TRIGGER fail_scored').run();
  await run(judge, 0, { relevance });
  expect(readRepoFacts).toHaveBeenCalledTimes(1);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await spend()).toBeCloseTo(costUsd, 12);
  expect(await status('repo')).toMatchObject({ selected_at: now, published_at: now });
});

it('lets an Admin Hide win during the Relevance check', async () => {
  await story('admin-hidden');
  const judge = makeJudge().mockImplementationOnce(async () => {
    await env.DB.prepare("UPDATE stories SET hidden = 1 WHERE id = 'admin-hidden'").run();
    return { reply: pass, costUsd };
  });
  await run(judge);
  expect(await status('admin-hidden')).toMatchObject({ selected_at: null, published_at: null });
  expect(await stats()).toMatchObject({ selected: { find: 0, news: 0, pin: 0, bySource: {} }, summaryNeeds: [] });
});

it('drains 250 new Stories over several runs without asking about a Story twice', async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at)
      SELECT 'batch-' || value, 'hn', 'batch-' || value, 'Release ' || value, ? FROM json_each(?)`)
      .bind(now, JSON.stringify(Array.from({ length: 250 }, (_, index) => index))),
    env.DB.prepare(`INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at)
      SELECT id, id, ?, ? FROM items`).bind(now, now),
    env.DB.prepare('UPDATE items SET story_id = id'),
  ]);
  await setting('publish.live', 0);
  const judge = makeJudge({ kind: 'neither', score: 0, unsafe: false });
  for (let index = 0; index < 7; index++) {
    await run(judge, index * slot);
    expect((await stats(index * slot)).relevance.asked).toBe(index < 6 ? 40 : 10);
  }
  expect(judge).toHaveBeenCalledTimes(250);
  expect(await env.DB.prepare("SELECT count(*) FROM stories WHERE verdict_kind = 'neither'").first('count(*)')).toBe(250);
}, 15_000);


it('resumes after the Safety check without fetching repo facts again', async () => {
  await repoStory('repo', 'owner/project');
  const readRepoFacts = vi.fn(async () => ({
    kind: 'facts' as const, stars: 400, forks: 70, ownerCreatedAt: now - 400 * day, ownerFollowers: 40, readme: 'A workflow',
  }));
  const judge = makeJudge();
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      if (sql.includes('WITH pending AS')) throw new Error('Interrupted after Safety');
      return target.prepare(sql);
    };
    const member: unknown = Reflect.get(target, key);
    return typeof member === 'function' ? member.bind(target) : member;
  } });
  const relevance = { judge: { judge }, readRepoFacts };
  await expect(run(judge, 0, { relevance }, db)).rejects.toThrow('Interrupted after Safety');
  expect(judge).not.toHaveBeenCalled();
  expect(await spend()).toBeNull();
  await run(judge, 0, { relevance, fetchImpl: async url => {
    expect(String(url)).toBe('https://api.github.com/repos/owner/project/readme');
    return new Response('A restored workflow');
  } });
  expect(readRepoFacts).toHaveBeenCalledTimes(1);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(judge.mock.calls[0]![0].user).toContain('A restored workflow');
  expect(await spend()).toBeCloseTo(costUsd, 12);
});

it('rechecks still-active repos that failed yesterday and selects the Story in the run in which it passes', async () => {
  await repoStory('old-repo', 'owner/project');
  await env.DB.prepare("UPDATE stories SET created_at = ?, last_activity_at = ?, safety_at = ?, safety_signs = 3 WHERE id = 'old-repo'")
    .bind(now - 4 * day, now - 4 * day, now - day).run();
  await env.DB.prepare("UPDATE items SET first_seen_at = ? WHERE id = 'old-repo'").bind(now - 4 * day).run();
  const judge = makeJudge();
  await run(judge, 0, { relevance: { judge: { judge }, readRepoFacts: async () => ({
    kind: 'facts', stars: 300, forks: 30, ownerCreatedAt: now - 200 * day, ownerFollowers: 12, readme: undefined,
  }) } });
  expect((await stats()).safety).toEqual({ checked: 1, failed: 0, noAnswer: 0 });
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await status('old-repo')).toMatchObject({ selected_at: now, published_at: now });
});

it('checks a repo newly joined to a Story with an earlier passing Safety check', async () => {
  const url = 'https://example.test/existing';
  await story('repo', { url, pinned: true });
  await env.DB.prepare("UPDATE stories SET safety_signs = 0, safety_at = ? WHERE id = 'repo'").bind(now - day).run();
  await item('new-repo', { url, repo: 'owner/new-project' });
  const readRepoFacts = vi.fn(async () => ({ kind: 'gone' as const }));
  await run(undefined, 0, { relevance: { readRepoFacts } });
  expect(readRepoFacts).toHaveBeenCalledTimes(1);
  expect(await status('repo')).toMatchObject({ selected_at: null, published_at: null });
});

it('uses the current live switch when the Admin turns Publishing off during a check', async () => {
  await story('live-switch');
  const judge = makeJudge().mockImplementationOnce(async () => {
    await setting('publish.live', 0);
    return { reply: pass, costUsd };
  });
  await run(judge);
  expect(await status('live-switch')).toMatchObject({ selected_at: now, published_at: null, headline: null });
  expect(await stats()).toMatchObject({ storiesPublished: 0, summaryNeeds: [] });
});

it('holds a Story if its fourth repo gives no answer, ignoring removed Items and duplicate casing', async () => {
  await repoStory('multi', 'owner/c');
  await env.DB.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at, story_id, repo, removed_at)
    SELECT value, 'hn', value, 'Item', ?, 'multi', 'owner/' || value, CASE WHEN value = 'removed' THEN ? END
    FROM json_each('["A","a","b","z","removed"]')`).bind(now, now).run();
  const judge = makeJudge();
  const readRepoFacts = vi.fn(async (repo: string) => repo === 'owner/z' ? { kind: 'no_answer' as const }
    : { kind: 'facts' as const, stars: 300, forks: 30, ownerCreatedAt: now - 200 * day, ownerFollowers: 12, readme: undefined });
  await run(judge, 0, { relevance: { judge: { judge }, readRepoFacts } });
  expect(readRepoFacts.mock.calls.map(([repo]) => repo)).toEqual(['owner/a', 'owner/b', 'owner/c', 'owner/z']);
  expect(judge).not.toHaveBeenCalled();
  expect(await status('multi')).toMatchObject({ selected_at: null, published_at: null });
});

it('ignores a repo key left by a removed Item', async () => {
  await repoStory('removed-repo', 'owner/removed', true);
  await env.DB.prepare("UPDATE items SET removed_at = ? WHERE id = 'removed-repo'").bind(now).run();
  await env.DB.prepare("UPDATE stories SET headline = 'Stored Headline' WHERE id = 'removed-repo'").run();
  await run();
  expect(await status('removed-repo')).toMatchObject({ selected_at: now, published_at: now });
});
it.each(['open', 'live off', 'unsafe', 'refilled'] as const)('saves a held Find and checks Publishing at save time (%s)', async scenario => {
  await story('held');
  await env.DB.prepare("UPDATE items SET source_id = 'x' WHERE id = 'held'").run();
  if (scenario === 'refilled') await story('replacement');
  await setting('publish.finds_per_day', 1);
  await run(async ({ user }) => ({ reply: { ...pass, score: user.includes('"sourceName":"x"') ? 100 : 80 }, costUsd }), 0, {
    summarizers: { ...offlineSummarizers, haiku: { mode: 'haiku', async summarize(_input, kind) {
      if (kind !== 'find') throw new Error('Expected the Find request');
      if (scenario === 'live off') await setting('publish.live', 0);
      if (scenario === 'unsafe') await env.DB.prepare("UPDATE stories SET verdict_unsafe = 1 WHERE id = 'held'").run();
      return { raw: { headline: 'A local tool for development', summary: 'Developers can try the tool on their own machines. It supports offline work.', topic: 'Tools', key_names: [] }, costUsd };
    } } },
  });
  const published = scenario === 'open';
  expect(await status('held')).toMatchObject({
    published_at: published ? now : null, published_by: published ? 'haiku' : null,
    selected_at: published ? now : null, summary_mode: 'haiku', headline: 'A local tool for development',
  });
  expect(await stats()).toMatchObject({ storiesPublished: Number(published || scenario === 'refilled'),
    selected: { find: Number(published || scenario === 'refilled') } });
});
it('leaves the second held Find unpublished when both summaries compete for one remaining slot', async () => {
  for (const id of ['held-a', 'held-b', 'refill']) await story(id);
  await env.DB.prepare("UPDATE items SET source_id = 'x' WHERE id LIKE 'held-%'").run();
  await setting('publish.finds_per_day', 2);
  await run(async ({ user }) => ({ reply: { ...pass, score: user.includes('"sourceName":"x"') ? 100 : 80 }, costUsd }), 3 * slot, {
    summarizers: { ...offlineSummarizers, haiku: { mode: 'haiku', async summarize() {
      return { raw: { headline: 'A local tool for development', summary: 'Developers can try the tool on their own machines. It supports offline work.', topic: 'Tools', key_names: [] }, costUsd };
    } } },
  });
  const { results } = await env.DB.prepare("SELECT published_at, selected_as, summary_mode FROM stories WHERE id LIKE 'held-%' ORDER BY id").all();
  expect(results).toEqual([
    { published_at: now + 3 * slot, selected_as: 'find', summary_mode: 'haiku' },
    { published_at: null, selected_as: null, summary_mode: 'haiku' },
  ]);
  expect(await stats(3 * slot)).toMatchObject({ storiesPublished: 2, selected: { find: 2, bySource: { x: 1, hn: 1 } } });
});
it('resumes a failed summary checkpoint without asking about a held Story again', async () => {
  await story('held');
  await env.DB.prepare("UPDATE items SET source_id = 'x' WHERE id = 'held'").run();
  await env.DB.prepare(`CREATE TRIGGER fail_summary_checkpoint BEFORE UPDATE OF stage ON runs
    WHEN NEW.stage = 'summarized' BEGIN SELECT RAISE(ABORT, 'summary checkpoint interrupted'); END`).run();
  const summarize = vi.fn(async () => { throw new ModelError('offline', { costUsd: 0 }); });
  const options = { summarizers: { ...offlineSummarizers, haiku: { mode: 'haiku' as const, summarize } } };
  const judge = makeJudge();
  await expect(run(judge, 0, options)).rejects.toThrow('summary checkpoint interrupted');
  expect(summarize).toHaveBeenCalledTimes(1);
  await env.DB.prepare('DROP TRIGGER fail_summary_checkpoint').run();
  await run(judge, 0, { ...options, clock: () => now + 1000 });
  expect(summarize).toHaveBeenCalledTimes(1);
  const completed = await stats();
  expect(completed.summaries).toMatchObject({ deferred: { haiku: 1, fallback: 1 } });
  expect(completed).not.toHaveProperty('summaryProgress');
});
