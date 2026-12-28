import { isStoryId, type Topic } from '@lexer/shared';
import type { Bump } from '../domain/bumpTimeline.js';
import type { FeedView } from '../domain/feedPath.js';
import type { StoryItem } from '../domain/itemLabel.js';
import type { FeedStory } from '../feeds/types.js';

export interface ListedStory {
  id: string;
  headline: string;
  summary: string | undefined;
  topic: Topic;
  isHot: boolean;
  isPinned: boolean;
  sourceCount: number;
  publishedAt: number;
  lastActivityAt: number;
}

export interface ArchiveDay {
  day: string;
  count: number;
}

export interface SitemapStory {
  id: string;
  publishedAt: number;
  lastActivityAt: number;
}

export interface StoryPage extends ListedStory {
  items: StoryItem[];
  bumps: Bump[];
  previous?: { id: string; headline: string };
}

export type StoryPageResult =
  | { kind: 'story'; story: StoryPage }
  | { kind: 'moved'; id: string }
  | { kind: 'missing' };

interface ListedStoryRow {
  id: string;
  headline: string;
  summary: string | null;
  topic: Topic;
  state: 'active' | 'closed';
  hot_score: number;
  pinned: 0 | 1;
  published_at: number;
  last_activity_at: number;
  source_count: number;
}

interface StoryPageRow extends ListedStoryRow {
  requested_id: string;
  requested_merged_into: string | null;
  resolved_merged_into: string | null;
  page_visible: 0 | 1;
  previous_id: string | null;
  previous_headline: string | null;
  previous_visible: 0 | 1 | null;
}

interface ArchiveDayRow {
  day: string;
  count: number;
}

interface FeedStoryRow {
  id: string;
  headline: string;
  summary: string | null;
  topic: Topic;
  published_at: number;
}

interface SitemapStoryRow {
  id: string;
  published_at: number;
  last_activity_at: number;
}

interface StoryItemRow {
  source_kind: StoryItem['sourceKind'];
  source_key: string;
  source_name: string;
  title: string;
  url: string | null;
  author: string | null;
}

interface BumpSourceRow {
  at: number;
  reason: Bump['reason'];
  run_id: string;
  source_name: string | null;
}

const pageSize = 30;
const archiveDayCap = 500;
export const sitemapPageSize = 10_000;
// Bad Merge rows can cycle; the walk must stop even then.
const mergeWalkLimit = 32;

/** The one rule for which Stories readers may see (FR-001), as SQL for a table or its alias. */
function readerVisible(table: 'stories' | 'previous'): string {
  return `${table}.published_at IS NOT NULL AND ${table}.hidden = 0
    AND ${table}.merged_into IS NULL AND ${table}.headline IS NOT NULL`;
}

function visibleStoriesSql(columns: string, clauses = ''): string {
  return `
    SELECT ${columns}
    FROM stories
    WHERE ${readerVisible('stories')}
    ${clauses}
  `;
}

const sourceCount = `(
  SELECT COUNT(DISTINCT COALESCE(sources.publisher, sources.id))
  FROM items
  JOIN sources ON sources.id = items.source_id
  WHERE items.story_id = stories.id AND items.removed_at IS NULL AND items.tracked_only = 0
)`;

const listedColumns = `
  stories.id, stories.headline, stories.summary, stories.topic, stories.state,
  stories.hot_score, stories.pinned, stories.published_at, stories.last_activity_at,
  ${sourceCount} AS source_count
`;

const hotFeed = {
  condition: "AND (state = 'active' OR pinned = 1)",
  order: 'pinned DESC, hot_score DESC, published_at DESC, id',
};
const latest = { condition: '', order: 'published_at DESC, id' };

function listedStory(row: ListedStoryRow, hotLevel: number): ListedStory {
  return {
    id: row.id,
    headline: row.headline,
    summary: row.summary ? row.summary : undefined,
    topic: row.topic,
    isHot: row.state === 'active' && row.hot_score >= hotLevel,
    isPinned: row.pinned === 1,
    sourceCount: row.source_count,
    publishedAt: row.published_at,
    lastActivityAt: row.last_activity_at,
  };
}

function parseHotLevel(value: string | undefined): number {
  if (value === undefined) throw new Error('missing setting: hot.badge');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('setting hot.badge must be a JSON number');
  }
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    throw new Error('setting hot.badge must be a JSON number');
  }
  return parsed;
}

function feedSql(view: FeedView): string {
  const { condition, order } = view.tab === 'hot' ? hotFeed : latest;
  return visibleStoriesSql(
    listedColumns,
    `${condition} ${view.topic ? 'AND topic = ?' : ''} ORDER BY ${order} LIMIT ? OFFSET ?`,
  );
}

