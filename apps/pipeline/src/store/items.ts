import { ulid } from 'ulid';
import { canonicalize } from '../domain/canonicalUrl.js';
import type { FetchResult, RawItem } from '../ports/source.js';
import type { SourceKind } from '../domain/types.js';
import { Db } from './db.js';

interface StoredItem { id: string; source_key: string; activity: number | null }
interface PersistInput { sourceId: string; sourceKind: SourceKind; runId: string; now: number; result: FetchResult }
const backfillAgeMs = 72 * 60 * 60_000;

export async function knownKeys(db: D1Database, sourceId: string, _now: number): Promise<ReadonlySet<string>> {
  const rows = await db.prepare('SELECT source_key FROM items WHERE source_id = ?')
    .bind(sourceId).all<{ source_key: string }>();
  return new Set(rows.results.map(row => row.source_key));
}

export async function listRecheck(db: D1Database): Promise<{ hnIds: string[]; hfModelIds: string[]; hfPaperIds: string[]; repos: string[] }> {
  const rows = await db.prepare(`SELECT src.kind, i.source_key, i.repo FROM items i
    JOIN sources src ON src.id = i.source_id
    JOIN stories s ON s.id = i.story_id WHERE s.state = 'active' AND i.removed_at IS NULL
    ORDER BY s.last_activity_at DESC, i.source_key`).all<{ kind: string; source_key: string; repo: string | null }>();
  return { hnIds: rows.results.filter(row => row.kind === 'hn').map(row => row.source_key),
    hfModelIds: rows.results.filter(row => row.kind === 'hf_models').map(row => row.source_key),
    hfPaperIds: rows.results.filter(row => row.kind === 'hf_papers').map(row => row.source_key),
    repos: [...new Set(rows.results.flatMap(row => row.repo ? [row.repo] : []))] };
}

function itemRow(item: RawItem, input: PersistInput, id: string): unknown[] {
  const identity = item.url ? canonicalize(item.url) : {};
  return [id, input.sourceId, item.sourceKey, item.url ?? null, identity.canonicalUrl ?? null,
    item.repo ?? identity.repo ?? null, item.hfModel ?? identity.hfModel ?? null,
    item.title, item.excerpt ?? null, input.sourceKind === 'x' ? item.author ?? null : null, item.publishedAt ?? null, input.now,
    item.publishedAt !== undefined && input.now - item.publishedAt > backfillAgeMs ? 1 : 0, item.trackedOnly ? 1 : 0];
}

function numericRaw(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '{}';
  return JSON.stringify(Object.fromEntries(Object.entries(raw).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))));
}

async function storedItems(db: D1Database, input: PersistInput): Promise<Map<string, StoredItem>> {
  const keys = [...new Set([...input.result.items.map(item => item.sourceKey),
    ...input.result.observations.map(observation => observation.sourceKey), ...input.result.removals])];
  const stored = new Map<string, StoredItem>();
  for (let offset = 0; offset < keys.length; offset += 99) {
    const chunk = keys.slice(offset, offset + 99);
    const rows = await db.prepare(`WITH selected_items AS (
      SELECT id, source_key FROM items WHERE source_id = ? AND source_key IN (${chunk.map(() => '?').join(', ')})
    ), latest_activity AS (
      SELECT item_id, activity, ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY observed_at DESC, run_id DESC) AS position
      FROM observations WHERE item_id IN (SELECT id FROM selected_items)
    ) SELECT i.id, i.source_key, o.activity FROM selected_items i
      LEFT JOIN latest_activity o ON o.item_id = i.id AND o.position = 1`)
      .bind(input.sourceId, ...chunk).all<StoredItem>();
    for (const row of rows.results) stored.set(row.source_key, row);
  }
  return stored;
}

