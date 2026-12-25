import { isValid } from 'ulid';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { closeExpiredCaps, listPending, markSent, openAlert, resolveAlert } from '../../src/store/alerts.js';
import type { AlertMessage } from '../../src/ports/alerter.js';
import migration0005 from '../../migrations/0005_alert_kinds.sql?raw';

beforeEach(async () => { await env.DB.prepare('DELETE FROM alerts').run(); });

const failing: AlertMessage = { kind: 'source_failing', subject: 'hn', openedAt: 1, sourceName: 'HN', lastError: 'timeout', lastSuccessAt: undefined, failedRuns: 3 };

it('deduplicates open alerts, retains payloads and queues resolved recovery notices', async () => {
  await openAlert(env.DB, failing);
  await openAlert(env.DB, { ...failing, openedAt: 2 });
  const pending = await listPending(env.DB);
  expect(pending.map((row) => row.alert)).toEqual([failing]);
  const stored = await env.DB.prepare('SELECT id, payload FROM alerts').first<{ id: string; payload: string }>();
  expect(isValid(stored?.id ?? '')).toBe(true);
  expect(JSON.parse(stored?.payload ?? '{}')).toEqual(JSON.parse(JSON.stringify(failing)));
  expect(pending[0]?.id).toBe(stored?.id);
  await markSent(env.DB, pending.map((row) => row.id), 3);
  expect(await env.DB.prepare('SELECT sent_at FROM alerts WHERE id = ?').bind(stored?.id).first()).toEqual({ sent_at: 3 });
  expect(await listPending(env.DB)).toEqual([]);
  await resolveAlert(env.DB, 'source_failing', 'hn', 4);
  const recovery: AlertMessage = { kind: 'source_recovered', subject: 'hn', openedAt: 4, sourceName: 'HN', failedRuns: 3 };
  await openAlert(env.DB, recovery);
  await openAlert(env.DB, { ...failing, openedAt: 5 });
  expect((await listPending(env.DB)).map((row) => row.alert)).toEqual([recovery, { ...failing, openedAt: 5 }]);
  const row = await env.DB.prepare("SELECT resolved_at FROM alerts WHERE kind = 'source_recovered'").first<{ resolved_at: number }>();
  expect(row?.resolved_at).toBe(4);
});

it('closes previous monthly caps silently while keeping current caps open', async () => {
  await openAlert(env.DB, { kind: 'cap_reached', subject: 'x', openedAt: 1, service: 'x', cap: 5, period: '2026-09' });
  await closeExpiredCaps(env.DB, '2026-10', 2);
  await openAlert(env.DB, { kind: 'cap_reached', subject: 'x', openedAt: 3, service: 'x', cap: 5, period: '2026-10' });
  await closeExpiredCaps(env.DB, '2026-10', 4);
  const rows = await env.DB.prepare("SELECT resolved_at FROM alerts ORDER BY opened_at").all<{ resolved_at: number | null }>();
  expect(rows.results).toEqual([{ resolved_at: 2 }, { resolved_at: null }]);
  expect(await listPending(env.DB)).toHaveLength(2);
});

it('migration 0005 keeps existing alert rows, payload and the open-alert unique index', async () => {
  await env.DB.prepare('DROP INDEX IF EXISTS alerts_open_idx').run();
  await env.DB.prepare('DROP TABLE alerts').run();
  await env.DB.prepare(`CREATE TABLE alerts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('source_failing', 'source_recovered', 'pipeline_stalled', 'pipeline_recovered', 'cap_reached')),
    subject TEXT NOT NULL, opened_at INTEGER NOT NULL, resolved_at INTEGER, sent_at INTEGER,
    payload TEXT NOT NULL DEFAULT '{}'
  )`).run();
  await env.DB.prepare('CREATE UNIQUE INDEX alerts_open_idx ON alerts (kind, subject) WHERE resolved_at IS NULL').run();
  await env.DB.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, sent_at, payload)
    VALUES ('keep-me', 'source_failing', 'hn', 1, NULL, 2, ?)`).bind(JSON.stringify(failing)).run();
  for (const statement of migration0005.split(';').map(part => part.trim()).filter(Boolean)) {
    await env.DB.prepare(statement).run();
  }
  expect(await env.DB.prepare('SELECT id, kind, subject, opened_at, sent_at, payload FROM alerts WHERE id = ?').bind('keep-me').first())
    .toEqual({ id: 'keep-me', kind: 'source_failing', subject: 'hn', opened_at: 1, sent_at: 2, payload: JSON.stringify(failing) });
  await env.DB.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, payload) VALUES ('new-kind', 'run_failed', '2026-10-25T09', 3, '{}')`).run();
  await expect(env.DB.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, payload) VALUES ('dup', 'source_failing', 'hn', 4, '{}')`).run())
    .rejects.toThrow();
});
