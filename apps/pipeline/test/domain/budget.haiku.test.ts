import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { decide, periodFor, type Ledger } from '../../src/domain/budget.js';
import { configFromSettings } from '../../src/run/config.js';

const settings = JSON.parse(readFileSync(new URL('../../seed/settings.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const cfg = configFromSettings(Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) })));
const now = Date.parse('2026-10-31T23:30:00Z');

it.each([
  [2.5, 0.5, false, true, false],
  [2.5, 0.51, false, false, true],
  [3, 0.01, true, false, false],
])('Haiku spent %s estimate %s alerted %s', (spent, estimate, capAlerted, allow, capReachedNow) => {
  const ledger: Ledger = [{ period: '2026-10', service: 'haiku', spent, cap: 3, capAlerted }];
  expect(decide(ledger, { service: 'haiku', estimate }, cfg, now)).toEqual({ allow, capReachedNow });
});

it('uses UTC months and ignores old spend and old alert flags', () => {
  const nextMonth = Date.parse('2026-11-01T01:00:00+01:00');
  const ledger: Ledger = [{ period: '2026-10', service: 'haiku', spent: 3, cap: 3, capAlerted: true }];
  expect(periodFor('haiku', now)).toBe('2026-10');
  expect(periodFor('haiku', nextMonth)).toBe('2026-11');
  expect(decide(ledger, { service: 'haiku', estimate: 0.1 }, cfg, nextMonth)).toEqual({ allow: true, capReachedNow: false });
});

it('uses the configured cap instead of a historical ledger cap', () => {
  const ledger: Ledger = [{ period: '2026-10', service: 'haiku', spent: 1, cap: 3, capAlerted: false }];
  expect(decide(ledger, { service: 'haiku', estimate: 0.1 }, { ...cfg, budget: { ...cfg.budget, haikuUsd: 1 } }, now))
    .toEqual({ allow: false, capReachedNow: true });
});
