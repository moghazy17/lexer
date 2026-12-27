import type { Config } from './types.js';

export interface SettingRow {
  readonly key: string;
  readonly value: string;
}

const fields = {
  publish: { bar: 'publish.bar' },
  hot: { tauHours: 'hot.tau_hours', rssContribution: 'hot.rss_contribution', cap: 'hot.cap', mapKnots: 'hot.map_knots', defaults: 'hot.defaults' },
  match: { tMatch: 'match.t_match', tAnchor: 'match.t_anchor' },
  relevance: {
    threshold: 'relevance.threshold', version: 'relevance.version', checkBar: 'relevance.check_bar',
    passMark: 'relevance.pass_mark', maxChecksPerRun: 'relevance.max_checks_per_run',
  },
  hn: { minPoints: 'hn.min_points' },
  summary: { maxPerRun: 'summary.max_per_run' },
  budget: { haikuUsd: 'budget.haiku_usd', xUsd: 'budget.x_usd', workersAiNeuronsDay: 'budget.workers_ai_neurons_day' },
} as const;

function parse(rows: readonly SettingRow[]): ReadonlyMap<string, unknown> {
  return new Map(rows.map(({ key, value }) => [key, JSON.parse(value)]));
}

function required(settings: ReadonlyMap<string, unknown>, key: string): unknown {
  if (!settings.has(key)) throw new Error(`missing setting: ${key}`);
  return settings.get(key);
}

function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, '0');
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
    version: hash([...rows].sort((left, right) => left.key.localeCompare(right.key)).map(({ key, value }) => `${key}\u0000${value}`).join('\u0001')),
    publish: { bar: required(settings, fields.publish.bar) as number },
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
      checkBar: required(settings, fields.relevance.checkBar) as number,
      passMark: required(settings, fields.relevance.passMark) as number,
      maxChecksPerRun: required(settings, fields.relevance.maxChecksPerRun) as number,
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

