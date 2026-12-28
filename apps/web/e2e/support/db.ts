/// <reference types="node" />
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { persistDir } from './access.js';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const persistRoot = resolve(webRoot, persistDir);
const busyTimeoutMs = 10_000;
const visible = 'published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL';

let database: DatabaseSync | undefined;

function sqliteFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...sqliteFiles(path));
    else if (name.endsWith('.sqlite')) found.push(path);
  }
  return found;
}

function hasStoriesTable(path: string): boolean {
  const probe = new DatabaseSync(path, { readOnly: true, timeout: busyTimeoutMs });
  try {
    const row = probe.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'stories'`).get() as
      | { ok: number }
      | undefined;
    return row?.ok === 1;
  } finally {
    probe.close();
  }
}

/** The hashed D1 file under the persist folder; `metadata.sqlite` sits next to it and is not the database. */
function findDatabaseFile(): string {
  if (!existsSync(persistRoot)) {
    throw new Error(`Playwright database folder not found: ${persistRoot}`);
  }
  const sqlite = sqliteFiles(persistRoot);
  const matches = sqlite.filter(path => basename(path) !== 'metadata.sqlite' && hasStoriesTable(path));
  if (matches.length === 1) return matches[0]!;
  const listed = sqlite.length === 0 ? '(none)' : sqlite.join(', ');
  throw new Error(
    `Could not find the Playwright D1 SQLite file under ${persistRoot}. `
    + `Expected one database with a stories table beside metadata.sqlite. Found: ${listed}`,
  );
}

function testDatabase(): DatabaseSync {
  if (database) return database;
  const path = findDatabaseFile();
  const db = new DatabaseSync(path, { timeout: busyTimeoutMs });
  const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
  if (journal.journal_mode !== 'wal') {
    db.close();
    throw new Error(`Playwright D1 file is not in WAL mode (${journal.journal_mode}): ${path}`);
  }
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
  database = db;
  return db;
}

function closeDatabase(): void {
  database?.close();
  database = undefined;
}

process.on('exit', closeDatabase);

/** Rows from one statement on the Playwright database. */
export function querySql<T>(sql: string): T[] {
  return testDatabase().prepare(sql).all().map(row => ({ ...row })) as T[];
}

export function queryOne<T>(sql: string): T {
  const rows = querySql<T>(sql);
  const row = rows[0];
  if (row === undefined) throw new Error(`expected one row: ${sql}`);
  return row;
}

/** Writes to the Playwright database. Preview reads the same WAL file. */
export function executeSql(sql: string): void {
  testDatabase().exec(sql);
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
