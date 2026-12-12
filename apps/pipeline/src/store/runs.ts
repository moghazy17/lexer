export const RUN_LEASE_MS = 20 * 60_000;
const SLOT_MS = 3 * 60 * 60_000;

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

export async function acquireRun(db: D1Database, scheduledTime: number, now: number, configVersion: string): Promise<RunLease | null> {
  const scheduledFor = Math.floor(scheduledTime / SLOT_MS) * SLOT_MS;
  const runId = new Date(scheduledFor).toISOString().slice(0, 13);
  const leaseUntil = now + RUN_LEASE_MS;
  // Expired rows retain their checkpoints; only an unexpired lease blocks acquisition.
  const result = await db.prepare(`INSERT INTO runs
    (id, scheduled_for, started_at, status, lease_until, config_version)
    SELECT ?, ?, ?, 'running', ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM runs WHERE status = 'running' AND lease_until > ?)
    ON CONFLICT(id) DO UPDATE SET status = 'running', lease_until = excluded.lease_until,
      finished_at = NULL, config_version = excluded.config_version
    WHERE runs.status != 'completed'`)
    .bind(runId, scheduledFor, now, leaseUntil, configVersion, now).run();
  if (result.meta.changes !== 1) return null;
  const row = await db.prepare('SELECT stage, stats FROM runs WHERE id = ?')
    .bind(runId).first<{ stage: RunStage | null; stats: string }>();
  if (!row) throw new Error(`acquired run missing: ${runId}`);
  return { runId, leaseUntil, stage: row.stage, stats: JSON.parse(row.stats) as RunStats };
}

export async function checkpointRun(db: D1Database, lease: RunLease, stage: RunStage, now: number): Promise<void> {
  const result = await db.prepare(`UPDATE runs SET stage = ?, stats = ?
    WHERE id = ? AND status = 'running' AND lease_until = ? AND lease_until > ?`)
    .bind(stage, JSON.stringify(lease.stats), lease.runId, lease.leaseUntil, now).run();
  if (result.meta.changes !== 1) throw new Error(`run lease lost: ${lease.runId}`);
}

export async function finishRun(db: D1Database, lease: RunLease, status: 'completed' | 'failed', now: number): Promise<void> {
  const result = await db.prepare(`UPDATE runs SET status = ?, finished_at = ?, lease_until = 0, stats = ?
    WHERE id = ? AND status = 'running' AND lease_until = ? AND (? = 'failed' OR lease_until > ?)`)
    .bind(status, now, JSON.stringify(lease.stats), lease.runId, lease.leaseUntil, status, now).run();
  if (result.meta.changes !== 1 && status === 'completed') throw new Error(`run lease lost: ${lease.runId}`);
}

export async function readMatchCheckpoint(db: D1Database, runId: string) {
  return db.prepare('SELECT stage, stats, started_at FROM runs WHERE id = ?')
    .bind(runId).first<{ stage: string | null; stats: string; started_at: number }>();
}

export async function readPublishedCount(db: D1Database, runId: string) {
  return db.prepare("SELECT json_extract(stats, '$.storiesPublished') AS published FROM runs WHERE id = ?")
    .bind(runId).first<{ published: number | null }>();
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
  await db.prepare(`UPDATE runs
    SET status = 'failed', finished_at = ?, lease_until = 0,
        stats = json_set(stats, '$.error', 'lease expired at ' || COALESCE(stage, 'start'))
    WHERE status = 'running' AND lease_until <= ?`)
    .bind(now, now).run();
}
