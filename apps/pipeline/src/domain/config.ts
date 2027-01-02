import { fingerprint } from './hash.js';
import type { Config } from './types.js';

export interface SettingRow {
  readonly key: string;
  readonly value: string;
}

const fields = {
  publish: {
    bar: 'publish.bar', live: 'publish.live', findsPerDay: 'publish.finds_per_day',
    findsPerSource: 'publish.finds_per_source', papersPerDay: 'publish.papers_per_day',
    findMark: 'publish.find_mark', newsPerDay: 'publish.news_per_day',
  },
  hot: { tauHours: 'hot.tau_hours', rssContribution: 'hot.rss_contribution', cap: 'hot.cap', mapKnots: 'hot.map_knots', defaults: 'hot.defaults' },
  match: { tMatch: 'match.t_match', tAnchor: 'match.t_anchor' },
  relevance: {
    threshold: 'relevance.threshold', version: 'relevance.version',
    newsMark: 'relevance.news_mark', maxChecksPerRun: 'relevance.max_checks_per_run',
  },
  safety: {
    minAccountDays: 'safety.min_account_days', minStars: 'safety.min_stars',
    maxForks: 'safety.max_forks', maxFollowers: 'safety.max_followers',
  },
  hn: { minPoints: 'hn.min_points' },
  summary: { maxPerRun: 'summary.max_per_run' },
  budget: { haikuUsd: 'budget.haiku_usd', xUsd: 'budget.x_usd', workersAiNeuronsDay: 'budget.workers_ai_neurons_day' },
} as const;

function parse(rows: readonly SettingRow[]): ReadonlyMap<string, unknown> {
  return new Map(rows.map(({ key, value: json }) => [key, key === fields.publish.live ? parseLive(json) : JSON.parse(json)]));
}

function parseLive(json: string): boolean {
  try {
    return JSON.parse(json) === 1;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function required(settings: ReadonlyMap<string, unknown>, key: string): unknown {
  if (!settings.has(key)) throw new Error(`missing setting: ${key}`);
  return settings.get(key);
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function configFromSettings(rows: readonly SettingRow[]): Config {
  const settings = parse(rows);
  const config = {
    version: fingerprint([...rows].sort((left, right) => left.key.localeCompare(right.key)).map(({ key, value }) => `${key}\u0000${value}`).join('\u0001')),
    publish: {
      bar: required(settings, fields.publish.bar) as number,
      live: settings.get(fields.publish.live) === true,
      findsPerDay: required(settings, fields.publish.findsPerDay) as number,
      findsPerSource: required(settings, fields.publish.findsPerSource) as number,
      papersPerDay: required(settings, fields.publish.papersPerDay) as number,
      findMark: required(settings, fields.publish.findMark) as number,
      newsPerDay: required(settings, fields.publish.newsPerDay) as number,
    },
    hot: {
      tauHours: required(settings, fields.hot.tauHours) as number,
      rssContribution: required(settings, fields.hot.rssContribution) as number,
      cap: required(settings, fields.hot.cap) as number,
      mapKnots: required(settings, fields.hot.mapKnots) as readonly (readonly [number, number])[],
      defaults: required(settings, fields.hot.defaults) as Config['hot']['defaults'],
    },
    match: { tMatch: required(settings, fields.match.tMatch) as number, tAnchor: required(settings, fields.match.tAnchor) as number },
    relevance: {
      threshold: required(settings, fields.relevance.threshold) as number,
      version: required(settings, fields.relevance.version) as string,
      newsMark: required(settings, fields.relevance.newsMark) as number,
      maxChecksPerRun: required(settings, fields.relevance.maxChecksPerRun) as number,
    },
    safety: {
      minAccountDays: required(settings, fields.safety.minAccountDays) as number,
      minStars: required(settings, fields.safety.minStars) as number,
      maxForks: required(settings, fields.safety.maxForks) as number,
      maxFollowers: required(settings, fields.safety.maxFollowers) as number,
    },
    hn: { minPoints: required(settings, fields.hn.minPoints) as number },
    summary: { maxPerRun: required(settings, fields.summary.maxPerRun) as number },
    budget: {
      haikuUsd: required(settings, fields.budget.haikuUsd) as number,
      xUsd: required(settings, fields.budget.xUsd) as number,
      workersAiNeuronsDay: required(settings, fields.budget.workersAiNeuronsDay) as number,
    },
  } satisfies Config;
  return freeze(config);
}

