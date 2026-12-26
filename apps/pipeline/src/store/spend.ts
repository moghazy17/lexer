import type { BudgetService, Ledger } from '../domain/budget.js';

interface SpendPeriod {
  readonly period: string;
  readonly service: BudgetService;
  readonly cap: number;
}

export async function readLedger(db: D1Database, period: string, otherPeriod = period): Promise<Ledger> {
  const rows = await db.prepare('SELECT period, service, spent, cap, cap_alerted FROM spend WHERE period IN (?, ?) ORDER BY service')
    .bind(period, otherPeriod).all<{ period: string; service: BudgetService; spent: number; cap: number; cap_alerted: number }>();
  return rows.results.map(({ cap_alerted, ...row }) => ({ ...row, capAlerted: cap_alerted === 1 }));
}

export async function addActualCost(db: D1Database, call: SpendPeriod & { readonly cost: number }): Promise<void> {
  await db.prepare(`INSERT INTO spend (period, service, spent, cap) VALUES (?, ?, ?, ?)
    ON CONFLICT (period, service) DO UPDATE SET spent = spend.spent + excluded.spent, cap = excluded.cap`)
    .bind(call.period, call.service, call.cost, call.cap).run();
}

type PaidSpendPeriod = SpendPeriod & { readonly service: 'haiku' | 'x' };

export async function reservePaidCost(db: D1Database, call: PaidSpendPeriod & { estimate: number }): Promise<boolean> {
  const reservation = await db.prepare(`INSERT INTO spend (period, service, spent, cap)
    SELECT ?1, ?2, round(?3, 12), ?4 WHERE ?3 <= ?4
    ON CONFLICT (period, service) DO UPDATE SET spent = round(spend.spent + excluded.spent, 12), cap = excluded.cap
    WHERE round(spend.spent + excluded.spent, 12) <= excluded.cap AND (spend.service != 'x' OR spend.cap_alerted = 0)`)
    .bind(call.period, call.service, call.estimate, call.cap).run();
  return reservation.meta.changes === 1;
}

interface ConfirmedSourceCost { runId: string; sourceId: string; costUsd: number }

export async function reconcilePaidCost(db: D1Database, call: PaidSpendPeriod & { adjustment: number }, source?: ConfirmedSourceCost): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  if (call.adjustment !== 0) statements.push(db.prepare('UPDATE spend SET spent = round(spent + ?, 12) WHERE period = ? AND service = ?')
    .bind(call.adjustment, call.period, call.service));
  if (source && source.costUsd > 0) {
    // Keep confirmed X charges across a crash before the fetch checkpoint.
    const path = '$.paidSpend.' + JSON.stringify(source.sourceId);
    statements.push(db.prepare(`UPDATE runs SET stats = json_set(stats, '$.paidSpend', json_patch(
      COALESCE(json_extract(stats, '$.paidSpend'), '{}'), json_object(?, COALESCE(json_extract(stats, ?), 0) + ?)))
      WHERE id = ?`).bind(source.sourceId, path, source.costUsd, source.runId));
  }
  if (statements.length) await db.batch(statements);
}

export function markCapAlertedStatement(db: D1Database, period: SpendPeriod): D1PreparedStatement {
  return db.prepare(`INSERT INTO spend (period, service, cap, cap_alerted) VALUES (?, ?, ?, 1)
    ON CONFLICT (period, service) DO UPDATE SET cap_alerted = 1, cap = excluded.cap`)
    .bind(period.period, period.service, period.cap);
}

export async function markCapAlerted(db: D1Database, period: SpendPeriod): Promise<void> {
  await markCapAlertedStatement(db, period).run();
}
