import { ulid } from 'ulid';
import type { AlertMessage } from '../ports/alerter.js';

export interface PendingAlert { readonly id: string; readonly alert: AlertMessage }

const recoveryCloses: Partial<Record<AlertMessage['kind'], AlertMessage['kind']>> = {
  source_recovered: 'source_failing',
  pipeline_recovered: 'pipeline_stalled',
  relevance_recovered: 'relevance_unavailable',
};

export async function openAlert(db: D1Database, alert: AlertMessage): Promise<void> {
  await db.batch(alertStatements(db, alert));
}

export function alertStatements(db: D1Database, alert: AlertMessage): D1PreparedStatement[] {
  const openKind = recoveryCloses[alert.kind];
  const resolvedAt = openKind !== undefined || alert.kind === 'run_failed' || alert.kind === 'paid_source_empty'
    ? alert.openedAt : null;
  const statements: D1PreparedStatement[] = [];
  if (alert.kind === 'pipeline_stalled') statements.push(db.prepare('UPDATE alerts SET resolved_at = ? WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
    .bind(alert.openedAt, 'pipeline_stalled', alert.subject));
  if (openKind !== undefined) {
    statements.push(db.prepare('UPDATE alerts SET resolved_at = ? WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
      .bind(alert.openedAt, openKind, alert.subject));
  }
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
  return (await readOpenAlert(db, kind, subject)) !== null;
}

export async function readOpenAlert(db: D1Database, kind: AlertMessage['kind'], subject: string): Promise<{ opened_at: number } | null> {
  return db.prepare('SELECT opened_at FROM alerts WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
    .bind(kind, subject).first<{ opened_at: number }>();
}

export async function closeExpiredCaps(db: D1Database, period: string, now: number): Promise<void> {
  const rows = await db.prepare("SELECT id, payload FROM alerts WHERE kind = 'cap_reached' AND resolved_at IS NULL").all<{ id: string; payload: string }>();
  const expired = rows.results.filter(({ payload }) => (JSON.parse(payload) as Extract<AlertMessage, { kind: 'cap_reached' }>).period < period);
  if (expired.length) await db.batch(expired.map(({ id }) => db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').bind(now, id)));
}

export interface SourceHealthRow {
  id: string; kind: string; name: string; consecutive_failures: number; alert_open: number;
  last_error: string | null; last_success_at: number | null;
  status: 'ok' | 'failed' | 'skipped_cap'; error: string | null; new_items: number;
}

export function sourceHealthStatement(db: D1Database, health: import('../domain/health.js').SourceHealth, id: string): D1PreparedStatement {
  return db.prepare('UPDATE sources SET consecutive_failures = ?, alert_open = ?, last_error = ?, last_success_at = ? WHERE id = ?')
    .bind(health.consecutiveFailures, Number(health.alertOpen), health.lastError ?? null, health.lastSuccessAt ?? null, id);
}

export async function listRecentRelevanceRuns(db: D1Database) {
  return db.prepare(`SELECT json_extract(stats, '$.relevance.asked') AS asked,
    json_extract(stats, '$.relevance.answered') AS answered, EXISTS (SELECT 1 FROM alerts
      WHERE kind = 'relevance_unavailable' AND subject = 'haiku' AND resolved_at IS NULL) AS alertOpen FROM runs
    WHERE json_extract(stats, '$.relevance.asked') > 0 ORDER BY scheduled_for DESC LIMIT 3`)
    .all<{ asked: number; answered: number; alertOpen: number }>();
}

export async function readHealthApplied(db: D1Database, runId: string) {
  return db.prepare("SELECT json_extract(stats, '$.alertHealthApplied') AS applied FROM runs WHERE id = ?")
    .bind(runId).first<{ applied: number | null }>();
}

export async function listRunSourceHealth(db: D1Database, runId: string) {
  return db.prepare(`SELECT s.*, r.status, r.error, r.new_items FROM sources s
    JOIN run_sources r ON r.source_id = s.id WHERE r.run_id = ?`).bind(runId).all<SourceHealthRow>();
}

export function healthAppliedStatement(db: D1Database, runId: string): D1PreparedStatement {
  return db.prepare("UPDATE runs SET stats = json_set(stats, '$.alertHealthApplied', 1) WHERE id = ?").bind(runId);
}
