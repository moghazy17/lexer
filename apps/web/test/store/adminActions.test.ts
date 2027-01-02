import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import settings from '../../../pipeline/seed/settings.json';
import { configFromSettings } from '../../../pipeline/src/domain/config.js';
import { STORY_INACTIVITY_MS } from '../../../pipeline/src/domain/lifetime.js';
import { RELEVANCE_PROMPT_VERSION } from '../../../pipeline/src/domain/relevancePrompt.js';
import { advance } from '../../../pipeline/src/domain/storyEngine.js';
import type { RelevanceJudge } from '../../../pipeline/src/ports/relevanceJudge.js';
import type { RunContext } from '../../../pipeline/src/run/runPipeline.js';
import { matchStage } from '../../../pipeline/src/run/stages/match.js';
import { scoreStage } from '../../../pipeline/src/run/stages/score.js';
import { Http } from '../../../pipeline/src/sources/http.js';
import { acquireRun } from '../../../pipeline/src/store/runs.js';
import { loadEngineInput, persistGrouping } from '../../../pipeline/src/store/stories.js';
import { listSummaryNeeds } from '../../../pipeline/src/store/summary.js';
import { applyAction, type AdminAction } from '../../src/store/adminActions.js';
import { putItem, putRun, putSource, putStory } from './storyRows.js';

const db = env.DB;
const day = 86_400_000;
const now = 90 * day;
const cfg = configFromSettings(Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) })));
const merge: AdminAction = { id: '01JG3Q6V8ZK4T0M2R9XW5BHDNE', kind: 'merge', storyId: 'a', survivorId: 'b' };
const pin: AdminAction = { id: '01JG3Q6V8ZK4T0M2R9XW5BHDNF', kind: 'pin', storyId: 'a' };

async function rows(sql: string) {
  return (await db.prepare(sql).all()).results;
}

async function snapshot() {
  const tables = await rows("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB '_cf_*' ORDER BY name");
  const batches = await db.batch(tables.map(({ name }) => db.prepare(`SELECT rowid, * FROM "${name}" ORDER BY rowid`)));
  return JSON.stringify(batches.map(batch => batch.results));
}

async function refuses(action: AdminAction, reason: string, at = now) {
  const before = await snapshot();
  expect(await applyAction(db, action, at)).toEqual({ ok: false, reason });
  expect(await snapshot()).toBe(before);
}

beforeEach(async () => {
  expect(await db.prepare('PRAGMA foreign_keys').first()).toEqual({ foreign_keys: 1 });
  await db.batch([
    ...['admin_actions', 'bumps', 'story_keys', 'baselines', 'spend'].map(table => db.prepare(`DELETE FROM ${table}`)),
    db.prepare('UPDATE items SET story_id = NULL'),
    ...['stories', 'items', 'sources', 'runs'].map(table => db.prepare(`DELETE FROM ${table}`)),
  ]);
  await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('publish.live', '1', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(now).run();
  await putSource(db, { id: 'hn', kind: 'hn' });
  await putSource(db, { id: 'rss' });
  await putStory(db, { id: 'a', lastActivityAt: now - 1, publishedAt: null });
  await putStory(db, { id: 'b', lastActivityAt: now - day, publishedAt: null });
});

it.each([
  ['same_story', "UPDATE stories SET hidden = 1 WHERE id = 'a'", { survivorId: 'a' }],
  ['not_found', 'SELECT 1', { storyId: 'missing' }],
  ['not_found', 'SELECT 1', { survivorId: 'missing' }],
  ['not_active', "UPDATE stories SET state = 'closed' WHERE id = 'a'", {}],
  ['not_active', "UPDATE stories SET state = 'closed' WHERE id = 'b'", {}],
  ['hidden', "UPDATE stories SET hidden = 1 WHERE id = 'a'", {}],
  ['hidden', "UPDATE stories SET hidden = 1 WHERE id = 'b'", {}],
  ['already_merged', "UPDATE stories SET merged_into = 'b' WHERE id = 'a'", {}],
  ['already_merged', "UPDATE stories SET merged_into = 'a' WHERE id = 'b'", {}],
  ['survivor_not_published', "UPDATE stories SET published_at = 1 WHERE id = 'a'", {}],
] as const)('refuses Merge with %s after %s (%j)', async (reason, sql, picks) => {
  await db.prepare(sql).run();
  await refuses({ ...merge, ...picks }, reason);
});

it('refuses a Merge while a run holds its lease', async () => {
  await putRun(db, { id: 'running', leaseUntil: now + 1 });
  await refuses(merge, 'run_in_progress');
});

it.each([
  ['expired', 'running', -1],
  ['expires now', 'running', 0],
  ['completed', 'completed', 1],
] as const)('allows a Merge when the run lease is %s', async (_scenario, status, offset) => {
  await putRun(db, { id: 'prior', status, leaseUntil: now + offset });
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await rows("SELECT state, merged_into FROM stories WHERE id = 'a'"))
    .toEqual([{ state: 'closed', merged_into: 'b' }]);
});

