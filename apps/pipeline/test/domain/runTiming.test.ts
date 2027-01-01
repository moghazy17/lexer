import { expect, it } from 'vitest';
import { canStartManualRun } from '../../src/domain/runTiming.js';

const utc = (time: string) => Date.parse(`2027-01-01T${time}Z`);

it.each([
  { scenario: 'no previous run', now: '19:07:00', last: null, allowed: true },
  { scenario: 'one millisecond before the gap', now: '18:29:59.999', last: '18:00:00', allowed: false },
  { scenario: 'exactly 30 minutes after a start', now: '18:30:00', last: '18:00:00', allowed: true },
  { scenario: 'exactly 30 minutes before a slot', now: '20:30:00', last: '19:00:00', allowed: true },
  { scenario: 'one millisecond inside the slot window', now: '20:30:00.001', last: '19:00:00', allowed: false },
  { scenario: 'on the scheduled slot', now: '21:00:00', last: '19:00:00', allowed: false },
  { scenario: 'inside the window before midnight UTC', now: '23:45:00', last: '22:00:00', allowed: false },
])('$scenario allows a manual run: $allowed', ({ now, last, allowed }) => {
  const start = utc(now);
  expect(canStartManualRun(start, last === null ? null : utc(last))).toBe(allowed);
});
