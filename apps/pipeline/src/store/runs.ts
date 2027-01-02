import { ulid } from 'ulid';
import { runFailedAlert } from '../domain/health.js';
import { MIN_RUN_GAP_MS, MINUTE_MS, RUN_SLOT_MS } from '../domain/runTiming.js';
import type { AlertMessage } from '../ports/alerter.js';

export const RUN_LEASE_MS = 20 * 60_000;

export const RUN_STAGES = ['fetched', 'embedded', 'matched', 'scored', 'maintained', 'summarized', 'alerted'] as const;
export type RunStage = typeof RUN_STAGES[number];
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type RunStats = Record<string, JsonValue>;

export interface RunLease {
  runId: string;
  leaseUntil: number;
  stage: RunStage | null;
  stats: RunStats;
}

export type RunTrigger = { scheduledTime: number; kind?: 'scheduled' | 'manual' };

export function readRunRequest(db: D1Database): Promise<{ last_started_at: number | null } | null> {
  return db.prepare(`SELECT (SELECT MAX(started_at) FROM runs) AS last_started_at
    FROM watchdog_state WHERE id = 1 AND run_requested_at IS NOT NULL`).first();
}

export async function acquireRun(db: D1Database, trigger: RunTrigger, now: number, configVersion: string): Promise<RunLease | null> {
  const manual = trigger.kind === 'manual';
  const interval = manual ? MINUTE_MS : RUN_SLOT_MS;
  const scheduledFor = Math.floor(trigger.scheduledTime / interval) * interval;
  const runId = new Date(scheduledFor).toISOString().slice(0, manual ? 16 : 13);
  const leaseUntil = now + RUN_LEASE_MS;
  // Recheck the request and recent starts under the same transaction as acquisition.
  const requestGuard = manual ? `AND EXISTS (SELECT 1 FROM watchdog_state WHERE id = 1 AND run_requested_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM runs WHERE started_at > ?)` : '';
  const onConflict = manual ? 'DO NOTHING' : `DO UPDATE SET status = 'running', lease_until = excluded.lease_until,
    finished_at = NULL, config_version = excluded.config_version
    WHERE runs.status != 'completed'`;
  const acquire = db.prepare(`INSERT INTO runs
    (id, scheduled_for, started_at, status, lease_until, config_version)
    SELECT ?, ?, ?, 'running', ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM runs WHERE status = 'running' AND lease_until > ?)
    ${requestGuard}
    ON CONFLICT(id) ${onConflict}
    RETURNING stage, stats`)
    .bind(runId, scheduledFor, now, leaseUntil, configVersion, now, ...(manual ? [now - MIN_RUN_GAP_MS] : []));
  // changes() refers to the acquisition immediately before this update in the batch.
  const [result] = await db.batch<{ stage: RunStage | null; stats: string }>([
    acquire,
    db.prepare('UPDATE watchdog_state SET run_requested_at = NULL WHERE id = 1 AND run_requested_at IS NOT NULL AND changes() = 1'),
  ]);
  const row = result!.results[0];
  if (!row) return null;
  return { runId, leaseUntil, stage: row.stage, stats: JSON.parse(row.stats) as RunStats };
}

export async function checkpointRun(db: D1Database, lease: RunLease, stage: RunStage, now: number): Promise<void> {
  const result = await db.prepare(`UPDATE runs SET stage = ?1,
    stats = CASE WHEN ?1 = 'summarized' THEN json_remove(?2, '$.summaryProgress') ELSE ?2 END
    WHERE id = ?3 AND status = 'running' AND lease_until = ?4 AND lease_until > ?5`)
    .bind(stage, JSON.stringify(lease.stats), lease.runId, lease.leaseUntil, now).run();
  if (result.meta.changes !== 1) throw new Error(`run lease lost: ${lease.runId}`);
  if (stage === 'summarized') delete lease.stats.summaryProgress;
}

