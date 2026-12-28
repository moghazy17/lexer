import { describe, expect, it } from 'vitest';
import { configFromSettings } from '../../src/domain/config.js';
import { readdirSync, readFileSync } from 'node:fs';
import { URL } from 'node:url';

const rows: { key: string; value: string }[] = [
  ['publish.bar', '1'], ['hot.tau_hours', '24'], ['hot.rss_contribution', '0.9'], ['hot.cap', '1.5'],
  ['hot.map_knots', '[[0,0],[2,0.35],[5,1.4],[6,1.5]]'], ['match.t_match', '0.8'], ['match.t_anchor', '0.7'],
  ['hot.defaults', '{"hn":{"median":1,"mad":0.5},"x":{"median":0.5,"mad":0.25}}'],
  ['relevance.threshold', '0'], ['relevance.version', '"1"'], ['hn.min_points', '20'], ['summary.max_per_run', '40'],
  ['relevance.check_bar', '2'], ['relevance.pass_mark', '55'], ['relevance.max_checks_per_run', '0'],
  ['budget.haiku_usd', '3'], ['budget.x_usd', '5'], ['budget.workers_ai_neurons_day', '10000'],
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
      threshold: 0, version: '1', checkBar: 2, passMark: 55, maxChecksPerRun: 0,
    });
  });

  it.each(['publish.bar', 'relevance.check_bar', 'relevance.pass_mark', 'relevance.max_checks_per_run'])('requires %s', key => {
    expect(() => configFromSettings(rows.filter(row => row.key !== key))).toThrow(`missing setting: ${key}`);
  });
});

it('keeps store modules independent of the run layer', () => {
  const store = new URL('../../src/store/', import.meta.url);
  for (const name of readdirSync(store).filter(name => name.endsWith('.ts'))) {
    expect(readFileSync(new URL(name, store), 'utf8'), name).not.toMatch(/from\s+['"]\.\.\/(?:run|sources)\//);
  }
});
