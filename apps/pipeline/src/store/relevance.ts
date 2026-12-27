import type { RelevanceItem } from '../domain/relevancePrompt.js';
import type { StoredVerdict } from '../domain/relevanceVerdict.js';
import type { RunStats } from './runs.js';

interface CandidateRow {
  storyId: string; hot: number; relevant: number;
  score: number | null; scoreVersion: string | null; version: string | null;
  stale: number; failures: number; savedThisRun: number; items: string | null;
}

export type CandidateScore = { storyId: string; hot: number; relevant: boolean };
export type RelevanceProgress = { noAnswerStoryIds: string[]; repliesWithoutVerdicts: number; capPeriod?: string };
export type RelevanceStats = RunStats & { candidates?: CandidateScore[]; relevanceProgress?: RelevanceProgress };
export type RelevanceCandidate = CandidateScore & { verdict: StoredVerdict; savedThisRun: boolean; items: RelevanceItem[] };

const eligible = "s.state = 'active' AND s.hidden = 0 AND s.pinned = 0 AND s.merged_into IS NULL AND s.published_at IS NULL";

export async function loadRelevanceCandidates(db: D1Database, candidates: readonly CandidateScore[], startedAt: number) {
  if (candidates.length === 0) return { candidates: [], savedVerdictCount: 0 };
  // Count saved answers even if an Admin change since the last attempt drops a Story.
  const { results } = await db.prepare(`SELECT s.id AS storyId, json_extract(c.value, '$.hot') AS hot,
    json_extract(c.value, '$.relevant') AS relevant, s.verdict_score AS score, s.verdict_score_version AS scoreVersion,
    s.verdict_version AS version, s.verdict_stale AS stale, s.verdict_failures AS failures,
    COALESCE(s.verdict_at >= ?1, 0) AS savedThisRun,
    CASE WHEN ${eligible} THEN (
      SELECT json_group_array(json_object('id', i.id, 'firstSeenAt', i.first_seen_at, 'title', i.title, 'excerpt', i.excerpt,
        'canonicalUrl', COALESCE(i.canonical_url, i.url), 'sourceName', src.name,
        'isFounding', json(CASE WHEN i.id = s.anchor_item_id THEN 'true' ELSE 'false' END)))
      FROM items i JOIN sources src ON src.id = i.source_id
      WHERE i.story_id = s.id AND i.removed_at IS NULL AND i.text_cleared_at IS NULL
    ) END AS items
    FROM json_each(?2) c JOIN stories s ON s.id = json_extract(c.value, '$.storyId')
    WHERE (${eligible}) OR s.verdict_at >= ?1 ORDER BY hot DESC, s.id`).bind(startedAt, JSON.stringify(candidates)).all<CandidateRow>();
  const eligibleCandidates = results.flatMap<RelevanceCandidate>(row => row.items === null ? [] : [{
    storyId: row.storyId, hot: row.hot, relevant: row.relevant === 1, savedThisRun: row.savedThisRun === 1,
    verdict: { score: row.score ?? undefined, scoreVersion: row.scoreVersion ?? undefined,
      version: row.version ?? undefined, stale: row.stale === 1, failures: row.failures },
    items: JSON.parse(row.items) as RelevanceItem[],
  }]);
  return { candidates: eligibleCandidates, savedVerdictCount: results.reduce((count, row) => count + row.savedThisRun, 0) };
}

export async function saveRelevanceVerdict(db: D1Database, storyId: string, now: number, verdict: StoredVerdict): Promise<void> {
  await db.prepare(`UPDATE stories SET verdict_score = ?, verdict_score_version = ?, verdict_version = ?,
    verdict_at = ?, verdict_stale = ?, verdict_failures = ? WHERE id = ?`)
    .bind(verdict.score ?? null, verdict.scoreVersion ?? null, verdict.version ?? null, now, Number(verdict.stale), verdict.failures, storyId).run();
}

export interface RelevancePublication { storyId: string; by: 'haiku' | 'free' }

export async function checkpointRelevanceProgress(db: D1Database, runId: string, progress: RelevanceProgress): Promise<void> {
  await db.prepare("UPDATE runs SET stats = json_set(stats, '$.relevanceProgress', json(?)) WHERE id = ? AND stage = 'matched'")
    .bind(JSON.stringify(progress), runId).run();
}

export async function finishRelevance(
  { db, runId, now, stats }: { db: D1Database; runId: string; now: number; stats: RunStats },
  publications: readonly RelevancePublication[],
): Promise<void> {
  const rows = JSON.stringify(publications);
  const { relevanceProgress: _progress, ...finalStats } = stats;
  // Use the same eligibility in both statements so an Admin change during a check cannot add a summary need.
  const [checkpoint] = await db.batch<{ stats: string }>([
    db.prepare(`WITH eligible AS (
      SELECT s.id FROM json_each(?) p JOIN stories s ON s.id = json_extract(p.value, '$.storyId')
      WHERE ${eligible} ORDER BY p.key
    )
    UPDATE runs SET stage = 'scored', stats = (
      SELECT json_set(?, '$.storiesPublished', ? + (SELECT count(*) FROM eligible), '$.summaryNeeds',
        (SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(?)
          UNION ALL
          SELECT json_object('storyId', id, 'need', 'first') FROM eligible
        )))
    ) WHERE id = ? RETURNING stats`)
      .bind(rows, JSON.stringify(finalStats), stats.storiesPublished ?? 0, JSON.stringify(stats.summaryNeeds ?? []), runId),
    ...(publications.length ? [db.prepare(`UPDATE stories AS s SET published_at = ?, published_by = json_extract(p.value, '$.by')
      FROM json_each(?) p WHERE s.id = json_extract(p.value, '$.storyId') AND ${eligible}`).bind(now, rows)] : []),
  ]);
  delete stats.relevanceProgress;
  Object.assign(stats, JSON.parse(checkpoint!.results[0]!.stats));
}
