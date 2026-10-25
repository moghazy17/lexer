import { ulid } from 'ulid';
import type { AlertMessage } from '../ports/alerter.js';

export interface PendingAlert { readonly id: string; readonly alert: AlertMessage }

export async function openAlert(db: D1Database, alert: AlertMessage): Promise<void> {
  await db.batch(alertStatements(db, alert));
}

export function alertStatements(db: D1Database, alert: AlertMessage): D1PreparedStatement[] {
  const resolvedAt = alert.kind === 'source_recovered' || alert.kind === 'pipeline_recovered' ? alert.openedAt : null;
  const statements: D1PreparedStatement[] = [];
  if (resolvedAt !== null) statements.push(db.prepare('UPDATE alerts SET resolved_at = ? WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
    .bind(resolvedAt, alert.kind === 'source_recovered' ? 'source_failing' : 'pipeline_stalled', alert.subject));
  statements.push(db.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, payload) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING`).bind(ulid(), alert.kind, alert.subject, alert.openedAt, resolvedAt, JSON.stringify(alert)));
  return statements;
}

export async function resolveAlert(db: D1Database, kind: AlertMessage['kind'], subject: string, now: number): Promise<void> {
  await db.prepare('UPDATE alerts SET resolved_at = ? WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
    .bind(now, kind, subject).run();
}

export async function listPending(db: D1Database): Promise<PendingAlert[]> {
  const rows = await db.prepare('SELECT id, payload FROM alerts WHERE sent_at IS NULL ORDER BY opened_at, rowid').all<{ id: string; payload: string }>();
  return rows.results.map(({ id, payload }) => ({ id, alert: JSON.parse(payload) as AlertMessage }));
}

export async function markSent(db: D1Database, ids: readonly string[], now: number): Promise<void> {
  if (ids.length === 0) return;
  await db.batch(ids.map((id) => db.prepare('UPDATE alerts SET sent_at = ? WHERE id = ? AND sent_at IS NULL').bind(now, id)));
}

export async function hasOpenAlert(db: D1Database, kind: AlertMessage['kind'], subject: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 FROM alerts WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
    .bind(kind, subject).first()) !== null;
}

export async function closeExpiredCaps(db: D1Database, period: string, now: number): Promise<void> {
  const rows = await db.prepare("SELECT id, payload FROM alerts WHERE kind = 'cap_reached' AND resolved_at IS NULL").all<{ id: string; payload: string }>();
  const expired = rows.results.filter(({ payload }) => (JSON.parse(payload) as Extract<AlertMessage, { kind: 'cap_reached' }>).period < period);
  if (expired.length) await db.batch(expired.map(({ id }) => db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').bind(now, id)));
}
