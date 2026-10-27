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
  | (Alert & { readonly kind: 'pipeline_recovered'; readonly lastCompletedAt: Ms });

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

export function pipelineStallCheck(lastCompletedAt: Ms | undefined, stalledOpen: boolean, now: Ms, _cfg?: Config): { alert?: HealthAlert } {
  const elapsed = lastCompletedAt === undefined ? undefined : now - lastCompletedAt;
  const stalled = elapsed === undefined || elapsed >= WATCHDOG_STALL_MS;
  if (stalled && !stalledOpen) return { alert: {
    kind: 'pipeline_stalled', subject: 'pipeline', openedAt: now,
    stalledSince: lastCompletedAt, hours: elapsed === undefined ? undefined : elapsed / 3_600_000,
  } };
  if (!stalled && stalledOpen && lastCompletedAt !== undefined) return { alert: {
    kind: 'pipeline_recovered', subject: 'pipeline', openedAt: now, lastCompletedAt,
  } };
  return {};
}
