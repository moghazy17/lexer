import { watchdog as checkHealth } from '../domain/health.js';
import type { Env } from '../env.js';
import { DiscordAlerter, type Alerter } from '../ports/alerter.js';
import { closeExpiredCaps, hasOpenAlert, openAlert } from '../store/alerts.js';
import { flushAlerts } from './stages/alert.js';

export async function watchdog(env: Env, options: { clock?: () => number; alerter?: Alerter } = {}): Promise<void> {
  const now = (options.clock ?? Date.now)();
  await env.DB.prepare('INSERT INTO watchdog_state (id, first_tick_at) VALUES (1, ?) ON CONFLICT DO NOTHING')
    .bind(now).run();
  const firstTick = await env.DB.prepare('SELECT first_tick_at FROM watchdog_state WHERE id = 1').first<{ first_tick_at: number }>();
  const last = await env.DB.prepare("SELECT id, finished_at FROM runs WHERE status = 'completed' ORDER BY finished_at DESC LIMIT 1")
    .first<{ id: string; finished_at: number }>();
  await closeExpiredCaps(env.DB, new Date(now).toISOString().slice(0, 7), now);
  const earliest = last ? null : await env.DB.prepare('SELECT started_at FROM runs ORDER BY started_at LIMIT 1')
    .first<{ started_at: number }>();
  const lastActivityAt = last?.finished_at ?? earliest?.started_at ?? firstTick!.first_tick_at;
  const { alert } = checkHealth(lastActivityAt, await hasOpenAlert(env.DB, 'pipeline_stalled', 'pipeline'), now);
  if (alert?.kind === 'pipeline_recovered' && last) await openAlert(env.DB, { ...alert, runId: last.id });
  else if (alert?.kind === 'pipeline_stalled') await openAlert(env.DB, alert);
  await flushAlerts(env, now, options.alerter ?? new DiscordAlerter(env.ADMIN_ALERT_WEBHOOK));
}
