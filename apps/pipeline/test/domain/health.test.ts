import { describe, expect, it } from 'vitest';
import { nextSourceHealth, paidSourceEmptyAlert, pipelineStallCheck as watchdog, relevanceCheckAlert, runFailedAlert, type SourceHealth } from '../../src/domain/health.js';
import type { Config } from '../../src/domain/types.js';
import { seededConfig } from './helpers/config.js';

const cfg: Config = {
  version: 'test', publish: seededConfig.publish,
  hot: { defaults: {}, tauHours: 24, rssContribution: 0.9, cap: 1.5, mapKnots: [] },
  match: { tMatch: 0.8, tAnchor: 0.7 }, relevance: { ...seededConfig.relevance, version: 'test' },
  safety: seededConfig.safety,
  hn: { minPoints: 20 }, summary: { maxPerRun: 40 },
  budget: { haikuUsd: 3, xUsd: 5, workersAiNeuronsDay: 10_000 },
};
const hour = 3_600_000;
const healthy: SourceHealth = Object.freeze({
  sourceId: 'rss:lab', sourceName: 'Lab', consecutiveFailures: 0, alertOpen: false, lastSuccessAt: hour,
});

describe('nextSourceHealth', () => {
  it('clears a single failure on success without a recovery notice and starts a fresh streak', () => {
    const failed = nextSourceHealth(healthy, { ok: false, error: 'timeout' }, cfg, 3 * hour, []);
    const recovered = nextSourceHealth(failed.health, { ok: true }, cfg, 6 * hour, []);
    expect(recovered).toEqual({ health: { ...healthy, lastSuccessAt: 6 * hour } });
    expect(nextSourceHealth(recovered.health, { ok: false, error: 'again' }, cfg, 9 * hour, []))
      .toEqual({ health: { ...healthy, lastSuccessAt: 6 * hour, lastError: 'again', consecutiveFailures: 1 } });
  });

  it.each(['cap', 'disabled'] as const)('a Source skipped for %s retains its entire health state', (skipped) => {
    const health = Object.freeze({ ...healthy, consecutiveFailures: 3, alertOpen: true, lastError: 'timeout' });
    expect(nextSourceHealth(health, { skipped }, cfg, 12 * hour, [])).toEqual({ health });
  });

  it.each([
    ['Bearer abc123 hf_private https://discord.com/api/webhooks/123/secret custom-secret', '[redacted] [redacted] [redacted] [redacted]'],
    [`${'x'.repeat(295)} boundary-secret`, `${'x'.repeat(295)} [red`],
    ['x'.repeat(301), 'x'.repeat(300)],
  ])('stores and alerts only the redacted, capped error: %s', (error, expected) => {
    const next = nextSourceHealth({ ...healthy, consecutiveFailures: 2 }, { ok: false, error }, cfg, 9 * hour,
      ['custom-secret', 'boundary-secret']);
    expect(next.health.lastError).toBe(expected);
    expect(next.alert).toMatchObject({ lastError: expected });
  });

  it('preserves an absent last success so a failing Source can be rendered as never successful', () => {
    const { lastSuccessAt: _lastSuccessAt, ...neverSucceeded } = healthy;
    const next = nextSourceHealth({ ...neverSucceeded, consecutiveFailures: 2 }, { ok: false, error: 'timeout' }, cfg, 9 * hour, []);
    expect(next.alert).toMatchObject({ lastSuccessAt: undefined, sourceName: 'Lab', failedRuns: 3 });
  });

  it('alerts exactly on the third failure and recovers once with the complete failed-run count', () => {
    let health = healthy;
    for (let count = 1; count <= 4; count++) {
      const next = nextSourceHealth(health, { ok: false, error: `failure ${count}` }, cfg, count * 3 * hour, []);
      expect(next.health.consecutiveFailures).toBe(count);
      expect(next.health.lastSuccessAt).toBe(hour);
      expect(next.health.lastError).toBe(`failure ${count}`);
      if (count === 3) {
        expect(next.alert).toEqual({
          kind: 'source_failing', subject: 'rss:lab', openedAt: 9 * hour, sourceName: 'Lab',
          lastError: 'failure 3', lastSuccessAt: hour, failedRuns: 3,
        });
      } else expect(next.alert).toBeUndefined();
      expect(next.health.alertOpen).toBe(count >= 3);
      health = next.health;
    }
    const recovery = nextSourceHealth(health, { ok: true }, cfg, 15 * hour, []);
    expect(recovery.health).toEqual({ ...healthy, lastSuccessAt: 15 * hour });
    expect(recovery.alert).toEqual({
      kind: 'source_recovered', subject: 'rss:lab', openedAt: 15 * hour, sourceName: 'Lab', failedRuns: 4,
    });
    expect(nextSourceHealth(recovery.health, { ok: true }, cfg, 18 * hour, []).alert).toBeUndefined();
    expect(healthy.consecutiveFailures).toBe(0);
  });
});

