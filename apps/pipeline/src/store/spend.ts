import { periodFor, type BudgetService, type Ledger } from '../domain/budget.js';
import { alertStatements, closeExpiredCaps } from './alerts.js';
import type { RunContext } from '../run/runPipeline.js';

interface SpendPeriod {
  readonly period: string;
  readonly service: BudgetService;
  readonly cap: number;
}

export async function readLedger(db: D1Database, period: string): Promise<Ledger> {
  const rows = await db.prepare('SELECT period, service, spent, cap, cap_alerted FROM spend WHERE period = ? ORDER BY service')
    .bind(period).all<{ period: string; service: BudgetService; spent: number; cap: number; cap_alerted: number }>();
  return rows.results.map(({ cap_alerted, ...row }) => ({ ...row, capAlerted: cap_alerted === 1 }));
}

export async function addActualCost(db: D1Database, call: SpendPeriod & { readonly cost: number }): Promise<void> {
  await db.prepare(`INSERT INTO spend (period, service, spent, cap) VALUES (?, ?, ?, ?)
    ON CONFLICT (period, service) DO UPDATE SET spent = spend.spent + excluded.spent, cap = excluded.cap`)
    .bind(call.period, call.service, call.cost, call.cap).run();
}

export async function markCapAlerted(db: D1Database, period: SpendPeriod): Promise<void> {
  await db.prepare(`INSERT INTO spend (period, service, cap, cap_alerted) VALUES (?, ?, ?, 1)
    ON CONFLICT (period, service) DO UPDATE SET cap_alerted = 1, cap = excluded.cap`)
    .bind(period.period, period.service, period.cap).run();
}

export async function queueCapAlert(ctx: RunContext, service: 'haiku' | 'x'): Promise<void> {
  const period = periodFor(service, ctx.now);
  const cap = service === 'haiku' ? ctx.cfg.budget.haikuUsd : ctx.cfg.budget.xUsd;
  await closeExpiredCaps(ctx.db, period, ctx.now);
  await ctx.db.batch(alertStatements(ctx.db, { kind: 'cap_reached', subject: service, service, cap, period, openedAt: ctx.now }));
  await markCapAlerted(ctx.db, { period, service, cap });
}

export async function recordSpendStats(ctx: RunContext): Promise<void> {
  const ledger = [...await readLedger(ctx.db, periodFor('haiku', ctx.now)), ...await readLedger(ctx.db, periodFor('workers_ai', ctx.now))];
  ctx.stats.spend = Object.fromEntries((['haiku', 'x', 'workers_ai'] as const)
    .map(service => [service, ledger.find(row => row.service === service)?.spent ?? 0]));
}
