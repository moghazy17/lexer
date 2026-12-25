import type { Ms } from '../../../apps/pipeline/src/domain/types.js';
import type { PointOutcome } from './replay.js';

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

export interface Label { readonly itemId: string; readonly storyLabel: string; readonly onTopic: boolean; readonly boundaryPair?: string }

/** `undefined` means the labels or runs cannot measure it, which never counts as a met target. */
export interface CalibrationMetrics {
  /** Labels whose Item was grouped during the replay; only these are measured. */
  readonly labelled: number;
  readonly matchPrecision: number;
  readonly matchRecall: number;
  readonly matchF1: number;
  readonly duplicateRate: number | undefined;
  readonly offTopicRejected: number | undefined;
  readonly onTopicLost: number | undefined;
  readonly boundaryPairAccuracy: number | undefined;
  readonly weekly: { readonly min: number; readonly max: number } | undefined;
}

export function bCubed(labels: readonly { readonly expected: string; readonly actual: string }[]): Pick<CalibrationMetrics, 'matchPrecision' | 'matchRecall' | 'matchF1'> {
  if (!labels.length) return { matchPrecision: 0, matchRecall: 0, matchF1: 0 };
  const average = (group: 'actual' | 'expected') => labels.reduce((sum, label) => {
    const together = labels.filter(other => other[group] === label[group]);
    return sum + together.filter(other => other.actual === label.actual && other.expected === label.expected).length / together.length;
  }, 0) / labels.length;
  const matchPrecision = average('actual');
  const matchRecall = average('expected');
  return { matchPrecision, matchRecall, matchF1: 2 * matchPrecision * matchRecall / (matchPrecision + matchRecall) };
}

function share<T>(rows: readonly T[], test: (row: T) => boolean): number | undefined {
  return rows.length ? rows.filter(test).length / rows.length : undefined;
}

/** Lowest and highest daily average over every full 7-day window. The first day only publishes the backlog, so it is left out. */
export function weeklyRange(published: PointOutcome['published'], runTimes: readonly Ms[]): CalibrationMetrics['weekly'] {
  const start = (runTimes[0] ?? 0) + DAY_MS;
  const windows = runTimes.filter(end => end - WEEK_DAYS * DAY_MS >= start)
    .map(end => published.filter(entry => entry.at > end - WEEK_DAYS * DAY_MS && entry.at <= end).length / WEEK_DAYS);
  return windows.length ? { min: Math.min(...windows), max: Math.max(...windows) } : undefined;
}

export function measure(outcome: PointOutcome, allLabels: readonly Label[]): CalibrationMetrics {
  const labels = allLabels.flatMap(label => {
    const storyId = outcome.assignments.get(label.itemId);
    return storyId ? [{ ...label, storyId, relevant: outcome.relevant.get(storyId) ?? false }] : [];
  });
  const publishedIds = new Set(outcome.published.map(entry => entry.storyId));
  const inPublished = labels.filter(label => publishedIds.has(label.storyId));
  const labelledPublished = [...new Set(inPublished.map(label => label.storyId))];
  return {
    labelled: labels.length,
    ...bCubed(labels.map(label => ({ expected: label.storyLabel, actual: label.storyId }))),
    duplicateRate: share(labelledPublished, storyId => inPublished.some(label => label.storyId === storyId
      && inPublished.some(other => other.storyId !== storyId && other.storyLabel === label.storyLabel))),
    offTopicRejected: share(labels.filter(label => !label.onTopic), label => !label.relevant),
    onTopicLost: share(labels.filter(label => label.onTopic), label => !label.relevant),
    boundaryPairAccuracy: share(labels.filter(label => label.boundaryPair !== undefined), label => label.onTopic === label.relevant),
    weekly: weeklyRange(outcome.published, outcome.runTimes),
  };
}

/** The launch targets a point misses: SC-003, SC-007a and SC-009 in specs/001-pipeline-core/spec.md. */
export function missedTargets(metrics: CalibrationMetrics): string[] {
  const { duplicateRate, offTopicRejected, onTopicLost, weekly } = metrics;
  const targets: readonly (readonly [string, boolean])[] = [
    ['labels', metrics.labelled >= 100],
    ['matching', metrics.matchF1 >= 0.9],
    ['duplicates', duplicateRate !== undefined && duplicateRate < 0.05],
    ['off-topic rejected', offTopicRejected !== undefined && offTopicRejected >= 0.9],
    ['on-topic lost', onTopicLost !== undefined && onTopicLost <= 0.05],
    ['per day', weekly !== undefined && weekly.min >= 10 && weekly.max <= 25],
  ];
  return targets.filter(([, met]) => !met).map(([name]) => name);
}