describe('watchdog', () => {
  it.each([
    [9 * hour - 1, false],
    [9 * hour, true],
    [10 * hour, true],
  ])('after %i ms since completion, raises a stalled alert: %s', (elapsed, stalled) => {
    const decision = watchdog(hour, false, hour + elapsed);
    if (stalled) expect(decision.alert).toEqual({
      kind: 'pipeline_stalled', subject: 'pipeline', openedAt: hour + elapsed,
      stalledSince: hour, hours: elapsed / hour,
    });
    else expect(decision).toEqual({});
  });

  it('suppresses a stalled notice until nine hours after the last stall alert, then repeats until recovery', () => {
    expect(watchdog(hour, true, 12 * hour, 10 * hour)).toEqual({});
    expect(watchdog(hour, true, 19 * hour, 10 * hour)).toEqual({ alert: {
      kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 19 * hour,
      stalledSince: hour, hours: 18,
    } });
    expect(watchdog(12 * hour, true, 12 * hour, 10 * hour)).toEqual({ alert: {
      kind: 'pipeline_recovered', subject: 'pipeline', openedAt: 12 * hour, lastCompletedAt: 12 * hour,
    } });
    expect(watchdog(12 * hour, false, 13 * hour)).toEqual({});
  });

  it('alerts once if no run has ever completed without inventing a completion time or elapsed hours', () => {
    expect(watchdog(undefined, false, 20 * hour)).toEqual({ alert: {
      kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 20 * hour,
      stalledSince: undefined, hours: undefined,
    } });
    expect(watchdog(undefined, true, 21 * hour, 20 * hour)).toEqual({});
    expect(watchdog(undefined, true, 29 * hour, 20 * hour)).toEqual({ alert: {
      kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 29 * hour,
      stalledSince: undefined, hours: undefined,
    } });
  });
});

describe('runFailedAlert', () => {
  it('names the run, stage and redacted error, capped at 300 characters', () => {
    expect(runFailedAlert('2026-10-25T09', 'matched', 'matched: timeout', 5, [])).toEqual({
      kind: 'run_failed', subject: '2026-10-25T09', openedAt: 5,
      runId: '2026-10-25T09', stage: 'matched', error: 'matched: timeout',
    });
    expect(runFailedAlert('2026-10-25T09', 'fetched', 'Bearer abc123 boom', 5, []).error).toBe('[redacted] boom');
    expect(runFailedAlert('2026-10-25T09', 'start', 'x'.repeat(301), 5, []).error).toBe('x'.repeat(300));
  });
});

describe('relevanceCheckAlert', () => {
  const unanswered = { asked: 4, answered: 0 };
  const answered = { asked: 4, answered: 2 };
  const openedAt = 9 * hour;

  it.each([
    ['opens after three unanswered asking runs', [unanswered, unanswered, unanswered], false, {
      kind: 'relevance_unavailable', subject: 'haiku', openedAt,
    }],
    ['opens from the newest three even if an older run answered', [unanswered, unanswered, unanswered, answered], false, {
      kind: 'relevance_unavailable', subject: 'haiku', openedAt,
    }],
    ['stays silent before three asking runs', [unanswered, unanswered], false, undefined],
    ['stays silent when one of the newest three answered', [unanswered, answered, unanswered], false, undefined],
    ['stays silent on a later unanswered run while the alert is open', [unanswered, unanswered, unanswered], true, undefined],
    ['recovers on the first answer while the alert is open', [answered, unanswered, unanswered], true, {
      kind: 'relevance_recovered', subject: 'haiku', openedAt,
    }],
    ['does not recover when no alert is open', [answered], false, undefined],
    ['does not recover while the newest asking run is still unanswered', [unanswered, answered], true, undefined],
    ['does nothing with no asking runs', [], false, undefined],
  ] as const)('%s', (_scenario, recent, alertOpen, alert) => {
    expect(relevanceCheckAlert(recent, alertOpen, openedAt)).toEqual(alert ? { alert } : {});
  });
});

describe('paidSourceEmptyAlert', () => {
  const paid = { sourceId: 'x', sourceName: 'X', spentUsd: 0.015, newItems: 0, skipped: false, runId: '2026-10-25T09', now: 5 };

  it('alerts when a paid Source spent money and stored 0 new Items', () => {
    expect(paidSourceEmptyAlert(paid)).toEqual({
      kind: 'paid_source_empty', subject: 'x', openedAt: 5,
      sourceName: 'X', spentUsd: 0.015, runId: '2026-10-25T09',
    });
  });

  it.each([
    ['nothing was spent', { spentUsd: 0 }],
    ['the Source was skipped', { skipped: true }],
    ['at least one Item was new', { newItems: 1 }],
  ] as const)('does not alert when %s', (_reason, patch) => {
    expect(paidSourceEmptyAlert({ ...paid, ...patch })).toBeUndefined();
  });
});
