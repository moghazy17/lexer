import { nextSourceHealth, paidSourceEmptyAlert, relevanceCheckAlert, type SourceHealth } from '../../domain/health.js';
import { redactSecrets } from '../../domain/redact.js';
import type { Env } from '../../env.js';
import { knownSecrets } from '../secrets.js';
import { periodFor } from '../../domain/budget.js';
import { DiscordAlerter, type Alerter } from '../../ports/alerter.js';
import { alertStatements, closeExpiredCaps, hasOpenAlert, listPending, markSent, sourceHealthStatement, readHealthApplied, listRunSourceHealth, listRecentRelevanceRuns, healthAppliedStatement, type SourceHealthRow } from '../../store/alerts.js';
import type { RunContext } from '../runPipeline.js';

// Delivery errors leave the durable outbox pending and must never fail a run.
export async function flushAlerts(env: Env, now: number, alerter: Alerter): Promise<void> {
  const pending = await listPending(env.DB);
  if (pending.length === 0) return;
  try {
    // A partial multi-message failure may resend already delivered lines on retry in v1.
    await alerter.send(pending.map(({ alert }) => alert));
  } catch (error) {
    console.error('Admin alert delivery failed:', redactSecrets(String(error), knownSecrets(env, true)));
    return;
  }
  await markSent(env.DB, pending.map(({ id }) => id), now);
}

function sourceStatements(ctx: RunContext, row: SourceHealthRow): D1PreparedStatement[] {
  const previous: SourceHealth = {
    sourceId: row.id, sourceName: row.name, consecutiveFailures: row.consecutive_failures, alertOpen: row.alert_open === 1,
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
    ...(row.last_success_at === null ? {} : { lastSuccessAt: row.last_success_at }),
  };
  const outcome = row.status === 'ok' ? { ok: true } as const : row.status === 'failed'
    ? { ok: false, error: row.error ?? 'Source failed' } as const : { skipped: 'cap' } as const;
  const { health, alert } = nextSourceHealth(previous, outcome, ctx.cfg, ctx.now, knownSecrets(ctx.env, true));
  return [sourceHealthStatement(ctx.db, health, row.id),
  ...(alert && 'sourceName' in alert ? alertStatements(ctx.db, alert) : [])];
}

async function relevanceAlertStatements(ctx: RunContext): Promise<D1PreparedStatement[]> {
  const recent = (await listRecentRelevanceRuns(ctx.db)).results;
  // The current run is newest when it asked; a run that asked nothing must not open or close the alert.
  if (recent[0]?.id !== ctx.runId) return [];
  const { alert } = relevanceCheckAlert(recent, await hasOpenAlert(ctx.db, 'relevance_unavailable', 'haiku'), ctx.now);
  return alert ? alertStatements(ctx.db, alert) : [];
}

async function updateHealth(ctx: RunContext): Promise<void> {
  const applied = await readHealthApplied(ctx.db, ctx.runId);
  if (applied?.applied === 1) { ctx.stats.alertHealthApplied = 1; return; }
  const rows = await listRunSourceHealth(ctx.db, ctx.runId);
  const statements = rows.results.flatMap((row) => sourceStatements(ctx, row));
  if (await hasOpenAlert(ctx.db, 'pipeline_stalled', 'pipeline')) statements.push(...alertStatements(ctx.db, {
    kind: 'pipeline_recovered', subject: 'pipeline', openedAt: ctx.now, lastCompletedAt: ctx.now, runId: ctx.runId,
  }));
  const spentBySource = ctx.stats.paidSpend && typeof ctx.stats.paidSpend === 'object' && !Array.isArray(ctx.stats.paidSpend)
    ? ctx.stats.paidSpend as Record<string, number> : {};
  for (const row of rows.results) {
    if (row.kind !== 'x') continue;
    const alert = paidSourceEmptyAlert({
      sourceId: row.id, sourceName: row.name, spentUsd: spentBySource[row.id] ?? 0, newItems: row.new_items,
      skipped: row.status === 'skipped_cap', runId: ctx.runId, now: ctx.now,
    });
    if (alert) statements.push(...alertStatements(ctx.db, alert));
  }
  statements.push(...await relevanceAlertStatements(ctx));
  statements.push(healthAppliedStatement(ctx.db, ctx.runId));
  await ctx.db.batch(statements);
  ctx.stats.alertHealthApplied = 1;
}

export async function alertStage(ctx: RunContext, options: { alerter?: Alerter } = {}): Promise<void> {
  await closeExpiredCaps(ctx.db, periodFor('haiku', ctx.now), ctx.now);
  await updateHealth(ctx);
  await flushAlerts(ctx.env, ctx.now, options.alerter ?? new DiscordAlerter(ctx.env.ADMIN_ALERT_WEBHOOK, ctx.http.fetch.bind(ctx.http)));
}