it('refuses when a backdated match could close the survivor before the Merge', async () => {
  await db.prepare('UPDATE stories SET last_activity_at = ?').bind(now - 8 * day).run();
  await putRun(db, { id: 'resumable', status: 'failed', leaseUntil: 0 });
  await db.prepare("UPDATE runs SET started_at = ?, stage = 'embedded' WHERE id = 'resumable'").bind(now - day).run();
  await refuses(merge, 'survivor_may_close_before_merge');
});

it.each([
  [0, { ok: true }],
  [1, { ok: false, reason: 'survivor_may_close_before_merge' }],
])('matches the Story lifetime at %i ms past its boundary', async (offset, outcome) => {
  await db.prepare('UPDATE stories SET last_activity_at = ?').bind(now - STORY_INACTIVITY_MS - offset).run();
  expect(await applyAction(db, merge, now)).toEqual(outcome);
});

it.each([
  ['pin', 'not_active_or_published', "UPDATE stories SET state = 'closed' WHERE id = 'a'"],
  ['pin', 'already_merged', "UPDATE stories SET merged_into = 'b' WHERE id = 'a'"],
  ['hide', 'already_merged', "UPDATE stories SET merged_into = 'b' WHERE id = 'a'"],
  ['unhide', 'already_merged', "UPDATE stories SET merged_into = 'b' WHERE id = 'a'"],
] as const)('refuses %s with %s', async (kind, reason, sql) => {
  await db.prepare(sql).run();
  await refuses({ ...pin, kind }, reason);
});

it.each(['pin', 'unpin', 'hide', 'unhide'] as const)('refuses %s on a missing Story', async kind => {
  await refuses({ ...pin, kind, storyId: 'missing' }, 'not_found');
});

it.each([
  ['pin', "state = 'active'", 'pinned', 1, { ok: true, pinIsPublished: false }],
  ['pin', "state = 'closed', published_at = 1", 'pinned', 1, { ok: true, pinIsPublished: true }],
  ['unpin', "state = 'closed', merged_into = 'b', pinned = 1", 'pinned', 0, { ok: true }],
  ['hide', "state = 'closed'", 'hidden', 1, { ok: true }],
  ['unhide', 'hidden = 1', 'hidden', 0, { ok: true }],
] as const)('%s changes %s and logs the action', async (kind, initial, column, expected, outcome) => {
  await db.prepare(`UPDATE stories SET ${initial} WHERE id = 'a'`).run();
  const before = await rows('SELECT * FROM stories ORDER BY id');
  expect(await applyAction(db, { ...pin, kind }, now)).toEqual(outcome);
  expect(await rows('SELECT * FROM stories ORDER BY id')).toEqual([{ ...before[0], [column]: expected }, before[1]]);
  expect(await rows('SELECT * FROM admin_actions')).toEqual([
    { id: pin.id, at: now, action: kind, story_id: 'a', survivor_id: null, moved_items: null },
  ]);
});

it('accepts simultaneous submissions of the same form once and leaves a later unpin in place', async () => {
  expect(await Promise.all([applyAction(db, pin, now), applyAction(db, pin, now)]))
    .toEqual([{ ok: true, pinIsPublished: false }, { ok: true, pinIsPublished: false }]);
  expect(await rows('SELECT id FROM admin_actions')).toEqual([{ id: pin.id }]);
  expect(await applyAction(db, { ...pin, id: merge.id, kind: 'unpin' }, now + 1)).toEqual({ ok: true });
  await db.prepare("UPDATE stories SET published_at = 1 WHERE id = 'a'").run();
  const before = await snapshot();
  expect(await applyAction(db, pin, now)).toEqual({ ok: true, pinIsPublished: true });
  expect(await snapshot()).toBe(before);
  expect(await rows("SELECT pinned FROM stories WHERE id = 'a'")).toEqual([{ pinned: 0 }]);
});

