import type { Config, Ms } from './types.js';

export type BudgetService = 'haiku' | 'x' | 'workers_ai';
export interface LedgerRow {
  readonly period: string;
  readonly service: BudgetService;
  readonly spent: number;
  readonly cap: number;
  readonly capAlerted: boolean;
}
export type Ledger = readonly LedgerRow[];

export const WORKERS_AI_SUMMARY_FRACTION = 0.8;
export const WORKERS_AI_EMBED_FRACTION = 0.95;

export function periodFor(service: BudgetService, now: Ms): string {
  return new Date(now).toISOString().slice(0, service === 'workers_ai' ? 10 : 7);
}

export function budgetCap(service: BudgetService, cfg: Config): number {
  return service === 'haiku' ? cfg.budget.haikuUsd : service === 'x' ? cfg.budget.xUsd : cfg.budget.workersAiNeuronsDay;
}

export function decide(ledger: Ledger, request: { service: BudgetService; estimate: number; purpose?: 'embed' | 'summary' }, cfg: Config, now: Ms):
  { allow: boolean; capReachedNow: boolean } {
  const row = ledger.find(row => row.service === request.service && row.period === periodFor(request.service, now));
  const cap = budgetCap(request.service, cfg);
  const spent = row?.spent ?? 0;
  const limit = request.service === 'workers_ai'
    ? cap * (request.purpose === 'embed' ? WORKERS_AI_EMBED_FRACTION : WORKERS_AI_SUMMARY_FRACTION) : cap;
  const stopped = request.service === 'x' && row?.capAlerted;
  const allow = !stopped && spent + request.estimate <= limit && (request.service !== 'workers_ai' || spent < limit);
  return { allow, capReachedNow: !allow && !row?.capAlerted };
}

export function chooseSummarizer(ledger: Ledger, estimateUsd: number, fallbackAllowed: boolean, cfg: Config, now: Ms):
  'haiku' | 'fallback' | 'links_only' {
  if (decide(ledger, { service: 'haiku', estimate: estimateUsd }, cfg, now).allow) return 'haiku';
  if (fallbackAllowed && decide(ledger, { service: 'workers_ai', estimate: 0, purpose: 'summary' }, cfg, now).allow) return 'fallback';
  return 'links_only';
}
