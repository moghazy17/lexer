import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { readRssState, readWatchlistState, writeRssState, writeWatchlistState } from '../../src/store/sourcesState.js';
describe('source state', () => {
  it('persists RSS validators and X account cursors in D1', async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO sources (id, kind, name) VALUES ('rss:test', 'rss', 'Test')").run();
    await writeRssState(env.DB, 'rss:test', { etag: 'e', lastModified: 'l' }); expect(await readRssState(env.DB, 'rss:test')).toEqual({ etag: 'e', lastModified: 'l' });
    await env.DB.prepare("INSERT OR REPLACE INTO watchlist (handle, added_at) VALUES ('alice', 0)").run(); await writeWatchlistState(env.DB, { handle: 'alice', xUserId: '1', sinceId: '2' }); expect(await readWatchlistState(env.DB)).toContainEqual({ handle: 'alice', xUserId: '1', sinceId: '2' });
  });
});
