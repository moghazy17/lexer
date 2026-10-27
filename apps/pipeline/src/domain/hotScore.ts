import type { Baseline, Config, ItemFacts, Ms, NormKey, SourceId, VelocitySample } from './types.js';

/** z = (log1p(positive delta/hour) - median) / (1.4826 * floored MAD).
 * Map z through cfg.hot.mapKnots into [0, cap], then decay each piece by exp(-age/tau).
 * Keep the strongest piece per Item, then best Item per Source (RSS per publisher), and sum.
 * First sight (any non-RSS Item) uses activity / max(age since publication, 0.5h), so a fresh Item
 * scores in the run it is found; backfill Items skip first sight (FR-008a). X has only first sight.
 */
export const FIRST_SIGHT_MIN_AGE_HOURS = 0.5;
export const BASELINE_PRIOR_COUNT = 10;
export const MAD_FLOOR = 0.1;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const BASELINE_WINDOW_START_MS = 15 * DAY;
export const BASELINE_WINDOW_END_MS = DAY;
const MAD_NORMAL_SCALE = 1.4826;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function coldStart(normKey: NormKey, cfg: Config): { readonly median: number; readonly mad: number } {
  return cfg.hot.defaults[normKey] ?? cfg.hot.defaults[normKey.split(':')[0]!] ?? { median: 0, mad: 1 };
}

function fit(normKey: NormKey, values: readonly number[], prior: Pick<Baseline, 'median' | 'mad'>, now: Ms): Baseline {
  const n = values.length;
  const priorMedian = prior.median;
  const priorMad = prior.mad;
  const center = n ? median(values) : priorMedian;
  const dispersion = n ? median(values.map(value => Math.abs(value - center))) : priorMad;
  const weight = n / (n + BASELINE_PRIOR_COUNT);
  return { normKey, median: weight * center + (1 - weight) * priorMedian,
    mad: Math.max(MAD_FLOOR, weight * dispersion + (1 - weight) * priorMad), n, fittedAt: now };
}

export function fitBaselines(samples: readonly VelocitySample[], priors: readonly Baseline[], now: Ms, cfg: Config): Baseline[] {
  const groups = new Map<NormKey, number[]>(priors.map(prior => [prior.normKey, []]));
  for (const sample of samples) {
    if (sample.at < now - BASELINE_WINDOW_START_MS || sample.at >= now - BASELINE_WINDOW_END_MS) continue;
    const values = groups.get(sample.normKey) ?? [];
    values.push(Math.log1p(Math.max(0, sample.velocity)));
    groups.set(sample.normKey, values);
  }
  const priorByKey = new Map(priors.map(prior => [prior.normKey, prior]));
  return [...groups].map(([key, values]) => fit(key, values, priorByKey.get(key) ?? coldStart(key, cfg), now));
}

function mapped(z: number, cfg: Config): number {
  const knots = cfg.hot.mapKnots;
  let value = knots[0]?.[1] ?? 0;
  for (let index = 1; index < knots.length; index += 1) {
    const [leftZ, leftValue] = knots[index - 1]!;
    const [rightZ, rightValue] = knots[index]!;
    if (z <= leftZ) break;
    value = leftValue + Math.min(1, (z - leftZ) / (rightZ - leftZ)) * (rightValue - leftValue);
    if (z <= rightZ) break;
  }
  return Math.max(0, Math.min(cfg.hot.cap, value));
}

function contribution(velocity: number, baseline: Pick<Baseline, 'median' | 'mad'>, cfg: Config): number {
  if (velocity <= 0) return 0;
  const center = baseline.median;
  const mad = Math.max(MAD_FLOOR, baseline.mad);
  return mapped((Math.log1p(velocity) - center) / (MAD_NORMAL_SCALE * mad), cfg);
}

interface Evidence { at: Ms; velocity: number }

export function velocityEvidence(item: ItemFacts, now: Ms): Evidence[] {
  const observations = [...item.observations].filter(observation => observation.at <= now).sort((a, b) => a.at - b.at);
  const evidence: Evidence[] = [];
  let previous: ItemFacts['observations'][number] | undefined;
  for (const observation of observations) {
    if (previous && observation.at <= previous.at) continue;
    if (previous) {
      const velocity = Math.max(0, observation.activity - previous.activity) * HOUR / (observation.at - previous.at);
      if (velocity > 0) evidence.push({ at: observation.at, velocity });
    } else if (!item.backfill) {
      const age = (observation.at - (item.publishedAt ?? item.firstSeenAt)) / HOUR;
      evidence.push({ at: observation.at, velocity: observation.activity / Math.max(FIRST_SIGHT_MIN_AGE_HOURS, age) });
    }
    previous = observation;
  }
  return evidence;
}

function isRss(item: ItemFacts): boolean {
  return item.normKey === 'rss' || item.normKey.startsWith('rss:') || item.sourceId.startsWith('rss:');
}

function itemContribution(item: ItemFacts, baseline: Baseline | undefined, now: Ms, cfg: Config): number {
  if (item.removed || item.firstSeenAt > now) return 0;
  const decay = (at: Ms) => Math.exp(-(now - at) / (HOUR * cfg.hot.tauHours));
  if (isRss(item)) return item.backfill ? 0 : Math.min(cfg.hot.cap, cfg.hot.rssContribution) * decay(item.firstSeenAt);
  let best = 0;
  for (const evidence of velocityEvidence(item, now)) {
    best = Math.max(best, contribution(evidence.velocity, baseline ?? coldStart(item.normKey, cfg), cfg) * decay(evidence.at));
  }
  return best;
}

export function hotScore(items: readonly ItemFacts[], baselines: ReadonlyMap<NormKey, Baseline>, now: Ms, cfg: Config): { hot: number; breakdown: Record<SourceId, number> } {
  const best = new Map<string, { sourceId: SourceId; value: number }>();
  for (const item of items) {
    if (item.trackedOnly) continue;
    const key = isRss(item) ? `publisher:${item.publisher ?? item.sourceId}` : `source:${item.sourceId}`;
    const value = itemContribution(item, baselines.get(item.normKey), now, cfg);
    const previous = best.get(key);
    if (!previous || value > previous.value || (value === previous.value && item.sourceId < previous.sourceId)) {
      best.set(key, { sourceId: item.sourceId, value });
    }
  }
  // A tracked repo is activity for the Sources that linked it, not another mention.
  for (const item of items.filter(item => item.trackedOnly).sort((a, b) => a.id.localeCompare(b.id))) {
    const linked = items.filter(other => !other.trackedOnly && !other.removed && item.repo && other.repo === item.repo)
      .map(other => best.get(isRss(other) ? `publisher:${other.publisher ?? other.sourceId}` : `source:${other.sourceId}`)!)
      .sort((a, b) => b.value - a.value || a.sourceId.localeCompare(b.sourceId))[0];
    if (linked) linked.value = Math.max(linked.value, itemContribution(item, baselines.get(item.normKey), now, cfg));
  }
  const breakdown: Record<SourceId, number> = {};
  for (const { sourceId, value } of best.values()) breakdown[sourceId] = (breakdown[sourceId] ?? 0) + value;
  return { hot: Object.values(breakdown).reduce((sum, value) => sum + value, 0), breakdown };
}
