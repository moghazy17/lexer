import type { Topic } from '@lexer/shared';
import type { StoryItem } from '../domain/itemLabel.js';
import { numberSetting, type SettingRow } from './numberSetting.js';

export type AdminState = 'published' | 'unpublished' | 'hidden' | 'pinned';

export interface AdminStory {
  id: string;
  label: string;
  hasHeadline: boolean;
  lifecycle: 'active' | 'closed';
  isPublished: boolean;
  isPinned: boolean;
  isHidden: boolean;
  hotScore: number;
  verdict: { score: number; passes: boolean } | undefined;
  publishedBy: 'haiku' | 'free' | 'pin' | undefined;
  topic: Topic | undefined;
  sourceCount: number;
  itemCount: number;
  lastActivityAt: number;
  publishedAt: number | undefined;
}

export interface MergeCandidate extends AdminStory {
  summary: string | undefined;
  isMerged: boolean;
  items: StoryItem[];
}

interface AdminStoryRow {
  id: string;
  headline: string | null;
  summary: string | null;
  topic: Topic | null;
  state: 'active' | 'closed';
  hot_score: number;
  verdict_score: number | null;
  published_by: 'haiku' | 'free' | 'pin' | null;
  pinned: 0 | 1;
  hidden: 0 | 1;
  published_at: number | null;
  last_activity_at: number;
  merged_into: string | null;
  anchor_item_id: string;
}

interface CountRow {
  story_id: string;
  item_count: number;
  source_count: number;
}

interface AnchorRow {
  id: string;
  title: string;
}

interface FallbackTitleRow {
  story_id: string;
  title: string;
}

interface StoryDetails {
  anchors: Map<string, string>;
  fallbackTitles: Map<string, string>;
  counts: Map<string, CountRow>;
}

interface MergeItemRow {
  source_kind: StoryItem['sourceKind'];
  source_key: string;
  source_name: string;
  title: string;
  url: string | null;
  author: string | null;
}

const pageSize = 50;
const maxWords = 5;
const mergeItemLimit = 50;

const storyColumns = `
  stories.id, stories.headline, stories.summary, stories.topic, stories.state,
  stories.hot_score, stories.verdict_score, stories.published_by, stories.pinned,
  stories.hidden, stories.published_at, stories.last_activity_at, stories.merged_into,
  stories.anchor_item_id
`;

const listOrder = "CASE stories.state WHEN 'active' THEN 0 ELSE 1 END, stories.hot_score DESC, stories.last_activity_at DESC, stories.id";

const stateSql: Record<AdminState, string> = {
  published: 'AND stories.published_at IS NOT NULL AND stories.hidden = 0',
  unpublished: 'AND stories.published_at IS NULL AND stories.hidden = 0',
  hidden: 'AND stories.hidden = 1',
  pinned: 'AND stories.pinned = 1',
};

/**
 * Lists Stories for the admin page. A words search only looks at Stories that
 * are active now or Published, so a closed unpublished Story is found only
 * without words.
 */
export async function listAdminStories(
  db: D1Database,
  query: { state?: AdminState; words?: string; page: number },
): Promise<{ stories: AdminStory[]; hasNext: boolean }> {
  const words = searchWords(query.words);
  const offset = (query.page - 1) * pageSize;
  const [setting, listed] = await db.batch([
    db.prepare("SELECT value FROM settings WHERE key = 'relevance.pass_mark'"),
    db.prepare(listSql(query.state, words.length)).bind(
      ...listBinds(words, pageSize + 1, offset),
    ),
  ]);
  if (!setting || !listed) throw new Error('listAdminStories batch returned no result');
  const passMark = numberSetting('relevance.pass_mark', setting.results[0] as SettingRow | undefined);
  const rows = listed.results as AdminStoryRow[];
  const page = rows.slice(0, pageSize);
  const storyDetails = await loadDetails(db, page);
  return {
    stories: page.map(row => adminStory(row, storyDetails, passMark)),
    hasNext: rows.length > pageSize,
  };
}

