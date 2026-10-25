import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { chooseSummarizer, decide, periodFor, type Ledger } from '../../src/domain/budget.js';
import { configFromSettings } from '../../src/run/config.js';

const settings = JSON.parse(readFileSync(new URL('../../seed/settings.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const cfg = configFromSettings(Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) })));
const now = Date.parse('2026-10-25T22:00:00Z');

it.each([
  [2, 9000, false, 'haiku'],
  [3, 7999, true, 'fallback'],
  [3, 8000, true, 'links_only'],
  [3, 1000, false, 'links_only'],
])('selects a summarizer for Haiku spend %s and Neurons %s', (haiku, neurons, healthy, expected) => {
  const ledger: Ledger = [
    { period: '2026-10', service: 'haiku', spent: haiku, cap: 3, capAlerted: false },
    { period: '2026-10-25', service: 'workers_ai', spent: neurons, cap: 10000, capAlerted: false },
  ];
  expect(chooseSummarizer(ledger, 0.1, healthy, cfg, now)).toBe(expected);
});

it.each([
  ['summary', 7999, 1, true],
  ['summary', 7999, 2, false],
  ['summary', 8000, 0, false],
  ['embed', 9499, 1, true],
  ['embed', 9499, 2, false],
  ['embed', 9500, 0, false],
] as const)('guards Workers AI %s at %s plus %s Neurons', (purpose, spent, estimate, allow) => {
  const ledger: Ledger = [{ period: '2026-10-25', service: 'workers_ai', spent, cap: 10000, capAlerted: false }];
  expect(decide(ledger, { service: 'workers_ai', purpose, estimate }, cfg, now)).toEqual({ allow, capReachedNow: !allow });
});

it('resets daily usage and alerts at UTC midnight', () => {
  const ledger: Ledger = [{ period: '2026-10-25', service: 'workers_ai', spent: 9500, cap: 10000, capAlerted: true }];
  const tomorrow = Date.parse('2026-10-26T02:00:00+02:00');
  expect(periodFor('workers_ai', now)).toBe('2026-10-25');
  expect(periodFor('workers_ai', tomorrow)).toBe('2026-10-26');
  expect(decide(ledger, { service: 'workers_ai', purpose: 'embed', estimate: 50 }, cfg, tomorrow))
    .toEqual({ allow: true, capReachedNow: false });
  expect(chooseSummarizer([
    ...ledger, { period: '2026-10', service: 'haiku', spent: 3, cap: 3, capAlerted: true },
  ], 0.1, true, cfg, tomorrow)).toBe('fallback');
});

it('checks X reads and lookups, then keeps X stopped until the next UTC month', () => {
  const ledger: Ledger = [{ period: '2026-10', service: 'x', spent: 4.98, cap: 5, capAlerted: false }];
  expect(decide(ledger, { service: 'x', estimate: 0.01 }, cfg, now)).toEqual({ allow: true, capReachedNow: false });
  expect(decide(ledger, { service: 'x', estimate: 0.025 }, cfg, now)).toEqual({ allow: false, capReachedNow: true });
  const alerted: Ledger = ledger.map(row => ({ ...row, capAlerted: true }));
  expect(decide(alerted, { service: 'x', estimate: 0.01 }, cfg, now)).toEqual({ allow: false, capReachedNow: false });
  const november = Date.parse('2026-11-01T00:00:00Z');
  expect(decide(alerted, { service: 'x', estimate: 0.025 }, cfg, november)).toEqual({ allow: true, capReachedNow: false });
  expect(chooseSummarizer([{ period: '2026-10', service: 'haiku', spent: 3, cap: 3, capAlerted: true }], 0.1, true, cfg, november))
    .toBe('haiku');
});

it('applies configured Neuron allowance and alerts only once across both daily purposes', () => {
  const ledger: Ledger = [{ period: '2026-10-25', service: 'workers_ai', spent: 800, cap: 10000, capAlerted: true }];
  const smallAllowance = { ...cfg, budget: { ...cfg.budget, workersAiNeuronsDay: 1000 } };
  expect(decide(ledger, { service: 'workers_ai', purpose: 'summary', estimate: 0 }, smallAllowance, now))
    .toEqual({ allow: false, capReachedNow: false });
  expect(decide(ledger, { service: 'workers_ai', purpose: 'embed', estimate: 100 }, smallAllowance, now))
    .toEqual({ allow: true, capReachedNow: false });
});
