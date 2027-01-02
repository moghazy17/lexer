import { DAY_MS, SAFETY_FAIL_SIGNS } from '../domain/safety.js';
import { hasDailySelectionRoom, type SelectedToday, type SelectionLimits, type SelectionReason } from '../domain/selection.js';
import type { Summary, SummaryKind } from '../domain/summary.js';
import type { SummaryAttemptState } from '../domain/summaryAttempts.js';
import type { SourceKind } from '../domain/types.js';
import { eligibleWhenLive, liveSetting, safeToPublish } from './relevance.js';
import type { RunStats } from './runs.js';

type Mode = 'haiku' | 'fallback' | 'links_only';
type Counts = Record<'written' | 'rejected' | 'deferred', Record<Mode, number>>;
export type SummaryCounts = Counts & {
  private: Record<keyof Counts, number>;
  corrections: { asked: number; succeeded: number };
  unusable: Record<string, number>;
  stopped: number;
};
export type SummaryProgress = {
  counts: SummaryCounts;
  handled: string[];
  requested: number;
  noAnswers: Record<'haiku' | 'fallback', number>;
};

export interface StoryNeed {
  storyId: string;
  need: 'first' | 'rewrite' | 'upgrade' | 'held' | 'private';
  reason: SelectionReason | null;
  hasSummary: number;
  headline: string | null;
  summaryMode: Mode | 'none';
  alreadySummarized: number;
  kind: SummaryKind;
  sources: string[];
  attempt: SummaryAttemptState;
}

const writable = "s.state = 'active' AND s.hidden = 0 AND s.merged_into IS NULL";
const anchorSource = 'JOIN items anchor ON anchor.id = s.anchor_item_id JOIN sources src ON src.id = anchor.source_id';

export async function listSummaryNeeds(db: D1Database, runId: string, needs: RunStats[string]) {
  const row = await db.prepare(`WITH run AS (
    SELECT started_at, stats FROM runs WHERE id = ?1
  ), needs AS (
    SELECT json_extract(value, '$.storyId') AS id, json_extract(value, '$.need') AS need,
      json_extract(value, '$.reason') AS reason FROM json_each(?2)
    UNION ALL
    SELECT s.id, 'private', NULL FROM stories s
    WHERE NOT (${liveSetting}) AND ${writable} AND s.selected_at IS NOT NULL AND s.published_at IS NULL AND s.summary IS NULL
  ), storiesWithNeeds AS (
    SELECT s.*, n.need, n.reason, CASE n.need WHEN 'private' THEN 2 WHEN 'held' THEN 1 ELSE 0 END AS priority
    FROM needs n JOIN stories s ON s.id = n.id WHERE ${writable}
  )
  SELECT (SELECT json_group_array(json_object(
    'storyId', s.id, 'need', s.need, 'reason', s.reason, 'hasSummary', s.summary IS NOT NULL,
    'headline', s.headline, 'summaryMode', s.summary_mode,
    'kind', CASE WHEN s.verdict_kind = 'find' THEN 'find' ELSE 'other' END,
    'alreadySummarized', COALESCE(s.summarized_at >= (SELECT started_at FROM run), 0),
    'attempt', json_object('haikuFailures', s.summary_failures, 'fallbackFailures', s.summary_fallback_failures,
      'failureVersion', s.summary_failure_version, 'failureSources', json(s.summary_failure_sources)),
    'sources', json((SELECT json_group_array(identity ORDER BY identity) FROM (
      SELECT DISTINCT COALESCE(src.publisher, src.id) AS identity FROM items i JOIN sources src ON src.id = i.source_id
      WHERE i.story_id = s.id AND i.tracked_only = 0 AND i.removed_at IS NULL
    )))) ORDER BY s.priority, s.hot_score DESC, s.id) FROM storiesWithNeeds s) AS needs,
    (SELECT json_object('summaryProgress', json_extract(stats, '$.summaryProgress'),
      'storiesPublished', json_extract(stats, '$.storiesPublished'), 'selected', json_extract(stats, '$.selected'))
      FROM run WHERE json_type(stats, '$.summaryProgress') = 'object') AS checkpoint`)
    .bind(runId, JSON.stringify(needs))
    .first<{ needs: string; checkpoint: string | null }>();
  const { needs: rows, checkpoint } = row!;
  return { results: JSON.parse(rows) as StoryNeed[], checkpoint: checkpoint ? JSON.parse(checkpoint) as RunStats : undefined };
}