it('logs a new form that repeats the same Pin', async () => {
  expect(await applyAction(db, pin, now)).toEqual({ ok: true, pinIsPublished: false });
  expect(await applyAction(db, { ...pin, id: merge.id }, now)).toEqual({ ok: true, pinIsPublished: false });
  expect(await rows('SELECT id FROM admin_actions ORDER BY id')).toEqual([{ id: merge.id }, { id: pin.id }]);
});

it('refuses an id reused for another action, Story or survivor', async () => {
  expect(await applyAction(db, pin, now)).toEqual({ ok: true, pinIsPublished: false });
  await refuses({ ...pin, kind: 'unpin' }, 'id_reused');
  await refuses({ ...pin, storyId: 'b' }, 'id_reused');
  await putStory(db, { id: 'c' });
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  await refuses({ ...merge, survivorId: 'c' }, 'id_reused');
});

it('allows only one of two simultaneous Merges in opposite directions', async () => {
  const outcomes = await Promise.all([
    applyAction(db, merge, now),
    applyAction(db, { id: pin.id, kind: 'merge', storyId: 'b', survivorId: 'a' }, now),
  ]);
  expect(outcomes).toContainEqual({ ok: true });
  expect(outcomes).toContainEqual({ ok: false, reason: 'not_active' });
  expect(await rows('SELECT id FROM admin_actions')).toHaveLength(1);
  expect(await rows("SELECT id FROM stories WHERE state = 'active' AND merged_into IS NULL")).toHaveLength(1);
});

it.each([[null, null], [null, 2], [1, 2]])('Merges with Published times %s and %s', async (closingPublished, survivorPublished) => {
  await putStory(db, { id: 'older', state: 'closed' });
  await db.batch([
    db.prepare("UPDATE stories SET published_at = ?, pinned = 1, previous_story_id = 'older' WHERE id = 'a'").bind(closingPublished),
    db.prepare("UPDATE stories SET published_at = ? WHERE id = 'b'").bind(survivorPublished),
  ]);
  await putItem(db, { id: '0-removed', storyId: 'a', sourceId: 'rss', removedAt: now });
  await db.prepare("INSERT INTO story_keys VALUES ('repo', 'shared/key', 'a'), ('repo', 'shared/key', 'b'), ('model', 'only/a', 'a')").run();
  const before = await rows('SELECT * FROM stories ORDER BY id');

  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await rows('SELECT * FROM stories ORDER BY id')).toEqual([
    { ...before[0], state: 'closed', closed_at: now, pinned: 0, merged_into: 'b' },
    { ...before[1], last_activity_at: now - 1, pinned: 1, previous_story_id: 'older', verdict_stale: survivorPublished === null ? 1 : 0 },
    before[2],
  ]);
  expect(await rows('SELECT id, story_id FROM items ORDER BY id')).toEqual([
    { id: '0-removed', story_id: 'b' }, { id: 'a-anchor', story_id: 'b' },
    { id: 'b-anchor', story_id: 'b' }, { id: 'older-anchor', story_id: 'older' },
  ]);
  expect(await rows('SELECT * FROM story_keys ORDER BY kind, key')).toEqual([
    { kind: 'model', key: 'only/a', story_id: 'b' }, { kind: 'repo', key: 'shared/key', story_id: 'b' },
  ]);
  expect(await rows('SELECT * FROM admin_actions')).toEqual([
    { id: merge.id, at: now, action: 'merge', story_id: 'a', survivor_id: 'b', moved_items: '["0-removed","a-anchor"]' },
  ]);
  const after = await snapshot();
  expect(await applyAction(db, merge, now + 1)).toEqual({ ok: true });
  expect(await snapshot()).toBe(after);
});

