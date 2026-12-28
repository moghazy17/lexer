import { budgetCap, periodFor } from '../domain/budget.js';
import { alertStatements, closeExpiredCaps } from '../store/alerts.js';
import { markCapAlertedStatement, readLedger } from '../store/spend.js';
import type { RunContext } from './runPipeline.js';

export async function queueCapAlert(ctx: RunContext, service: 'haiku' | 'x'): Promise<void> {
  const period = periodFor(service, ctx.now);
  const cap = budgetCap(service, ctx.cfg);
  await closeExpiredCaps(ctx.db, period, ctx.now);
  await ctx.db.batch([
    ...alertStatements(ctx.db, { kind: 'cap_reached', subject: service, service, cap, period, openedAt: ctx.now }),
    markCapAlertedStatement(ctx.db, { period, service, cap }),
  ]);
}

export async function queueHaikuCapAlert(ctx: RunContext): Promise<void> {
  const ledger = await readLedger(ctx.db, periodFor('haiku', ctx.now));
  if (!ledger.some(row => row.service === 'haiku' && row.capAlerted)) await queueCapAlert(ctx, 'haiku');
}

export async function recordSpendStats(ctx: RunContext): Promise<void> {
  const ledger = await readLedger(ctx.db, periodFor('haiku', ctx.now), periodFor('workers_ai', ctx.now));
  ctx.stats.spend = Object.fromEntries((['haiku', 'x', 'workers_ai'] as const)
    .map(service => [service, ledger.find(row => row.service === service)?.spent ?? 0]));
}