export async function listSummaryItems(db: D1Database, storyId: string) {
  return db.prepare(`SELECT i.title, i.excerpt, i.repo, i.hf_model AS hfModel, s.kind AS sourceKind, i.source_key AS sourceKey
    FROM items i JOIN sources s ON s.id = i.source_id
    WHERE i.story_id = ? AND i.removed_at IS NULL AND i.text_cleared_at IS NULL ORDER BY i.first_seen_at, i.id`)
    .bind(storyId).all<{ title: string; excerpt: string | null; repo: string | null; hfModel: string | null; sourceKind: SourceKind; sourceKey: string }>();
}

interface SummaryWrite {
  attempt: SummaryAttemptState;
  output?: { mode: Mode; summary: Summary };
}

interface SaveResult {
  story: StoryNeed;
  write?: SummaryWrite;
  progress: SummaryProgress;
  limits: SelectionLimits;
}

type SaveContext = { db: D1Database; runId: string; now: number; stats: RunStats };

const dailySelection = (start: string, end: string) => `(SELECT json_group_array(
  json_object('kind', s.selected_as, 'sourceId', src.id, 'sourceKind', src.kind) ORDER BY s.id)
  FROM stories s ${anchorSource} WHERE s.selected_at >= ${start} AND s.selected_at < ${end} AND s.selected_as IS NOT NULL)`;

interface HeldSelection {
  sourceId: string;
  sourceKind: SourceKind;
  selectedToday: string;
}

function loadHeldSelection(db: D1Database, storyId: string, dayStart: number): Promise<HeldSelection | null> {
  return db.prepare(`SELECT src.id AS sourceId, src.kind AS sourceKind, ${dailySelection('?2', '?3')} AS selectedToday
    FROM stories s ${anchorSource} WHERE s.id = ?1 AND ${writable} AND s.published_at IS NULL`)
    .bind(storyId, dayStart, dayStart + DAY_MS).first<HeldSelection>();
}

const summaryFields = `headline = CASE WHEN ?2 IS NOT NULL THEN ?3 ELSE s.headline END,
  summary = CASE WHEN ?2 IS NOT NULL THEN ?4 ELSE s.summary END,
  topic = CASE WHEN ?2 IS NOT NULL THEN ?5 ELSE s.topic END,
  key_names = CASE WHEN ?2 IS NOT NULL THEN ?6 ELSE s.key_names END,
  summary_mode = COALESCE(?2, s.summary_mode),
  summary_sources = CASE WHEN ?2 IS NOT NULL THEN ?7 ELSE s.summary_sources END, summarized_at = ?8,
  summary_failures = ?9, summary_fallback_failures = ?10, summary_failure_version = ?11, summary_failure_sources = ?12`;

function summaryValues(story: StoryNeed, write: SummaryWrite, now: number) {
  const { output, attempt } = write;
  return [story.storyId, output?.mode ?? null, output?.summary.headline ?? null,
    output?.mode === 'links_only' ? null : output?.summary.summary ?? null, output?.summary.topic ?? null,
    JSON.stringify(output?.summary.key_names ?? []), JSON.stringify(story.sources),
    now, attempt.haikuFailures, attempt.fallbackFailures, attempt.failureVersion, JSON.stringify(attempt.failureSources)];
}

function progressStatement(ctx: SaveContext, progress: SummaryProgress, missed?: SummaryProgress) {
  return ctx.db.prepare(`UPDATE runs SET stats = json_set(stats, '$.summaryProgress',
    json(COALESCE(CASE WHEN changes() = 0 THEN ?3 END, ?1))) WHERE id = ?2`)
    .bind(JSON.stringify(progress), ctx.runId, missed ? JSON.stringify(missed) : null);
}

function heldSummaryStatement(ctx: SaveContext, values: ReturnType<typeof summaryValues>, held: HeldSelection,
  options: { reason: SelectionReason; dayStart: number }) {
  return ctx.db.prepare(`WITH choice AS MATERIALIZED (
    SELECT s.id, (${liveSetting}) AND (${eligibleWhenLive('1')}) AND ${safeToPublish('?13')}
      AND s.pinned = (?14 = 'pin') AS publish
    FROM stories s ${anchorSource} WHERE s.id = ?1 AND src.id = ?15 AND src.kind = ?16
      AND ${dailySelection('?17', '?18')} = ?19
  )
  UPDATE stories AS s SET ${summaryFields},
    selected_at = CASE WHEN p.publish THEN ?8 ELSE s.selected_at END,
    selected_as = CASE WHEN p.publish THEN ?14 ELSE s.selected_as END,
    published_at = CASE WHEN p.publish THEN ?8 END,
    published_by = CASE WHEN p.publish THEN CASE WHEN ?14 = 'pin' THEN 'pin' ELSE 'haiku' END END
  FROM choice p WHERE s.id = p.id AND ${writable} AND s.published_at IS NULL`)
    .bind(...values, SAFETY_FAIL_SIGNS, options.reason, held.sourceId, held.sourceKind,
      options.dayStart, options.dayStart + DAY_MS, held.selectedToday);
}

