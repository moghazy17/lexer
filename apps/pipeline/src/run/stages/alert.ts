import { nextSourceHealth, type SourceHealth } from '../../domain/health.js';
import { redactSecrets } from '../../domain/redact.js';
import type { Env } from '../../index.js';
import { DiscordAlerter, type Alerter } from '../../ports/alerter.js';
import { alertStatements, closeExpiredCaps, hasOpenAlert, listPending, markSent } from '../../store/alerts.js';
import type { RunContext } from '../runPipeline.js';

export function knownSecrets(env: Env): string[] {
  return [env.AI_GATEWAY_TOKEN, env.ANTHROPIC_API_KEY, env.X_BEARER, env.GITHUB_TOKEN, env.HF_TOKEN, env.ADMIN_ALERT_WEBHOOK]
    .filter((secret): secret is string => secret !== undefined);
}

// Delivery errors leave the durable outbox pending and must never fail a run.
export async function flushAlerts(env: Env, now: number, alerter: Alerter): Promise<void> {
  const pending = await listPending(env.DB);
  if (pending.length === 0) return;
  try {
    // A partial multi-message failure may resend already delivered lines on retry in v1.
    await alerter.send(pending.map(({ alert }) => alert));
  } catch (error) {
    console.error('Admin alert delivery failed:', redactSecrets(String(error), knownSecrets(env)));
    return;
  }
  await markSent(env.DB, pending.map(({ id }) => id), now);
}

interface SourceRow {
  id: string; name: string; consecutive_failures: number; alert_open: number;
  last_error: string | null; last_success_at: number | null;
  status: 'ok' | 'failed' | 'skipped_cap'; error: string | null;
}

function sourceStatements(ctx: RunContext, row: SourceRow): D1PreparedStatement[] {
  const previous: SourceHealth = {
    sourceId: row.id, sourceName: row.name, consecutiveFailures: row.consecutive_failures, alertOpen: row.alert_open === 1,
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
    ...(row.last_success_at === null ? {} : { lastSuccessAt: row.last_success_at }),
  };
  const outcome = row.status === 'ok' ? { ok: true } as const : row.status === 'failed'
    ? { ok: false, error: row.error ?? 'Source failed' } as const : { skipped: 'cap' } as const;
  const { health, alert } = nextSourceHealth(previous, outcome, ctx.cfg, ctx.now, knownSecrets(ctx.env));
  return [ctx.db.prepare('UPDATE sources SET consecutive_failures = ?, alert_open = ?, last_error = ?, last_success_at = ? WHERE id = ?')
    .bind(health.consecutiveFailures, Number(health.alertOpen), health.lastError ?? null, health.lastSuccessAt ?? null, row.id),
  ...(alert && 'sourceName' in alert ? alertStatements(ctx.db, alert) : [])];
}

async function updateHealth(ctx: RunContext): Promise<void> {
  const applied = await ctx.db.prepare("SELECT json_extract(stats, '$.alertHealthApplied') AS applied FROM runs WHERE id = ?")
    .bind(ctx.runId).first<{ applied: number | null }>();
  if (applied?.applied === 1) { ctx.stats.alertHealthApplied = 1; return; }
  const rows = await ctx.db.prepare(`SELECT s.*, r.status, r.error FROM sources s
    JOIN run_sources r ON r.source_id = s.id WHERE r.run_id = ?`).bind(ctx.runId).all<SourceRow>();
  const statements = rows.results.flatMap((row) => sourceStatements(ctx, row));
  if (await hasOpenAlert(ctx.db, 'pipeline_stalled', 'pipeline')) statements.push(...alertStatements(ctx.db, {
    kind: 'pipeline_recovered', subject: 'pipeline', openedAt: ctx.now, lastCompletedAt: ctx.now, runId: ctx.runId,
  }));
  statements.push(ctx.db.prepare("UPDATE runs SET stats = json_set(stats, '$.alertHealthApplied', 1) WHERE id = ?").bind(ctx.runId));
  await ctx.db.batch(statements);
  ctx.stats.alertHealthApplied = 1;
}

export async function alertStage(ctx: RunContext, options: { alerter?: Alerter } = {}): Promise<void> {
  await closeExpiredCaps(ctx.db, new Date(ctx.now).toISOString().slice(0, 7), ctx.now);
  await updateHealth(ctx);
  await flushAlerts(ctx.env, ctx.now, options.alerter ?? new DiscordAlerter(ctx.env.ADMIN_ALERT_WEBHOOK, ctx.http.fetch.bind(ctx.http)));
}