export async function listFeed(
  db: D1Database,
  view: FeedView,
): Promise<{ stories: ListedStory[]; hasNext: boolean }> {
  const offset = (view.page - 1) * pageSize;
  const statement = view.topic
    ? db.prepare(feedSql(view)).bind(view.topic, pageSize + 1, offset)
    : db.prepare(feedSql(view)).bind(pageSize + 1, offset);
  const [setting, listed] = await db.batch([
    db.prepare("SELECT value FROM settings WHERE key = 'hot.badge'"),
    statement,
  ]);
  if (!setting || !listed) throw new Error('listFeed batch returned no result');
  const level = parseHotLevel((setting.results[0] as { value: string } | undefined)?.value);
  const rows = listed.results as ListedStoryRow[];
  return {
    stories: rows.slice(0, pageSize).map(row => listedStory(row, level)),
    hasNext: rows.length > pageSize,
  };
}

export async function findStoryPage(db: D1Database, id: string): Promise<StoryPageResult> {
  if (!isStoryId(id)) return { kind: 'missing' };
  const [resolved, setting, items, bumps] = await db.batch([
    db.prepare(storyPageSql).bind(id),
    db.prepare("SELECT value FROM settings WHERE key = 'hot.badge'"),
    db.prepare(storyItemsSql).bind(id, id),
    db.prepare(storyBumpsSql).bind(id),
  ]);
  if (!resolved || !setting || !items || !bumps) throw new Error('findStoryPage batch returned no result');
  const row = resolved.results[0] as StoryPageRow | undefined;
  if (!row || row.resolved_merged_into !== null) return { kind: 'missing' };
  if (row.requested_merged_into !== null) {
    return row.page_visible === 1 ? { kind: 'moved', id: row.id } : { kind: 'missing' };
  }
  if (row.page_visible !== 1) return { kind: 'missing' };
  const level = parseHotLevel((setting.results[0] as { value: string } | undefined)?.value);
  const previous = previousStory(row);
  return {
    kind: 'story',
    story: {
      ...listedStory(row, level),
      items: (items.results as StoryItemRow[]).map(storyItem),
      bumps: storyBumps(bumps.results as BumpSourceRow[]),
      ...(previous ? { previous } : {}),
    },
  };
}

const storyPageSql = `
  WITH RECURSIVE
  requested AS (
    SELECT id, merged_into FROM stories WHERE id = ?
  ),
  merge_walk AS (
    SELECT id, merged_into, 0 AS depth FROM requested
    UNION ALL
    SELECT stories.id, stories.merged_into, merge_walk.depth + 1
    FROM merge_walk
    JOIN stories ON stories.id = merge_walk.merged_into
    WHERE merge_walk.merged_into IS NOT NULL AND merge_walk.depth < ${mergeWalkLimit}
  ),
  merge_end AS (
    SELECT id, merged_into FROM merge_walk ORDER BY depth DESC LIMIT 1
  ),
  page AS (
    SELECT
      requested.id AS requested_id,
      requested.merged_into AS requested_merged_into,
      merge_end.merged_into AS resolved_merged_into,
      stories.id, stories.headline, stories.summary, stories.topic, stories.state,
      stories.hot_score, stories.pinned, stories.published_at,
      stories.last_activity_at, stories.previous_story_id,
      ${sourceCount} AS source_count,
      (${readerVisible('stories')}) AS page_visible
    FROM requested
    JOIN merge_end
    JOIN stories ON stories.id = merge_end.id
  ),
  prev_walk AS (
    SELECT stories.id, stories.merged_into, 0 AS depth
    FROM page
    JOIN stories ON stories.id = page.previous_story_id
    UNION ALL
    SELECT stories.id, stories.merged_into, prev_walk.depth + 1
    FROM prev_walk
    JOIN stories ON stories.id = prev_walk.merged_into
    WHERE prev_walk.merged_into IS NOT NULL AND prev_walk.depth < ${mergeWalkLimit}
  ),
  prev_end AS (
    SELECT id, merged_into FROM prev_walk ORDER BY depth DESC LIMIT 1
  )
  SELECT
    page.requested_id, page.requested_merged_into, page.resolved_merged_into,
    page.id, page.headline, page.summary, page.topic, page.state, page.hot_score,
    page.pinned, page.published_at, page.last_activity_at, page.source_count, page.page_visible,
    previous.id AS previous_id, previous.headline AS previous_headline,
    (previous.id != page.id AND ${readerVisible('previous')}) AS previous_visible
  FROM page
  LEFT JOIN prev_end
  LEFT JOIN stories AS previous ON previous.id = prev_end.id
`;

const storyItemsSql = `
  SELECT
    sources.kind AS source_kind, items.source_key, sources.name AS source_name,
    items.title, items.url, items.author,
    items.first_seen_at AS first_seen_at, items.id AS item_id
  FROM items
  JOIN sources ON sources.id = items.source_id
  WHERE items.story_id = ? AND items.removed_at IS NULL AND sources.kind != 'x'
  UNION ALL
  SELECT
    sources.kind, items.source_key, sources.name, '', items.url, items.author,
    items.first_seen_at, items.id
  FROM items
  JOIN sources ON sources.id = items.source_id
  WHERE items.story_id = ? AND items.removed_at IS NULL AND sources.kind = 'x'
  ORDER BY first_seen_at, item_id
`;

