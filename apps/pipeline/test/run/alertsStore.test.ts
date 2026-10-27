import { isValid } from 'ulid';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { closeExpiredCaps, listPending, markSent, openAlert, resolveAlert } from '../../src/store/alerts.js';
import type { AlertMessage } from '../../src/ports/alerter.js';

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
