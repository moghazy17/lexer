import type { Topic } from '@lexer/shared';
import type { FeedView } from '../domain/feedPath.js';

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

const pageSize = 30;

export const readerVisibleStory =
  'published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL';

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
  return `
    SELECT ${listedColumns}
    FROM stories
    WHERE ${readerVisibleStory} ${condition} ${view.topic ? 'AND topic = ?' : ''}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `;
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