export async function findMergePair(
  db: D1Database,
  storyId: string,
  otherId: string,
  now: number,
): Promise<{ closing: MergeCandidate; survivor: MergeCandidate; runInProgress: boolean } | undefined> {
  const [setting, stories, running] = await db.batch([
    db.prepare("SELECT value FROM settings WHERE key = 'relevance.pass_mark'"),
    db.prepare(`SELECT ${storyColumns} FROM stories WHERE id IN (?, ?)`).bind(storyId, otherId),
    db.prepare("SELECT 1 AS present FROM runs WHERE status = 'running' AND lease_until > ? LIMIT 1").bind(now),
  ]);
  if (!setting || !stories || !running) throw new Error('findMergePair batch returned no result');
  const passMark = numberSetting('relevance.pass_mark', setting.results[0] as SettingRow | undefined);
  const rows = stories.results as AdminStoryRow[];
  const closingRow = rows.find(row => row.id === storyId);
  const survivorRow = rows.find(row => row.id === otherId);
  if (!closingRow || !survivorRow) return undefined;
  const storyDetails = await loadDetails(db, [closingRow, survivorRow]);
  const [closingItems, survivorItems] = await Promise.all([
    loadMergeItems(db, closingRow.id),
    loadMergeItems(db, survivorRow.id),
  ]);
  return {
    closing: mergeCandidate(closingRow, storyDetails, closingItems, passMark),
    survivor: mergeCandidate(survivorRow, storyDetails, survivorItems, passMark),
    runInProgress: running.results.length > 0,
  };
}

function searchWords(words: string | undefined): string[] {
  if (words === undefined) return [];
  const trimmed = words.trim();
  if (trimmed === '') return [];
  return trimmed.split(/\s+/).slice(0, maxWords);
}

function listSql(state: AdminState | undefined, wordCount: number): string {
  const wordSql = Array.from({ length: wordCount }, () => `
    AND (
      instr(lower(stories.headline), lower(?)) > 0
      OR EXISTS (
        SELECT 1 FROM items
        WHERE items.story_id = stories.id
          AND items.removed_at IS NULL
          AND instr(lower(items.title), lower(?)) > 0
      )
    )
  `).join('');
  const searchScope = wordCount > 0 ? "AND (stories.state = 'active' OR stories.published_at IS NOT NULL)" : '';
  return `
    SELECT ${storyColumns}
    FROM stories
    WHERE stories.merged_into IS NULL
      ${state ? stateSql[state] : ''}
      ${searchScope}
      ${wordSql}
    ORDER BY ${listOrder}
    LIMIT ? OFFSET ?
  `;
}

function listBinds(words: string[], limit: number, offset: number): unknown[] {
  return [...words.flatMap(word => [word, word]), limit, offset];
}

async function loadDetails(
  db: D1Database,
  rows: AdminStoryRow[],
): Promise<StoryDetails> {
  if (rows.length === 0) {
    return { anchors: new Map(), fallbackTitles: new Map(), counts: new Map() };
  }
  const ids = rows.map(row => row.id);
  const marks = ids.map(() => '?').join(', ');
  const [anchors, counts] = await db.batch([
    db.prepare(`
      SELECT stories.id, items.title
      FROM stories
      JOIN items ON items.id = stories.anchor_item_id
      WHERE stories.id IN (${marks})
    `).bind(...ids),
    db.prepare(`
      SELECT items.story_id,
        COUNT(*) AS item_count,
        COUNT(DISTINCT CASE
          WHEN items.tracked_only = 0 THEN COALESCE(sources.publisher, sources.id)
        END) AS source_count
      FROM items
      JOIN sources ON sources.id = items.source_id
      WHERE items.story_id IN (${marks}) AND items.removed_at IS NULL
      GROUP BY items.story_id
    `).bind(...ids),
  ]);
  if (!anchors || !counts) throw new Error('admin Story details batch returned no result');
  const anchorTitles = new Map((anchors.results as AnchorRow[]).map(row => [row.id, row.title]));
  return {
    anchors: anchorTitles,
    fallbackTitles: await loadFallbackTitles(db, rows, anchorTitles),
    counts: new Map((counts.results as CountRow[]).map(row => [row.story_id, row])),
  };
}

