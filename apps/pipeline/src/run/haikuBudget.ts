import { periodFor } from '../domain/budget.js';
import { ModelError } from '../ports/haiku.js';
import { reconcilePaidCost, reservePaidCost } from '../store/spend.js';
import { queueHaikuCapAlert } from './budgetAlerts.js';
import type { RunContext } from './runPipeline.js';

type HaikuAttempt<T> = { readonly status: 'capped' }
  | { readonly status: 'called'; readonly response: T; readonly accountedUsd: number };

// The callback owns the deadline race so a reply after the deadline cannot change the reservation.
export async function withHaikuBudget<T extends { readonly costUsd?: number }>(
  ctx: RunContext, estimate: number, call: () => Promise<T>, onCap = () => queueHaikuCapAlert(ctx),
): Promise<HaikuAttempt<T>> {
  const spend = { period: periodFor('haiku', ctx.now), service: 'haiku', cap: ctx.cfg.budget.haikuUsd } as const;
  if (!await reservePaidCost(ctx.db, { ...spend, estimate })) {
    await onCap();
    return { status: 'capped' };
  }
  let response: T;
  try {
    response = await call();
  } catch (error) {
    if (error instanceof ModelError && error.costUsd !== undefined) {
      await reconcilePaidCost(ctx.db, { ...spend, adjustment: error.costUsd - estimate });
    }
    throw error;
  }
  const accountedUsd = response.costUsd ?? estimate;
  await reconcilePaidCost(ctx.db, { ...spend, adjustment: accountedUsd - estimate });
  return { status: 'called', response, accountedUsd };
}