const storyBumpsSql = `
  SELECT bumps.at, bumps.reason, bumps.run_id, sources.name AS source_name
  FROM bumps
  LEFT JOIN json_each(bumps.sources)
  LEFT JOIN sources ON sources.id = json_each.value
  WHERE bumps.story_id = ?
  ORDER BY bumps.at DESC, bumps.run_id DESC, json_each.key
`;

function previousStory(row: StoryPageRow): { id: string; headline: string } | undefined {
  if (row.previous_visible !== 1 || !row.previous_id || !row.previous_headline) return undefined;
  return { id: row.previous_id, headline: row.previous_headline };
}

function storyItem(row: StoryItemRow): StoryItem {
  return {
    sourceKind: row.source_kind,
    sourceKey: row.source_key,
    sourceName: row.source_name,
    title: row.title,
    ...(row.url ? { url: row.url } : {}),
    ...(row.author ? { author: row.author } : {}),
  };
}

const archiveDaysSql = visibleStoriesSql(
  "strftime('%Y-%m-%d', published_at / 1000, 'unixepoch') AS day, COUNT(*) AS count",
  'GROUP BY day ORDER BY day DESC',
);

function archiveDaySql(topic: Topic | undefined): string {
  return visibleStoriesSql(
    listedColumns,
    `AND published_at >= ? AND published_at < ? ${topic ? 'AND topic = ?' : ''} ORDER BY published_at DESC, id LIMIT ?`,
  );
}

const recentStoriesSql = visibleStoriesSql(
  'id, headline, summary, topic, published_at',
  'ORDER BY published_at DESC, id LIMIT ?',
);

const visibleStoryCountSql = visibleStoriesSql('COUNT(*) AS count');

// Reverse scan of stories_latest_idx (published_at DESC, id) keeps older Stories in their file without sorting.
const sitemapStoriesSql = visibleStoriesSql(
  'id, published_at, last_activity_at',
  'ORDER BY published_at ASC, id DESC LIMIT ? OFFSET ?',
);

export async function listRecent(db: D1Database, limit: number): Promise<FeedStory[]> {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const { results } = await db.prepare(recentStoriesSql).bind(limit).all<FeedStoryRow>();
  return results.map(row => ({
    id: row.id,
    headline: row.headline,
    ...(row.summary ? { summary: row.summary } : {}),
    topic: row.topic,
    publishedAt: row.published_at,
  }));
}

export async function countSitemapFiles(db: D1Database, filesOf = sitemapPageSize): Promise<number> {
  const row = await db.prepare(visibleStoryCountSql).first<{ count: number }>();
  const count = row?.count ?? 0;
  return count === 0 ? 0 : Math.ceil(count / filesOf);
}

export async function listSitemapStories(
  db: D1Database,
  file: number,
  filesOf = sitemapPageSize,
): Promise<SitemapStory[]> {
  if (!Number.isInteger(file) || file < 1) return [];
  const offset = (file - 1) * filesOf;
  const { results } = await db.prepare(sitemapStoriesSql).bind(filesOf, offset).all<SitemapStoryRow>();
  return results.map(row => ({
    id: row.id,
    publishedAt: row.published_at,
    lastActivityAt: row.last_activity_at,
  }));
}

export async function listArchiveDays(db: D1Database): Promise<ArchiveDay[]> {
  const { results } = await db.prepare(archiveDaysSql).all<ArchiveDayRow>();
  return results.map(row => ({ day: row.day, count: row.count }));
}

export async function listArchiveDay(
  db: D1Database,
  day: { start: number; end: number },
  topic?: Topic,
): Promise<ListedStory[]> {
  const statement = topic
    ? db.prepare(archiveDaySql(topic)).bind(day.start, day.end, topic, archiveDayCap + 1)
    : db.prepare(archiveDaySql(topic)).bind(day.start, day.end, archiveDayCap + 1);
  const [setting, listed] = await db.batch([
    db.prepare("SELECT value FROM settings WHERE key = 'hot.badge'"),
    statement,
  ]);
  if (!setting || !listed) throw new Error('listArchiveDay batch returned no result');
  const rows = listed.results as ListedStoryRow[];
  if (rows.length > archiveDayCap) {
    throw new Error(`Archive day has more than ${archiveDayCap} Stories`);
  }
  const level = parseHotLevel((setting.results[0] as { value: string } | undefined)?.value);
  return rows.map(row => listedStory(row, level));
}

function storyBumps(rows: BumpSourceRow[]): Bump[] {
  const bumps: { at: number; reason: Bump['reason']; runId: string; sources: string[] }[] = [];
  for (const row of rows) {
    const current = bumps[bumps.length - 1];
    if (!current || current.runId !== row.run_id) {
      bumps.push({
        at: row.at,
        reason: row.reason,
        runId: row.run_id,
        sources: row.source_name ? [row.source_name] : [],
      });
    } else if (row.source_name) {
      current.sources.push(row.source_name);
    }
  }
  return bumps.map(({ at, reason, sources }) => ({ at, reason, sources }));
}
