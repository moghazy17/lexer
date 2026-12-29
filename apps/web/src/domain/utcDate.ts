import { parseDay } from './feedPath.js';

const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatUtcDay(day: string): string {
  const range = parseDay(day);
  if (!range) throw new Error(`Invalid UTC day: ${day}`);
  const date = new Date(range.start);
  const month = FULL_MONTHS[date.getUTCMonth()];
  if (!month) throw new Error(`Invalid UTC day: ${day}`);
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`;
}

export function formatUtcMonth(monthKey: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthKey);
  if (!match) throw new Error(`Invalid UTC month: ${monthKey}`);
  const month = FULL_MONTHS[Number(match[2]) - 1];
  if (!month) throw new Error(`Invalid UTC month: ${monthKey}`);
  return `${month} ${match[1]}`;
}

export function formatUtcTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hours}:${minutes} UTC`;
}

export function formatUtcDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const month = SHORT_MONTHS[date.getUTCMonth()] ?? '';
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}, ${formatUtcTime(timestamp)}`;
}
