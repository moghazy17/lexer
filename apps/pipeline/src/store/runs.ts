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