async function loadFallbackTitles(
  db: D1Database,
  rows: AdminStoryRow[],
  anchors: Map<string, string>,
): Promise<Map<string, string>> {
  const ids = rows
    .filter(row => !row.headline && !anchors.get(row.id))
    .map(row => row.id);
  if (ids.length === 0) return new Map();
  const marks = ids.map(() => '?').join(', ');
  const { results } = await db.prepare(`
    SELECT items.story_id, items.title
    FROM items
    WHERE items.story_id IN (${marks})
      AND items.removed_at IS NULL
      AND items.title != ''
    ORDER BY items.first_seen_at, items.id
  `).bind(...ids).all<FallbackTitleRow>();
  const titles = new Map<string, string>();
  for (const row of results) {
    if (!titles.has(row.story_id)) titles.set(row.story_id, row.title);
  }
  return titles;
}

async function loadMergeItems(db: D1Database, storyId: string): Promise<StoryItem[]> {
  const { results } = await db.prepare(`
    SELECT
      sources.kind AS source_kind, items.source_key, sources.name AS source_name,
      items.title, items.url, items.author
    FROM items
    JOIN sources ON sources.id = items.source_id
    WHERE items.story_id = ? AND items.removed_at IS NULL
    ORDER BY items.first_seen_at, items.id
    LIMIT ?
  `).bind(storyId, mergeItemLimit).all<MergeItemRow>();
  return results.map(storyItem);
}

function storyItem(row: MergeItemRow): StoryItem {
  return {
    sourceKind: row.source_kind,
    sourceKey: row.source_key,
    sourceName: row.source_name,
    title: row.title,
    ...(row.url ? { url: row.url } : {}),
    ...(row.author ? { author: row.author } : {}),
  };
}

function adminStory(
  row: AdminStoryRow,
  storyDetails: StoryDetails,
  passMark: number,
): AdminStory {
  const counts = storyDetails.counts.get(row.id);
  return {
    id: row.id,
    label: storyLabel(
      row.id,
      row.headline,
      storyDetails.anchors.get(row.id),
      storyDetails.fallbackTitles.get(row.id),
    ),
    hasHeadline: Boolean(row.headline),
    lifecycle: row.state,
    isPublished: row.published_at !== null,
    isPinned: row.pinned === 1,
    isHidden: row.hidden === 1,
    hotScore: row.hot_score,
    verdict: row.verdict_score === null
      ? undefined
      : { score: row.verdict_score, passes: row.verdict_score >= passMark },
    publishedBy: row.published_by ?? undefined,
    topic: row.topic ?? undefined,
    sourceCount: counts?.source_count ?? 0,
    itemCount: counts?.item_count ?? 0,
    lastActivityAt: row.last_activity_at,
    publishedAt: row.published_at ?? undefined,
  };
}

function mergeCandidate(
  row: AdminStoryRow,
  storyDetails: StoryDetails,
  items: StoryItem[],
  passMark: number,
): MergeCandidate {
  return {
    ...adminStory(row, storyDetails, passMark),
    summary: row.summary ? row.summary : undefined,
    isMerged: row.merged_into !== null,
    items,
  };
}

function storyLabel(
  id: string,
  headline: string | null,
  anchorTitle: string | undefined,
  fallbackTitle: string | undefined,
): string {
  if (headline) return headline;
  if (anchorTitle) return anchorTitle;
  if (fallbackTitle) return fallbackTitle;
  return id;
}
