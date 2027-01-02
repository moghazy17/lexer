import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { Db } from '../../src/store/db.js';

describe('Db', () => {
  it('inserts wide rows in parameter-limited batches', async () => {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS db_batch_rows (a INTEGER, b INTEGER, c INTEGER, d INTEGER, e INTEGER, f INTEGER, g INTEGER, h INTEGER, i INTEGER, j INTEGER)').run();
    await env.DB.prepare('DELETE FROM db_batch_rows').run();
    const rows = Array.from({ length: 250 }, (_, index) => Array.from({ length: 10 }, () => index));

    await new Db(env.DB).insertMany('db_batch_rows', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], rows, 'DO NOTHING');

    await expect(env.DB.prepare('SELECT COUNT(*) AS count FROM db_batch_rows').first<{ count: number }>()).resolves.toEqual({ count: 250 });
  });
});

it('upgrades existing Stories and alerts from migration 0007', async () => {
  await reset();
  const db = env.MIGRATION_DB;
  const upgrade = env.TEST_MIGRATIONS.find(migration => migration.name === '0008_relevance_verdict.sql')!;
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter(migration => migration.name < upgrade.name));

  const alerts = [
    { id: 'open-sent', kind: 'source_failing', subject: 'hn', opened_at: 1, resolved_at: null, sent_at: 2, payload: '{"failure":true}' },
    { id: 'resolved-unsent', kind: 'source_failing', subject: 'hn', opened_at: 0, resolved_at: 1, sent_at: null, payload: '{}' },
  ];
  await db.batch([
    db.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN')"),
    db.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('item', 'hn', 'key', 'Example', 1)"),
    db.prepare("INSERT INTO stories (id, created_at, anchor_item_id, last_activity_at, published_at) VALUES ('story', 1, 'item', 1, 2)"),
    db.prepare("UPDATE items SET story_id = 'story' WHERE id = 'item'"),
    ...alerts.map(row => db.prepare('INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, sent_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, row.kind, row.subject, row.opened_at, row.resolved_at, row.sent_at, row.payload)),
  ]);

  await applyD1Migrations(db, [upgrade]);

  expect((await db.prepare('SELECT * FROM alerts ORDER BY id').all()).results).toEqual(alerts);
  expect(await db.prepare(`SELECT stories.published_at, verdict_score, verdict_score_version, verdict_version,
    verdict_at, verdict_stale, verdict_failures, published_by FROM stories JOIN items
    ON items.id = stories.anchor_item_id AND items.story_id = stories.id`).first()).toEqual({
    published_at: 2, verdict_score: null, verdict_score_version: null, verdict_version: null,
    verdict_at: null, verdict_stale: 0, verdict_failures: 0, published_by: null,
  });

  const insertOpen = (id: string, kind: string, subject: string) => db.prepare(
    'INSERT INTO alerts (id, kind, subject, opened_at) VALUES (?, ?, ?, 3)',
  ).bind(id, kind, subject).run();
  await insertOpen('unavailable', 'relevance_unavailable', 'haiku');
  await insertOpen('recovered', 'relevance_recovered', 'haiku');
  await insertOpen('another-subject', 'relevance_unavailable', 'other');
  await expect(insertOpen('unknown', 'unknown', 'haiku')).rejects.toThrow('CHECK constraint failed');
  await expect(insertOpen('duplicate', 'relevance_unavailable', 'haiku')).rejects.toThrow('UNIQUE constraint failed');
  await expect(insertOpen('duplicate-old', 'source_failing', 'hn')).rejects.toThrow('UNIQUE constraint failed');
});

async function seedFindsUpgrade(db: D1Database) {
  const alerts = [
    { id: 'open-sent', kind: 'source_failing', subject: 'hn', opened_at: 1, resolved_at: null, sent_at: 2, payload: '{"failure":true}' },
    { id: 'open-unsent', kind: 'relevance_unavailable', subject: 'haiku', opened_at: 3, resolved_at: null, sent_at: null, payload: '{}' },
    { id: 'resolved-unsent', kind: 'source_failing', subject: 'hn', opened_at: 0, resolved_at: 1, sent_at: null, payload: '{}' },
  ];
  await db.batch([
    db.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'HN')"),
    db.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('item', 'hn', 'key', 'Example', 1)"),
    db.prepare(`INSERT INTO stories (id, created_at, anchor_item_id, last_activity_at, published_at, verdict_score, published_by, summary_failures)
      VALUES ('story', 1, 'item', 1, 2, 72, 'haiku', 1)`),
    db.prepare("UPDATE items SET story_id = 'story' WHERE id = 'item'"),
    ...alerts.map(row => db.prepare('INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, sent_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, row.kind, row.subject, row.opened_at, row.resolved_at, row.sent_at, row.payload)),
  ]);
  return alerts;
}

it.each(['before', 'after'] as const)('upgrades existing Stories and alerts with 0010 applied %s 0009', async order => {
  // Each order needs a fresh migration history because the database persists between cases.
  await reset();
  const db = env.MIGRATION_DB;
  const finds = env.TEST_MIGRATIONS.find(migration => migration.name === '0009_finds_and_summary_attempts.sql')!;
  const webFeed = env.TEST_MIGRATIONS.find(migration => migration.name === '0010_web_feed.sql')!;
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter(migration => migration.name < finds.name));
  const alerts = await seedFindsUpgrade(db);
  const story = db.prepare("SELECT * FROM stories WHERE id = 'story'");
  const oldStory = await story.first();

  const applyWebFeed = async () => {
    await applyD1Migrations(db, [webFeed]);
    await db.prepare("INSERT INTO admin_actions (id, at, action, story_id) VALUES ('action', 3, 'pin', 'story')").run();
  };
  if (order === 'before') await applyWebFeed();
  await applyD1Migrations(db, [finds]);
  if (order === 'after') await applyWebFeed();

  expect(await story.first()).toEqual({
    ...oldStory, verdict_kind: null, verdict_unsafe: 0, safety_signs: null, safety_at: null, selected_at: null, selected_as: null,
    summary_fallback_failures: 0, summary_failure_version: null, summary_failure_sources: '[]',
  });
  expect(await db.prepare("SELECT story_id FROM items WHERE id = 'item'").first()).toEqual({ story_id: 'story' });
  expect(await db.prepare("SELECT * FROM admin_actions WHERE id = 'action'").first()).toEqual({
    id: 'action', at: 3, action: 'pin', story_id: 'story', survivor_id: null, moved_items: null,
  });
  expect((await db.prepare('SELECT * FROM alerts ORDER BY id').all()).results).toEqual(alerts);

  const insertOpen = (id: string, kind: string, subject: string) => db.prepare(
    'INSERT INTO alerts (id, kind, subject, opened_at) VALUES (?, ?, ?, 4)',
  ).bind(id, kind, subject).run();
  await insertOpen('unsafe', 'repo_unsafe', 'story');
  await expect(insertOpen('unknown', 'unknown', 'story')).rejects.toThrow('CHECK constraint failed');
  await expect(insertOpen('duplicate', 'repo_unsafe', 'story')).rejects.toThrow('UNIQUE constraint failed');
  await expect(insertOpen('duplicate-old', 'relevance_unavailable', 'haiku')).rejects.toThrow('UNIQUE constraint failed');
  const updateVerdict = (kind: string) => db.prepare("UPDATE stories SET verdict_kind = ? WHERE id = 'story'").bind(kind).run();
  for (const kind of ['find', 'news', 'neither']) await updateVerdict(kind);
  await expect(updateVerdict('unknown')).rejects.toThrow('CHECK constraint failed');
});
