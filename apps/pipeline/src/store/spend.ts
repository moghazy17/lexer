import type { BudgetService, Ledger } from '../domain/budget.js';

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
