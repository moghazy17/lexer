import { executeTestSql } from './access.js';

interface WranglerResult<T> {
  results?: T[];
  success?: boolean;
}

const ansi = /\u001b\[[0-9;]*m/g;
const visible = 'published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL';
const cache = new Map<string, unknown[]>();

/** Drop cached SELECT rows after a write to the Playwright database. */
export function clearQueryCache(): void {
  cache.clear();
}

/** Rows from one local D1 statement on the Playwright database. SQL must be one line: Windows cmd splits on newlines. */
export function querySql<T>(sql: string): T[] {
  if (sql.includes('\n') || sql.includes('%')) throw new Error(`SQL must be one line and contain no %: ${sql}`);
  const cached = cache.get(sql);
  if (cached) return cached as T[];
  const stdout = executeTestSql(sql).replace(ansi, '');
  const start = stdout.indexOf('[');
  if (start === -1) throw new Error(`wrangler d1 execute returned no JSON: ${stdout}`);
  const parsed = JSON.parse(stdout.slice(start)) as WranglerResult<T>[];
  const first = parsed[0];
  if (!first?.success || !first.results) throw new Error(`wrangler d1 execute failed: ${stdout}`);
  cache.set(sql, first.results);
  return first.results;
}

export function queryOne<T>(sql: string): T {
  const rows = querySql<T>(sql);
  const row = rows[0];
  if (row === undefined) throw new Error(`expected one row: ${sql}`);
  return row;
}

export function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function utcDay(publishedAt: number): string {
  return new Date(publishedAt).toISOString().slice(0, 10);
}

export function hotFeedIds(topic?: string): string[] {
  const topicClause = topic ? ` AND topic = ${sqlString(topic)}` : '';
  return querySql<{ id: string }>(
    `SELECT id FROM stories WHERE ${visible} AND (state = 'active' OR pinned = 1)${topicClause} ORDER BY pinned DESC, hot_score DESC, published_at DESC, id`,
  ).map(row => row.id);
}

export function latestIds(topic?: string): string[] {
  const topicClause = topic ? ` AND topic = ${sqlString(topic)}` : '';
  return querySql<{ id: string }>(
    `SELECT id FROM stories WHERE ${visible}${topicClause} ORDER BY published_at DESC, id`,
  ).map(row => row.id);
}

export function archiveDayIds(day: string, topic?: string): string[] {
  const start = Date.parse(`${day}T00:00:00Z`);
  const topicClause = topic ? ` AND topic = ${sqlString(topic)}` : '';
  return querySql<{ id: string }>(
    `SELECT id FROM stories WHERE ${visible} AND published_at >= ${start} AND published_at < ${start + 86_400_000}${topicClause} ORDER BY published_at DESC, id`,
  ).map(row => row.id);
}

export function archiveDays(): string[] {
  const days = new Set(querySql<{ published_at: number }>(
    `SELECT published_at FROM stories WHERE ${visible} ORDER BY published_at DESC`,
  ).map(row => utcDay(row.published_at)));
  return [...days];
}

export function hotLevel(): number {
  const row = queryOne<{ value: string }>(`SELECT value FROM settings WHERE key = 'hot.badge'`);
  const level = JSON.parse(row.value) as unknown;
  if (typeof level !== 'number') throw new Error('hot.badge is not a number');
  return level;
}

export function storyHeadline(id: string): string {
  return queryOne<{ headline: string }>(`SELECT headline FROM stories WHERE id = ${sqlString(id)}`).headline;
}

export function storySummary(id: string): string | null {
  return queryOne<{ summary: string | null }>(`SELECT summary FROM stories WHERE id = ${sqlString(id)}`).summary;
}

export function listedStoryIds(html: string): string[] {
  return [...html.matchAll(/data-story-id="([^"]+)"/g)].map(match => match[1]!);
}

export function feedPagePath(tab: 'hot' | 'latest', page: number, topic?: string): string {
  const prefix = tab === 'latest' ? '/latest' : '';
  const topicPath = topic ? `/topics/${topic.toLowerCase()}` : '';
  if (page === 1) return `${prefix}${topicPath}` || '/';
  return `${prefix}${topicPath}/page/${page}`;
}
