import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { addActualCost, markCapAlerted, readLedger } from '../../src/store/spend.js';

it('accumulates actual costs, isolates periods and services, and preserves cap alerts', async () => {
  const month = '2026-10';
  expect(await readLedger(env.DB, month)).toEqual([]);
  await addActualCost(env.DB, { period: month, service: 'haiku', cost: 0.2, cap: 3 });
  await markCapAlerted(env.DB, { period: month, service: 'haiku', cap: 3 });
  await addActualCost(env.DB, { period: month, service: 'haiku', cost: 0.1, cap: 2 });
  await addActualCost(env.DB, { period: month, service: 'x', cost: 0.5, cap: 5 });
  await addActualCost(env.DB, { period: '2026-10-25', service: 'workers_ai', cost: 200, cap: 10000 });
  await addActualCost(env.DB, { period: '2026-11', service: 'haiku', cost: 0.1, cap: 3 });
  const ledger = await readLedger(env.DB, month);
  expect(ledger).toHaveLength(2);
  expect(ledger.find(row => row.service === 'haiku')).toMatchObject({ period: month, cap: 2, capAlerted: true });
  expect(ledger.find(row => row.service === 'haiku')?.spent).toBeCloseTo(0.3);
  expect(ledger.find(row => row.service === 'x')).toEqual({ period: month, service: 'x', spent: 0.5, cap: 5, capAlerted: false });
  expect(await readLedger(env.DB, '2026-10-25')).toEqual([
    { period: '2026-10-25', service: 'workers_ai', spent: 200, cap: 10000, capAlerted: false },
  ]);
  expect(await readLedger(env.DB, '2026-11')).toEqual([
    { period: '2026-11', service: 'haiku', spent: 0.1, cap: 3, capAlerted: false },
  ]);
});

it('persists a first refusal even when no call has yet incurred cost', async () => {
  const refusal = { period: '2027-01', service: 'haiku' as const, cap: 0 };
  await markCapAlerted(env.DB, refusal);
  await markCapAlerted(env.DB, refusal);
  expect(await readLedger(env.DB, refusal.period)).toEqual([{ ...refusal, spent: 0, capAlerted: true }]);
});