function heldProgressStatement(ctx: SaveContext, result: SaveResult, selection: SelectedToday) {
  return ctx.db.prepare(`UPDATE runs SET stats = json_set(
    CASE WHEN EXISTS (SELECT 1 FROM stories WHERE id = ?5 AND published_at = ?6) THEN json_set(stats,
      '$.storiesPublished', COALESCE(json_extract(stats, '$.storiesPublished'), 0) + 1,
      '$.selected', json_patch(COALESCE(json_extract(stats, '$.selected'), '{}'), json_object(
        ?2, COALESCE(json_extract(stats, '$.selected.' || ?2), 0) + 1,
        'bySource', json_object(?3, COALESCE((SELECT value FROM json_each(stats, '$.selected.bySource') WHERE key = ?3), 0) + 1))))
    ELSE stats END, '$.summaryProgress', json(?1))
    WHERE id = ?4 AND changes() = 1
    RETURNING stats`)
    .bind(JSON.stringify(result.progress), selection.kind, selection.sourceId, ctx.runId, result.story.storyId, ctx.now);
}

async function saveHeldSummary(ctx: SaveContext, result: SaveResult, write: SummaryWrite,
  { reason, missed }: { reason: SelectionReason; missed: SummaryProgress }): Promise<boolean> {
  const dayStart = Math.floor(ctx.now / DAY_MS) * DAY_MS;
  const values = summaryValues(result.story, write, ctx.now);
  // D1 cannot run the selection function inside a transaction. Retry if its inputs changed before the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const held = await loadHeldSelection(ctx.db, result.story.storyId, dayStart);
    if (!held) break;
    const selection = { kind: reason, sourceId: held.sourceId, sourceKind: held.sourceKind };
    if (!hasDailySelectionRoom(selection, JSON.parse(held.selectedToday) as SelectedToday[], result.limits)) break;
    const [updated, checkpoint] = await ctx.db.batch<{ stats: string }>([
      heldSummaryStatement(ctx, values, held, { reason, dayStart }),
      heldProgressStatement(ctx, result, selection),
    ]);
    if (!updated!.meta.changes) continue;
    const row = checkpoint!.results[0];
    if (row) {
      const { selected, storiesPublished } = JSON.parse(row.stats) as RunStats;
      if (selected !== undefined) ctx.stats.selected = selected;
      if (storiesPublished !== undefined) ctx.stats.storiesPublished = storiesPublished;
    }
    return true;
  }
  return saveOrdinarySummary(ctx, result, write, missed);
}

function progressWithoutWrite(result: SaveResult): SummaryProgress {
  const { story, write, progress } = result;
  const mode = write?.output?.mode;
  if (!mode) return progress;
  const counts = structuredClone(progress.counts);
  if (story.need === 'private') counts.private.written--;
  else counts.written[mode]--;
  return { ...progress, counts };
}

async function saveOrdinarySummary(ctx: SaveContext, result: SaveResult, write: SummaryWrite, missed: SummaryProgress): Promise<boolean> {
  const { story, progress } = result;
  const scope = story.need === 'private' ? 'AND s.published_at IS NULL AND s.selected_at IS NOT NULL AND s.summary IS NULL'
    : story.need === 'held' ? 'AND s.published_at IS NULL' : '';
  const [saved] = await ctx.db.batch([
    ctx.db.prepare(`UPDATE stories AS s SET ${summaryFields} WHERE s.id = ?1 AND ${writable} ${scope}`)
      .bind(...summaryValues(story, write, ctx.now)),
    progressStatement(ctx, progress, missed),
  ]);
  return !!saved!.meta.changes;
}

export async function saveSummaryResult(ctx: SaveContext, result: SaveResult): Promise<void> {
  const { story, write, progress } = result;
  const missed = progressWithoutWrite(result);
  if (!write) await progressStatement(ctx, progress).run();
  else {
    const saved = story.need === 'held' && story.reason && write.output
      ? await saveHeldSummary(ctx, result, write, { reason: story.reason, missed })
      : await saveOrdinarySummary(ctx, result, write, missed);
    if (!saved) progress.counts = missed.counts;
  }
  ctx.stats.summaryProgress = structuredClone(progress);
}
