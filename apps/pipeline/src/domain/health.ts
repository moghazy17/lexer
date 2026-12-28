import { redactSecrets } from './redact.js';
import type { Alert, Config, Ms, SourceId } from './types.js';

export const WATCHDOG_STALL_MS = 9 * 60 * 60 * 1000;

export interface SourceHealth {
  readonly sourceId: SourceId;
  readonly sourceName: string;
  readonly consecutiveFailures: number;
  readonly alertOpen: boolean;
  readonly lastError?: string;
  readonly lastSuccessAt?: Ms;
}

export type HealthAlert =
  | (Alert & { readonly kind: 'source_failing'; readonly sourceName: string; readonly lastError: string; readonly lastSuccessAt: Ms | undefined; readonly failedRuns: number })
  | (Alert & { readonly kind: 'source_recovered'; readonly sourceName: string; readonly failedRuns: number })
  | (Alert & { readonly kind: 'pipeline_stalled'; readonly stalledSince: Ms | undefined; readonly hours: number | undefined })
  | (Alert & { readonly kind: 'pipeline_recovered'; readonly lastCompletedAt: Ms })
  | (Alert & { readonly kind: 'run_failed'; readonly runId: string; readonly stage: string; readonly error: string })
  | (Alert & { readonly kind: 'paid_source_empty'; readonly sourceName: string; readonly spentUsd: number; readonly runId: string })
  | (Alert & { readonly kind: 'relevance_unavailable' })
  | (Alert & { readonly kind: 'relevance_recovered' });

export function nextSourceHealth(
  h: SourceHealth,
  outcome: { ok: true } | { ok: false; error: string } | { skipped: 'cap' | 'disabled' },
  _cfg: Config,
  now: Ms,
  knownSecrets: readonly string[],
): { health: SourceHealth; alert?: HealthAlert } {
  if ('skipped' in outcome) return { health: h };
  if (outcome.ok) {
    const { lastError: _lastError, ...previous } = h;
    const health = { ...previous, consecutiveFailures: 0, alertOpen: false, lastSuccessAt: now };
    return {
      health,
      ...(h.alertOpen ? { alert: {
        kind: 'source_recovered' as const, subject: h.sourceId, openedAt: now,
        sourceName: h.sourceName, failedRuns: h.consecutiveFailures,
      } } : {}),
    };
  }
  const lastError = redactSecrets(outcome.error, knownSecrets).slice(0, 300);
  const consecutiveFailures = h.consecutiveFailures + 1;
  const alertNow = consecutiveFailures === 3 && !h.alertOpen;
  const health = { ...h, consecutiveFailures, lastError, alertOpen: h.alertOpen || alertNow };
  return {
    health,
    ...(alertNow ? { alert: {
      kind: 'source_failing' as const, subject: h.sourceId, openedAt: now,
      sourceName: h.sourceName, lastError, lastSuccessAt: h.lastSuccessAt, failedRuns: consecutiveFailures,
    } } : {}),
  };
}

export function pipelineStallCheck(
  lastCompletedAt: Ms | undefined,
  stalledOpen: boolean,
  now: Ms,
  lastStallAlertAt?: Ms,
): { alert?: HealthAlert } {
  const elapsed = lastCompletedAt === undefined ? undefined : now - lastCompletedAt;
  const stalled = elapsed === undefined || elapsed >= WATCHDOG_STALL_MS;
  const stallAlert = {
    kind: 'pipeline_stalled' as const, subject: 'pipeline', openedAt: now,
    stalledSince: lastCompletedAt, hours: elapsed === undefined ? undefined : elapsed / 3_600_000,
  };
  if (stalled && !stalledOpen) return { alert: stallAlert };
  if (stalled && stalledOpen && lastStallAlertAt !== undefined && now - lastStallAlertAt >= WATCHDOG_STALL_MS) {
    return { alert: stallAlert };
  }
  if (!stalled && stalledOpen && lastCompletedAt !== undefined) return { alert: {
    kind: 'pipeline_recovered', subject: 'pipeline', openedAt: now, lastCompletedAt,
  } };
  return {};
}

export function relevanceCheckAlert(
  recent: readonly { readonly asked: number; readonly answered: number }[],
  alertOpen: boolean,
  now: Ms,
): { alert?: Extract<HealthAlert, { kind: 'relevance_unavailable' | 'relevance_recovered' }> } {
  const newest = recent[0];
  if (alertOpen && newest !== undefined && newest.answered > 0) {
    return { alert: { kind: 'relevance_recovered', subject: 'haiku', openedAt: now } };
  }
  if (!alertOpen && recent.length >= 3 && recent.slice(0, 3).every((run) => run.answered === 0)) {
    return { alert: { kind: 'relevance_unavailable', subject: 'haiku', openedAt: now } };
  }
  return {};
}

export function runFailedAlert(
  runId: string,
  stage: string,
  error: string,
  now: Ms,
  knownSecrets: readonly string[],
): Extract<HealthAlert, { kind: 'run_failed' }> {
  return {
    kind: 'run_failed', subject: runId, openedAt: now, runId, stage,
    error: redactSecrets(error, knownSecrets).slice(0, 300),
  };
}

export function paidSourceEmptyAlert(input: {
  readonly sourceId: SourceId;
  readonly sourceName: string;
  readonly spentUsd: number;
  readonly newItems: number;
  readonly skipped: boolean;
  readonly runId: string;
  readonly now: Ms;
}): Extract<HealthAlert, { kind: 'paid_source_empty' }> | undefined {
  if (input.skipped || input.spentUsd <= 0 || input.newItems > 0) return undefined;
  return {
    kind: 'paid_source_empty', subject: input.sourceId, openedAt: input.now,
    sourceName: input.sourceName, spentUsd: input.spentUsd, runId: input.runId,
  };
}
