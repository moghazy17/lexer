import { applyD1Migrations } from 'cloudflare:test';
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