it.each([['new_item', 'activity'], ['activity', 'new_item'], ['activity', 'activity']])(
  'combines same-run Bumps with reasons %s and %s',
  async (closingReason, survivorReason) => {
    await putRun(db, { id: 'both', status: 'completed', leaseUntil: 0 });
    await putRun(db, { id: 'closing-only', status: 'completed', leaseUntil: 0 });
    await db.prepare(`INSERT INTO bumps VALUES
      ('a', 'both', 4, ?, '["rss","hn"]'), ('b', 'both', 5, ?, '["hn","github"]'),
      ('a', 'closing-only', 3, 'activity', '["rss"]')`).bind(closingReason, survivorReason).run();
    expect(await applyAction(db, merge, now)).toEqual({ ok: true });
    expect(await rows('SELECT * FROM bumps ORDER BY run_id')).toEqual([
      { story_id: 'b', run_id: 'both', at: 5, reason: closingReason === survivorReason ? 'activity' : 'new_item', sources: '["github","hn","rss"]' },
      { story_id: 'b', run_id: 'closing-only', at: 3, reason: 'activity', sources: '["rss"]' },
    ]);
  },
);

it('rolls back the log and all Merge effects if a stored Bump cannot be combined', async () => {
  await putRun(db, { id: 'both', status: 'completed', leaseUntil: 0 });
  await db.prepare(`INSERT INTO bumps VALUES
    ('a', 'both', 4, 'activity', '['), ('b', 'both', 5, 'activity', '["hn"]')`).run();
  const before = await snapshot();
  await expect(applyAction(db, merge, now)).rejects.toThrow(/malformed JSON/i);
  expect(await snapshot()).toBe(before);
});

async function runGrouping(at: number) {
  const runId = `run-${at}`;
  await putRun(db, { id: runId, status: 'completed', leaseUntil: 0 });
  const options = { now: at, runId, cfg };
  const input = await loadEngineInput(db, options);
  const grouping = advance(input, cfg, at);
  await persistGrouping(db, grouping, { ...options, input, stats: {} });
  expect(await db.prepare('SELECT stage FROM runs WHERE id = ?').bind(runId).first()).toEqual({ stage: 'matched' });
  return grouping;
}

it('Merges A into B and B into C and keeps the Previous Story of C', async () => {
  await putStory(db, { id: 'c', lastActivityAt: now, pinned: 1 });
  await putStory(db, { id: 'older', state: 'closed' });
  await db.prepare("UPDATE stories SET previous_story_id = 'older' WHERE id = 'c'").run();
  await db.prepare("INSERT INTO story_keys VALUES ('repo', 'shared/key', 'a')").run();
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await applyAction(db, { id: pin.id, kind: 'merge', storyId: 'b', survivorId: 'c' }, now + 1)).toEqual({ ok: true });
  expect(await rows("SELECT id, merged_into, previous_story_id, pinned FROM stories WHERE id != 'older' ORDER BY id")).toEqual([
    { id: 'a', merged_into: 'b', previous_story_id: null, pinned: 0 },
    { id: 'b', merged_into: 'c', previous_story_id: null, pinned: 0 },
    { id: 'c', merged_into: null, previous_story_id: 'older', pinned: 1 },
  ]);
  expect(await rows('SELECT * FROM story_keys')).toEqual([{ kind: 'repo', key: 'shared/key', story_id: 'c' }]);
  await runGrouping(now + 30 * day + 1);
  await runGrouping(now + 30 * day + 2);
});

it.each([['a', 'b'], ['b', 'a']])('clears a Previous Story from %s to %s that would resolve to the survivor', async (storyId, previousId) => {
  await db.prepare('UPDATE stories SET previous_story_id = ? WHERE id = ?').bind(previousId, storyId).run();
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await rows("SELECT previous_story_id FROM stories WHERE id = 'b'")).toEqual([{ previous_story_id: null }]);
});

it('clears a Previous Story that resolves to the survivor through an earlier Merge', async () => {
  await putStory(db, { id: 'older', state: 'closed', mergedInto: 'a' });
  await db.prepare("UPDATE stories SET previous_story_id = 'older' WHERE id = 'b'").run();
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await rows("SELECT previous_story_id FROM stories WHERE id = 'b'")).toEqual([{ previous_story_id: null }]);
});

it('refuses a chained Merge timestamp earlier than a preceding Merge', async () => {
  await putStory(db, { id: 'c', lastActivityAt: now, publishedAt: null });
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  await refuses({ id: pin.id, kind: 'merge', storyId: 'b', survivorId: 'c' }, 'merge_time_out_of_order', now - 1);
});

