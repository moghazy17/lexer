import type { Topic } from '@lexer/shared';
import { archivePath, parseDay, parseTopic } from '../domain/feedPath.js';
import { listArchiveDay, listArchiveDays, type ArchiveDay, type ListedStory } from '../store/readerStories.js';

const monthNames = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export interface ArchiveMonth {
  key: string;
  label: string;
  days: { day: string; href: string; label: string; count: number }[];
}

export interface ArchiveDayReady {
  day: string;
  topic?: Topic;
  heading: string;
  stories: ListedStory[];
  previousHref?: string;
  nextHref?: string;
}

export type ArchiveDayOutcome =
  | { kind: 'missing' }
  | { kind: 'ready'; page: ArchiveDayReady };

export function utcDayLabel(day: string): string {
  const range = parseDay(day);
  if (!range) throw new Error(`Archive day ${day} is not a UTC day`);
  const date = new Date(range.start);
  const month = monthNames[date.getUTCMonth()];
  if (!month) throw new Error(`Archive day ${day} has no month`);
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`;
}

export function groupArchiveMonths(days: readonly ArchiveDay[]): ArchiveMonth[] {
  const months: ArchiveMonth[] = [];
  for (const entry of days) {
    const key = entry.day.slice(0, 7);
    const current = months[months.length - 1];
    const day = {
      day: entry.day,
      href: archivePath({ day: entry.day }),
      label: utcDayLabel(entry.day),
      count: entry.count,
    };
    if (current?.key === key) current.days.push(day);
    else {
      const month = monthNames[Number(key.slice(5, 7)) - 1];
      if (!month) throw new Error(`Archive month ${key} is not a UTC month`);
      months.push({ key, label: `${month} ${key.slice(0, 4)}`, days: [day] });
    }
  }
  return months;
}

export async function loadArchiveIndex(db: D1Database): Promise<ArchiveMonth[]> {
  return groupArchiveMonths(await listArchiveDays(db));
}

export async function loadArchiveDay(
  db: D1Database,
  dayValue: string,
  topicValue?: string,
): Promise<ArchiveDayOutcome> {
  const range = parseDay(dayValue);
  if (!range) return { kind: 'missing' };
  const topic = topicValue === undefined ? undefined : parseTopic(topicValue);
  if (topicValue !== undefined && !topic) return { kind: 'missing' };

  const days = await listArchiveDays(db);
  const index = days.findIndex(entry => entry.day === dayValue);
  if (index === -1) return { kind: 'missing' };

  const stories = await listArchiveDay(db, range, topic);
  const newer = days[index - 1];
  const older = days[index + 1];
  return {
    kind: 'ready',
    page: {
      day: dayValue,
      ...(topic ? { topic } : {}),
      heading: `${utcDayLabel(dayValue)} UTC`,
      stories,
      ...(older ? { previousHref: archivePath({ day: older.day, topic }) } : {}),
      ...(newer ? { nextHref: archivePath({ day: newer.day, topic }) } : {}),
    },
  };
}
