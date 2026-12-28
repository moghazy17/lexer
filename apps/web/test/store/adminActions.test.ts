import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import settings from '../../../pipeline/seed/settings.json';
import { configFromSettings } from '../../../pipeline/src/domain/config.js';
import { advance } from '../../../pipeline/src/domain/storyEngine.js';
import { loadEngineInput, persistGrouping } from '../../../pipeline/src/store/stories.js';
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
    ...['admin_actions', 'bumps', 'story_keys', 'baselines'].map(table => db.prepare(`DELETE FROM ${table}`)),
    db.prepare('UPDATE items SET story_id = NULL'),
    ...['stories', 'items', 'sources', 'runs'].map(table => db.prepare(`DELETE FROM ${table}`)),
  ]);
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
  ['pin', "state = 'active'", 'pinned', 1],
  ['pin', "state = 'closed', published_at = 1", 'pinned', 1],
  ['unpin', "state = 'closed', merged_into = 'b', pinned = 1", 'pinned', 0],
  ['hide', "state = 'closed'", 'hidden', 1],
  ['unhide', 'hidden = 1', 'hidden', 0],
] as const)('%s changes %s and logs the action', async (kind, initial, column, expected) => {
  await db.prepare(`UPDATE stories SET ${initial} WHERE id = 'a'`).run();
  const before = await rows('SELECT * FROM stories ORDER BY id');
  expect(await applyAction(db, { ...pin, kind }, now)).toEqual({ ok: true });
  expect(await rows('SELECT * FROM stories ORDER BY id')).toEqual([{ ...before[0], [column]: expected }, before[1]]);
  expect(await rows('SELECT * FROM admin_actions')).toEqual([
    { id: pin.id, at: now, action: kind, story_id: 'a', survivor_id: null, moved_items: null },
  ]);
});

it('accepts simultaneous submissions of the same form once and leaves a later unpin in place', async () => {
  expect(await Promise.all([applyAction(db, pin, now), applyAction(db, pin, now)]))
    .toEqual([{ ok: true }, { ok: true }]);
  expect(await rows('SELECT id FROM admin_actions')).toEqual([{ id: pin.id }]);
  expect(await applyAction(db, { ...pin, id: merge.id, kind: 'unpin' }, now + 1)).toEqual({ ok: true });
  const before = await snapshot();
  expect(await applyAction(db, pin, now)).toEqual({ ok: true });
  expect(await snapshot()).toBe(before);
  expect(await rows("SELECT pinned FROM stories WHERE id = 'a'")).toEqual([{ pinned: 0 }]);
});

it('logs a new form that repeats the same Pin', async () => {
  expect(await applyAction(db, pin, now)).toEqual({ ok: true });
  expect(await applyAction(db, { ...pin, id: merge.id }, now)).toEqual({ ok: true });
  expect(await rows('SELECT id FROM admin_actions ORDER BY id')).toEqual([{ id: merge.id }, { id: pin.id }]);
});

it('refuses an id reused for another action, Story or survivor', async () => {
  expect(await applyAction(db, pin, now)).toEqual({ ok: true });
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
    { ...before[1], last_activity_at: now - 1, pinned: 1, previous_story_id: 'older' },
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
