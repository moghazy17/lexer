import { pipelineStallCheck } from '../domain/health.js';
import { periodFor } from '../domain/budget.js';
import type { Env } from '../env.js';
import { DiscordAlerter, type Alerter } from '../ports/alerter.js';
import { closeExpiredCaps, openAlert, readOpenAlert } from '../store/alerts.js';
import { expireStaleRuns, watchdogLastRun, earliestRunStart } from '../store/runs.js';
import { flushAlerts } from './stages/alert.js';

export async function watchdog(env: Env, options: { clock?: () => number; alerter?: Alerter } = {}): Promise<void> {
  const now = (options.clock ?? Date.now)();
  await expireStaleRuns(env.DB, now);
  const { last, firstTick } = await watchdogLastRun(env.DB, now);
  await closeExpiredCaps(env.DB, periodFor('haiku', now), now);
  const earliest = last ? null : await earliestRunStart(env.DB);
  const lastActivityAt = last?.finished_at ?? earliest?.started_at ?? firstTick;
  const openStall = await readOpenAlert(env.DB, 'pipeline_stalled', 'pipeline');
  const { alert } = pipelineStallCheck(lastActivityAt, openStall !== null, now, openStall?.opened_at);
  if (alert?.kind === 'pipeline_recovered' && last) await openAlert(env.DB, { ...alert, runId: last.id });
  else if (alert?.kind === 'pipeline_stalled') await openAlert(env.DB, alert);
  await flushAlerts(env, now, options.alerter ?? new DiscordAlerter(env.ADMIN_ALERT_WEBHOOK));
}
