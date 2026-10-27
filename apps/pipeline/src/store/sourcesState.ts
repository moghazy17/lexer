import type { SourceKind } from '../domain/types.js';
export interface RssState {
  readonly etag?: string;
  readonly lastModified?: string;
}

export interface WatchlistState {
  readonly handle: string;
  readonly xUserId?: string;
  readonly sinceId?: string;
}

export async function readRssState(db: D1Database, id: string): Promise<RssState> {
  const row = await db.prepare('SELECT etag, last_modified FROM sources WHERE id = ?')
    .bind(id)
    .first<{ etag: string | null; last_modified: string | null }>();
  return {
    ...(row?.etag ? { etag: row.etag } : {}),
    ...(row?.last_modified ? { lastModified: row.last_modified } : {}),
  };
}

export async function writeRssState(db: D1Database, id: string, state: RssState): Promise<void> {
  await db.prepare('UPDATE sources SET etag = ?, last_modified = ? WHERE id = ?')
    .bind(state.etag ?? null, state.lastModified ?? null, id)
    .run();
}

export async function readWatchlistState(db: D1Database): Promise<WatchlistState[]> {
  const result = await db.prepare('SELECT handle, x_user_id, since_id FROM watchlist ORDER BY handle')
    .all<{ handle: string; x_user_id: string | null; since_id: string | null }>();
  return result.results.map((row) => ({
    handle: row.handle,
    ...(row.x_user_id ? { xUserId: row.x_user_id } : {}),
    ...(row.since_id ? { sinceId: row.since_id } : {}),
  }));
}

export async function writeWatchlistState(db: D1Database, state: WatchlistState): Promise<void> {
  await db.prepare('UPDATE watchlist SET x_user_id = ?, since_id = ? WHERE handle = ?')
    .bind(state.xUserId ?? null, state.sinceId ?? null, state.handle)
    .run();
}

export interface SourceRow {
  id: string; kind: SourceKind; url: string | null; publisher: string | null;
  etag: string | null; last_modified: string | null;
}

export async function listEnabledSources(db: D1Database) {
  return db.prepare('SELECT id, kind, url, publisher, etag, last_modified FROM sources WHERE enabled = 1 ORDER BY id').all<SourceRow>();
}
