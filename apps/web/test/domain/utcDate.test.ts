import { expect, it } from 'vitest';
import {
  formatUtcDateTime,
  formatUtcDay,
  formatUtcMonth,
  formatUtcTime,
} from '../../src/domain/utcDate.js';

it('formats a UTC day with full month name', () => {
  expect(formatUtcDay('2026-12-27')).toBe('27 December 2026');
  expect(formatUtcDay('2026-01-01')).toBe('1 January 2026');
});

it('rejects an invalid UTC day', () => {
  expect(() => formatUtcDay('2026-02-30')).toThrow();
  expect(() => formatUtcDay('not-a-day')).toThrow();
});

it('formats a UTC month heading', () => {
  expect(formatUtcMonth('2026-12')).toBe('December 2026');
  expect(formatUtcMonth('2026-01')).toBe('January 2026');
});

it('rejects an invalid UTC month', () => {
  expect(() => formatUtcMonth('2026-13')).toThrow();
  expect(() => formatUtcMonth('2026-00')).toThrow();
});

it('formats a short UTC date and time', () => {
  expect(formatUtcDateTime(Date.UTC(2026, 11, 27, 14, 5))).toBe('27 Dec 2026, 14:05 UTC');
  expect(formatUtcDateTime(Date.UTC(2026, 0, 1, 0, 0))).toBe('1 Jan 2026, 00:00 UTC');
});

it('formats a UTC time with leading zeros', () => {
  expect(formatUtcTime(Date.UTC(2026, 11, 27, 14, 5))).toBe('14:05 UTC');
  expect(formatUtcTime(Date.UTC(2026, 11, 27, 0, 9))).toBe('00:09 UTC');
  expect(formatUtcTime(Date.UTC(2026, 11, 27, 23, 59))).toBe('23:59 UTC');
});