export async function persistFetchResult(db: D1Database, input: PersistInput): Promise<{ newItems: number }> {
  const stored = await storedItems(db, input);
  const items = [...new Map(input.result.items.map(item => [item.sourceKey, item])).values()];
  const newItems = items.filter(item => !stored.has(item.sourceKey)).length;
  const batch = new Db(db);
  await upsertItems(batch, stored, { ...input, result: { ...input.result, items } });
  await persistActivity(batch, stored, input);
  const statements = removalStatements(db, input);
  if (input.sourceKind === 'hf_papers') statements.push(db.prepare(`INSERT INTO story_keys (kind, key, story_id)
    SELECT 'repo', repo, story_id FROM items WHERE source_id = ? AND repo IS NOT NULL AND story_id IS NOT NULL
      AND removed_at IS NULL ON CONFLICT DO NOTHING`).bind(input.sourceId));
  await batch.runBatch(statements);
  return { newItems };
}

async function upsertItems(batch: Db, stored: Map<string, StoredItem>, input: PersistInput): Promise<void> {
  const items = input.result.items;
  const itemRows = items.map(item => {
    const id = stored.get(item.sourceKey)?.id ?? ulid(input.now);
    if (!stored.has(item.sourceKey)) stored.set(item.sourceKey, { id, source_key: item.sourceKey, activity: null });
    return itemRow(item, input, id);
  });
  await batch.insertMany('items', ['id', 'source_id', 'source_key', 'url', 'canonical_url', 'repo', 'hf_model', 'title', 'excerpt', 'author', 'published_at', 'first_seen_at', 'backfill', 'tracked_only'], itemRows,
    `(source_id, source_key) DO UPDATE SET tracked_only = MIN(items.tracked_only, excluded.tracked_only),
      repo = CASE WHEN (SELECT kind FROM sources WHERE id = items.source_id) = 'hf_papers'
        THEN COALESCE(items.repo, excluded.repo) ELSE items.repo END`);
}

function removalStatements(db: D1Database, input: PersistInput): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < input.result.removals.length; offset += 98) {
    const keys = input.result.removals.slice(offset, offset + 98);
    statements.push(db.prepare(`UPDATE items SET removed_at = COALESCE(removed_at, ?), title = '', excerpt = NULL
      WHERE source_id = ? AND source_key IN (${keys.map(() => '?').join(', ')})`)
      .bind(input.now, input.sourceId, ...keys));
  }
  return statements;
}

async function persistActivity(batch: Db, stored: Map<string, StoredItem>, input: PersistInput): Promise<void> {
  const observations = input.result.observations.flatMap(observation => {
    const item = stored.get(observation.sourceKey);
    if (!item || item.activity === observation.activity || (input.sourceKind === 'x' && item.activity !== null)) return [];
    item.activity = observation.activity;
    return [[item.id, input.runId, input.now, observation.activity, numericRaw(observation.raw)]];
  });
  await batch.insertMany('observations', ['item_id', 'run_id', 'observed_at', 'activity', 'raw'], observations,
    '(item_id, run_id) DO UPDATE SET activity = excluded.activity, raw = excluded.raw');
  await batch.insertMany('star_snapshots', ['repo', 'run_id', 'observed_at', 'stars'],
    (input.result.starSnapshots ?? []).map(snapshot => [snapshot.repo, input.runId, input.now, snapshot.stars]),
    '(repo, run_id) DO UPDATE SET stars = excluded.stars');
}

export async function listTrackedRepos(db: D1Database, runId: string) {
  return db.prepare(`SELECT DISTINCT i.repo FROM items i LEFT JOIN stories s ON s.id = i.story_id
    WHERE i.repo IS NOT NULL AND i.removed_at IS NULL
      AND (s.state = 'active' OR (i.story_id IS NULL AND i.first_seen_at >= (SELECT started_at FROM runs WHERE id = ?)))
    ORDER BY s.last_activity_at DESC, i.repo`).bind(runId).all<{ repo: string }>();
}

/** New Items of one Source in one run, counted from D1 because a run that resumes after a crash has lost its counters. */
export async function countNewItems(db: D1Database, runId: string, sourceId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM items WHERE source_id = ?
    AND first_seen_at >= (SELECT started_at FROM runs WHERE id = ?)`).bind(sourceId, runId).first<{ count: number }>();
  return row?.count ?? 0;
}