it('the next pipeline run scores the survivor and sees Items from both Stories', async () => {
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  const grouping = await runGrouping(now + 1);
  expect(grouping.scores.map(score => score.storyId)).toEqual(['b']);
  expect(await rows("SELECT id FROM items WHERE story_id = 'b' ORDER BY id")).toEqual([{ id: 'a-anchor' }, { id: 'b-anchor' }]);
});

const identities = [
  ['model', 'hf_model', 'lab/model'],
  ['repo', 'repo', 'lab/repo'],
  ['url', 'canonical_url', 'https://example.test/release'],
] as const;

it.each(identities)('joins the active survivor by %s 31 days after the Merge', async (kind, column, key) => {
  await db.prepare('INSERT INTO story_keys VALUES (?, ?, ?)').bind(kind, key, 'a').run();
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  const at = now + 31 * day;
  await db.prepare("UPDATE stories SET last_activity_at = ? WHERE id = 'b'").bind(at - day).run();
  await newMatchingItem(column, key, at);
  expect((await runGrouping(at)).assignments).toEqual([{ itemId: 'matching', storyId: 'b', via: 'identity' }]);
  expect(await rows("SELECT story_id FROM items WHERE id = 'matching'")).toEqual([{ story_id: 'b' }]);
});

async function newMatchingItem(column: typeof identities[number][1], key: string, at: number) {
  await db.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at, embed_attempts, ${column})
    VALUES ('matching', 'hn', 'matching', 'Matching Item', ?, 3, ?)`).bind(at, key).run();
}

it.each([['before', -1], ['after', 1]] as const)('links back to the closed survivor 1 ms %s 30 days', async (_side, offset) => {
  await db.prepare("INSERT INTO story_keys VALUES ('url', 'https://example.test/release', 'a')").run();
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  const closedAt = now + 8 * day;
  expect((await runGrouping(closedAt)).closures).toEqual(['b']);
  const at = closedAt + 30 * day + offset;
  await newMatchingItem('canonical_url', 'https://example.test/release', at);
  expect((await runGrouping(at)).newStories).toEqual([{ id: 's_matching', anchorItemId: 'matching', previousStoryId: 'b' }]);
  expect(await rows("SELECT previous_story_id FROM stories WHERE id = 's_matching'")).toEqual([{ previous_story_id: 'b' }]);
});

it.each([
  { publishedAt: null, publishedBy: null, stale: 1 },
  { publishedAt: now - 1, publishedBy: 'haiku', stale: 0 },
] as const)('preserves the survivor Verdict with stale=$stale for Published time $publishedAt', async ({ publishedAt, publishedBy, stale }) => {
  await db.prepare(`UPDATE stories SET published_at = ?, published_by = ?, verdict_score = 10, verdict_score_version = 'score-version',
    verdict_version = 'version', verdict_at = ?, verdict_failures = 1 WHERE id = 'b'`).bind(publishedAt, publishedBy, now - day).run();
  const survivor = db.prepare('SELECT * FROM stories WHERE id = ?').bind('b');
  const before = await survivor.first();

  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await survivor.first()).toEqual({ ...before, last_activity_at: now - 1, verdict_stale: stale });
});

const relevanceCfg = { ...cfg, publish: { ...cfg.publish, bar: 0, live: true }, relevance: { ...cfg.relevance, maxChecksPerRun: 10 } };
const slotMs = 3 * 3_600_000;

async function startRun(scheduledAt: number, at = scheduledAt) {
  const lease = await acquireRun(db, { scheduledTime: scheduledAt }, at, relevanceCfg.version);
  if (!lease) throw new Error('Could not acquire test run');
  const ctx: RunContext = {
    db, runId: lease.runId, now: at, cfg: relevanceCfg, stats: lease.stats,
    env: { DB: db, AI: {} as Ai, AI_GATEWAY_ACCOUNT: '', AI_GATEWAY_ID: '' },
    http: new Http(async () => { throw new Error('Unexpected HTTP request'); }),
  };
  return { lease, ctx };
}

async function failMatchedRun(ctx: RunContext) {
  await db.prepare("UPDATE runs SET status = 'failed', lease_until = 0 WHERE id = ? AND stage = 'matched'").bind(ctx.runId).run();
}

async function score(ctx: RunContext, judge: RelevanceJudge['judge']) {
  await scoreStage(ctx, { clock: () => ctx.now, judge: { judge } });
}

const pass = { reply: { kind: 'find', score: 100, unsafe: false }, costUsd: 0 } as const;
const itemFromA = 'Item from Story A';

async function storeRejectedVerdict(storyId: string) {
  await db.prepare(`UPDATE stories SET verdict_kind = 'neither', verdict_score = 0, verdict_version = ?, verdict_score_version = ?, verdict_at = ?
    WHERE id = ?`).bind(RELEVANCE_PROMPT_VERSION, RELEVANCE_PROMPT_VERSION, now - day, storyId).run();
}

const relevanceCases = [
  ['pin', '', true],
  ['unpin', 'pinned = 1', true],
  ['hide', '', true],
  ['unhide', 'hidden = 1', false],
  ['merge', '', true],
] as const;

it.each(relevanceCases.flatMap(([kind, initial, candidate]) =>
  ([false, true] as const).map(resume => ({ kind, initial, candidate, resume }))),
)('checks $kind after matching with resume=$resume', async ({ kind, initial, candidate, resume }) => {
  // Give the judge an eligible control Story and distinguish it from A in the prompt.
  await db.prepare("UPDATE items SET title = ? WHERE id = 'a-anchor'").bind(itemFromA).run();
  if (kind === 'merge' && resume) await storeRejectedVerdict('b');
  if (initial) await db.prepare(`UPDATE stories SET ${initial} WHERE id = 'a'`).run();
  const { ctx } = await startRun(now);
  await matchStage(ctx);
  const candidateIds = (ctx.stats.candidates as { storyId: string }[]).map(({ storyId }) => storyId).sort();
  expect(candidateIds).toEqual(candidate ? ['a', 'b'] : ['b']);

  if (resume) await failMatchedRun(ctx);
  const action = kind === 'merge' ? merge : { ...pin, kind };
  const actionAt = now + 120_000;
  if (kind === 'merge' && !resume) {
    expect(await applyAction(db, action, actionAt)).toEqual({ ok: false, reason: 'run_in_progress' });
  } else {
    expect(await applyAction(db, action, actionAt)).toEqual(kind === 'pin' ? { ok: true, pinIsPublished: false } : { ok: true });
  }
  const scoring = resume ? await startRun(now, actionAt + 1) : { ctx };
  if ('lease' in scoring) expect(scoring.lease.stage).toBe('matched');
  const judge = vi.fn<RelevanceJudge['judge']>(async () => pass);
  await score(scoring.ctx, judge);

  const aWasChecked = kind === 'unpin' || (kind === 'merge' && !resume);
  expect(judge).toHaveBeenCalledTimes(aWasChecked ? 2 : 1);
  expect(judge.mock.calls.some(([prompt]) => prompt.user.includes(itemFromA)))
    .toBe(kind === 'merge' || kind === 'unpin'); // On resume the Item belongs to the survivor's prompt.
  const aWasPublished = aWasChecked || kind === 'pin';
  expect(await rows("SELECT id, published_at, published_by, verdict_score, headline FROM stories ORDER BY id")).toEqual([
    { id: 'a', published_at: aWasPublished ? now : null, published_by: aWasChecked ? 'haiku' : kind === 'pin' ? 'pin' : null,
      verdict_score: aWasChecked ? 100 : null, headline: 'Headline a' },
    { id: 'b', published_at: now, published_by: 'haiku', verdict_score: 100, headline: 'Headline b' },
  ]);
  expect(scoring.ctx.stats.summaryNeeds).toEqual([
    ...(aWasPublished ? [{ storyId: 'a', need: 'first' }] : []), { storyId: 'b', need: 'first' },
  ]);

  if (kind === 'unhide') {
    await db.prepare("UPDATE runs SET status = 'completed', lease_until = 0 WHERE id = ?").bind(ctx.runId).run();
    const next = await startRun(now + slotMs);
    await matchStage(next.ctx);
    judge.mockClear();
    await score(next.ctx, judge);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(await rows("SELECT published_at, published_by FROM stories WHERE id = 'a'"))
      .toEqual([{ published_at: now + slotMs, published_by: 'haiku' }]);
  }
});

it('stores an in-flight Verdict after Hide but does not Publish or add a summary need', async () => {
  await db.prepare("UPDATE stories SET hidden = 1 WHERE id = 'b'").run();
  const { ctx } = await startRun(now);
  await matchStage(ctx);
  const judge = vi.fn<RelevanceJudge['judge']>(async () => {
    expect(await applyAction(db, { ...pin, kind: 'hide' }, now + 1)).toEqual({ ok: true });
    return pass;
  });
  await score(ctx, judge);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(await rows("SELECT hidden, verdict_score, published_at FROM stories WHERE id = 'a'"))
    .toEqual([{ hidden: 1, verdict_score: 100, published_at: null }]);
  expect(ctx.stats.summaryNeeds).toEqual([]);
});

it('skips a summary need queued before Hide when the run resumes', async () => {
  await db.prepare("UPDATE stories SET published_at = ?, published_by = 'haiku'").bind(now - day).run();
  const { ctx } = await startRun(now);
  await matchStage(ctx);
  expect(ctx.stats.summaryNeeds).toContainEqual({ storyId: 'a', need: 'first' });
  await failMatchedRun(ctx);
  expect(await applyAction(db, { ...pin, kind: 'hide' }, now + 1)).toEqual({ ok: true });
  const resumed = await startRun(now, now + 2);
  await score(resumed.ctx, async () => pass);
  const needs = await listSummaryNeeds(db, ctx.runId, resumed.ctx.stats.summaryNeeds ?? []);
  expect(needs.results.map(({ storyId }) => storyId)).toEqual(['b']);
});

it('checks a repo introduced by Merge before selecting or Publishing the survivor', async () => {
  const repo = 'copycat-owner/unsloth';
  await db.batch([
    db.prepare("UPDATE stories SET pinned = 1, safety_at = ?, safety_signs = 0 WHERE id = 'b'").bind(now - day),
    db.prepare("UPDATE items SET repo = ? WHERE id = 'a-anchor'").bind(repo),
    db.prepare("UPDATE items SET repo = 'owner/trusted' WHERE id = 'b-anchor'"),
    db.prepare("INSERT INTO story_keys (kind, key, story_id) VALUES ('repo', 'owner/trusted', 'b')"),
    db.prepare("INSERT INTO story_keys (kind, key, story_id) VALUES ('repo', ?, 'a')").bind(repo),
  ]);
  expect(await applyAction(db, merge, now)).toEqual({ ok: true });
  expect(await rows("SELECT safety_at, safety_signs FROM stories WHERE id = 'b'")).toEqual([{ safety_at: null, safety_signs: null }]);
  const judge = vi.fn<RelevanceJudge['judge']>(async () => pass);
  const safeFacts = { kind: 'facts' as const, stars: 660, forks: 90, ownerFollowers: 50, ownerCreatedAt: now - 100 * day, readme: undefined };
  const readRepoFacts = vi.fn(async (key: string) => key === repo
    ? { ...safeFacts, forks: 0, ownerFollowers: 3, ownerCreatedAt: now - 11 * day }
    : safeFacts);
  const first = await startRun(now);
  await matchStage(first.ctx);
  await scoreStage(first.ctx, { judge: { judge }, readRepoFacts });
  expect(readRepoFacts.mock.calls.map(([key]) => key).sort()).toEqual([repo, 'owner/trusted']);
  expect(await rows("SELECT selected_at, published_at, safety_signs FROM stories WHERE id = 'b'"))
    .toEqual([{ selected_at: null, published_at: null, safety_signs: 3 }]);
  await db.prepare("UPDATE runs SET status = 'completed', lease_until = 0 WHERE id = ?").bind(first.ctx.runId).run();
  readRepoFacts.mockResolvedValue(safeFacts);
  const next = await startRun(now + day);
  await matchStage(next.ctx);
  await scoreStage(next.ctx, { judge: { judge }, readRepoFacts });
  expect(await rows("SELECT selected_at, published_at, published_by, headline, safety_signs FROM stories WHERE id = 'b'"))
    .toEqual([{ selected_at: now + day, published_at: now + day, published_by: 'pin', headline: expect.any(String), safety_signs: 0 }]);
  expect(judge).not.toHaveBeenCalled();
});
