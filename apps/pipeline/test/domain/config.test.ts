import { describe, expect, it } from 'vitest';
import { configFromSettings } from '../../src/domain/config.js';
import { readdirSync, readFileSync } from 'node:fs';
import { URL } from 'node:url';
import seedSettings from '../../seed/settings.json';

const rows: { key: string; value: string }[] = [
  ['publish.bar', '1'], ['hot.tau_hours', '24'], ['hot.rss_contribution', '0.9'], ['hot.cap', '1.5'],
  ['hot.map_knots', '[[0,0],[2,0.35],[5,1.4],[6,1.5]]'], ['match.t_match', '0.8'], ['match.t_anchor', '0.7'],
  ['hot.defaults', '{"hn":{"median":1,"mad":0.5},"x":{"median":0.5,"mad":0.25}}'],
  ['relevance.threshold', '0'], ['relevance.version', '"1"'], ['hn.min_points', '20'], ['summary.max_per_run', '40'],
  ['relevance.max_checks_per_run', '0'],
  ['budget.haiku_usd', '3'], ['budget.x_usd', '5'], ['budget.workers_ai_neurons_day', '10000'],
  ['publish.live', '0'], ['publish.finds_per_day', '19'], ['publish.finds_per_source', '11'],
  ['publish.papers_per_day', '4'], ['publish.find_mark', '56'], ['publish.news_per_day', '5'],
  ['relevance.news_mark', '61'], ['safety.min_account_days', '91'], ['safety.min_stars', '101'],
  ['safety.max_forks', '6'], ['safety.max_followers', '7'],
].map(([key, value]) => ({ key: key!, value: value! }));

describe('configFromSettings', () => {
  it('creates an immutable snapshot with a stable version regardless of row order', () => {
    const config = configFromSettings(rows);

    expect(config.publish.bar).toBe(1);
    expect(config.hot.defaults).toEqual({ hn: { median: 1, mad: 0.5 }, x: { median: 0.5, mad: 0.25 } });
    expect(Object.isFrozen(config.hot.defaults.hn)).toBe(true);
    expect(Object.isFrozen(config)).toBe(true);
    expect(config.version).toBe(configFromSettings([...rows].reverse()).version);
  });

  it('reads the configured Relevance check bars and allows zero checks per run', () => {
    expect(configFromSettings(rows).relevance).toEqual({
      threshold: 0, version: '1', newsMark: 61, maxChecksPerRun: 0,
    });
  });

  it('reads the Find and Big news limits and the Safety check settings', () => {
    const config = configFromSettings(rows);
    expect(config.publish).toEqual({ bar: 1, live: false, findsPerDay: 19, findsPerSource: 11, papersPerDay: 4, findMark: 56, newsPerDay: 5 });
    expect(config.safety).toEqual({ minAccountDays: 91, minStars: 101, maxForks: 6, maxFollowers: 7 });
  });

  it('seeds the launch switch off and the initial limits', () => {
    expect(seedSettings['publish.live']).toBe(0);
    const config = configFromSettings(Object.entries(seedSettings).map(([key, setting]) => ({ key, value: JSON.stringify(setting) })));
    expect(config.publish).toMatchObject({ live: false, findsPerDay: 20, findsPerSource: 12, papersPerDay: 2, findMark: 55, newsPerDay: 3 });
    expect(config.relevance.newsMark).toBe(60);
    expect(config.safety).toEqual({ minAccountDays: 90, minStars: 100, maxForks: 2, maxFollowers: 3 });
  });

  it.each([
    ['1', true], [' 1.0 ', true], ['0', false], [undefined, false], ['null', false],
    ['true', false], ['"1"', false], ['2', false], ['invalid JSON', false],
  ] as const)('reads publish.live %j as %s', (setting, live) => {
    const settings = rows.filter(row => row.key !== 'publish.live');
    if (setting !== undefined) settings.push({ key: 'publish.live', value: setting });
    expect(configFromSettings(settings).publish.live).toBe(live);
  });

  it.each(rows.filter(row => row.key !== 'publish.live').map(row => row.key))('requires %s', key => {
    expect(() => configFromSettings(rows.filter(row => row.key !== key))).toThrow(`missing setting: ${key}`);
  });

  it('rejects malformed JSON for other settings', () => {
    const settings = rows.map(row => row.key === 'relevance.news_mark' ? { ...row, value: 'invalid JSON' } : row);
    expect(() => configFromSettings(settings)).toThrow(SyntaxError);
  });
});

it('keeps store modules independent of the run layer', () => {
  const store = new URL('../../src/store/', import.meta.url);
  for (const name of readdirSync(store).filter(name => name.endsWith('.ts'))) {
    expect(readFileSync(new URL(name, store), 'utf8'), name).not.toMatch(/from\s+['"]\.\.\/(?:run|sources)\//);
  }
});