export async function finishRun(db: D1Database, lease: RunLease, now: number): Promise<void> {
  const result = await db.prepare(`UPDATE runs SET status = 'completed', finished_at = ?, lease_until = 0, stats = ?
    WHERE id = ? AND status = 'running' AND lease_until = ? AND lease_until > ?`)
    .bind(now, JSON.stringify(lease.stats), lease.runId, lease.leaseUntil, now).run();
  if (result.meta.changes !== 1) throw new Error(`run lease lost: ${lease.runId}`);
}

function failOwnedRunStatements(db: D1Database, lease: RunLease, now: number, alert: AlertMessage): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, payload)
      SELECT ?, ?, ?, ?, ?, ? FROM runs WHERE id = ? AND status = 'running' AND lease_until = ?
      ON CONFLICT DO NOTHING`)
      .bind(ulid(), alert.kind, alert.subject, alert.openedAt, alert.openedAt, JSON.stringify(alert), lease.runId, lease.leaseUntil),
    db.prepare(`UPDATE runs SET status = 'failed', finished_at = ?, lease_until = 0, stats = ?
      WHERE id = ? AND status = 'running' AND lease_until = ?`)
      .bind(now, JSON.stringify(lease.stats), lease.runId, lease.leaseUntil),
  ];
}

function failExpiredRunStatements(db: D1Database, runId: string, stats: string, now: number, alert: AlertMessage): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, payload)
      SELECT ?, ?, ?, ?, ?, ? FROM runs WHERE id = ? AND status = 'running' AND lease_until <= ?
      ON CONFLICT DO NOTHING`)
      .bind(ulid(), alert.kind, alert.subject, alert.openedAt, alert.openedAt, JSON.stringify(alert), runId, now),
    db.prepare(`UPDATE runs SET status = 'failed', finished_at = ?, lease_until = 0, stats = ?
      WHERE id = ? AND status = 'running' AND lease_until <= ?`)
      .bind(now, stats, runId, now),
  ];
}

export async function failRun(db: D1Database, lease: RunLease, now: number, alert: AlertMessage): Promise<boolean> {
  const results = await db.batch(failOwnedRunStatements(db, lease, now, alert));
  return results[1]!.meta.changes === 1;
}

export async function readMatchCheckpoint(db: D1Database, runId: string) {
  return db.prepare('SELECT stage, stats, started_at FROM runs WHERE id = ?')
    .bind(runId).first<{ stage: string | null; stats: string; started_at: number }>();
}

export async function watchdogLastRun(db: D1Database, now: number) {
  await db.prepare('INSERT INTO watchdog_state (id, first_tick_at) VALUES (1, ?) ON CONFLICT DO NOTHING').bind(now).run();
  const firstTick = await db.prepare('SELECT first_tick_at FROM watchdog_state WHERE id = 1').first<{ first_tick_at: number }>();
  const last = await db.prepare("SELECT id, finished_at FROM runs WHERE status = 'completed' ORDER BY finished_at DESC LIMIT 1")
    .first<{ id: string; finished_at: number }>();
  return { last, firstTick: firstTick!.first_tick_at };
}

export async function earliestRunStart(db: D1Database) {
  return db.prepare('SELECT started_at FROM runs ORDER BY started_at LIMIT 1').first<{ started_at: number }>();
}

export async function expireStaleRuns(db: D1Database, now: number): Promise<void> {
  const stale = await db.prepare(`SELECT id, stage, stats FROM runs WHERE status = 'running' AND lease_until <= ? ORDER BY id`)
    .bind(now).all<{ id: string; stage: string | null; stats: string }>();
  for (const run of stale.results) {
    const stage = run.stage ?? 'start';
    const error = `lease expired at ${stage}`;
    const stats = JSON.stringify({ ...JSON.parse(run.stats) as Record<string, unknown>, error });
    await db.batch(failExpiredRunStatements(db, run.id, stats, now, runFailedAlert(run.id, stage, error, now, [])));
  }
}
