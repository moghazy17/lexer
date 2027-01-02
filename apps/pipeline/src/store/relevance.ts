import { DAY_MS, SAFETY_FAIL_SIGNS, SAFETY_FIRST_RECHECK_MS, SAFETY_LAST_RECHECK_MS, SAFETY_PUBLISHED_WINDOW_MS } from '../domain/safety.js';
import { ulid } from 'ulid';
import type { RelevanceAnswer, RelevanceItem } from '../domain/relevancePrompt.js';
import type { StoredVerdict } from '../domain/relevanceVerdict.js';
import type { SelectedToday, StorySelection } from '../domain/selection.js';
import type { SourceKind } from '../domain/types.js';
import type { RunStats } from './runs.js';

export type CandidateScore = { storyId: string; hot: number };
export type VerdictSave = { storyId: string; verdict: StoredVerdict };
export type RelevanceProgress = {
  noAnswerStoryIds: string[];
  capPeriod?: string;
  pendingVerdicts?: VerdictSave[];
  safety?: { first: number; rechecks: number; checked: number; failed: number; noAnswerIds: string[]; recoveredIds: string[] };
};
export type RelevanceStats = RunStats & { candidates?: CandidateScore[]; relevanceProgress?: RelevanceProgress };

interface CandidateRow extends CandidateScore {
  eligible: number; pinned: number; createdAt: number; lastItemJoinedAt: number;
  score: number | null; scoreVersion: string | null; version: string | null;
  kind: RelevanceAnswer['kind'] | null; unsafe: number;
  stale: number; failures: number; savedThisRun: number;
  signs: number | null; safetyAt: number | null; repos: string;
}
export type RelevanceCandidate = CandidateRow & { verdict: StoredVerdict; repoKeys: string[] };
export type CheckItem = RelevanceItem & { storyId: string; sourceKind: SourceKind; hfModel: string | null };

export const liveSetting = `COALESCE((SELECT CASE WHEN json_valid(value)
  THEN json_type(value) IN ('integer', 'real') AND json_extract(value, '$') = 1 ELSE 0 END
  FROM settings WHERE key = 'publish.live'), 0)`;
export const eligibleWhenLive = (live: string) => `s.state = 'active' AND s.hidden = 0 AND s.merged_into IS NULL AND s.published_at IS NULL
  AND (s.selected_at IS NULL OR (s.pinned = 1 AND ${live} AND (${liveSetting})))`;

export async function loadScoreCheckpoint(db: D1Database, runId: string, live: boolean) {
  const eligible = eligibleWhenLive('?2');
  const checkpoint = await db.prepare(`WITH run AS (
    SELECT stage, stats, started_at FROM runs WHERE id = ?1
  ), candidate_ids AS (
    SELECT json_extract(c.value, '$.storyId') AS id, json_extract(c.value, '$.hot') AS hot
    FROM run r JOIN json_each(r.stats, '$.candidates') c WHERE r.stage = 'matched'
  ), paths AS (
    SELECT story_id, json_group_array(repo ORDER BY repo) AS repos FROM (
      SELECT DISTINCT story_id, lower(repo) AS repo FROM items
      WHERE repo IS NOT NULL AND removed_at IS NULL AND story_id IN (SELECT id FROM candidate_ids)
    ) GROUP BY story_id
  )
  SELECT r.stage, r.stats, r.started_at AS startedAt, (
    SELECT json_group_array(json_object(
      'storyId', s.id, 'hot', c.hot, 'eligible', ${eligible}, 'pinned', s.pinned,
      'createdAt', s.created_at, 'lastItemJoinedAt', MAX(
        COALESCE((SELECT MAX(b.at) FROM bumps b WHERE b.story_id = s.id AND b.reason = 'new_item'), 0),
        COALESCE((SELECT MAX(i.first_seen_at) FROM items i WHERE i.story_id = s.id), 0)
      ),
      'score', s.verdict_score, 'scoreVersion', s.verdict_score_version, 'version', s.verdict_version,
      'kind', s.verdict_kind, 'unsafe', s.verdict_unsafe, 'stale', s.verdict_stale, 'failures', s.verdict_failures,
      'savedThisRun', COALESCE(s.verdict_at >= r.started_at, 0), 'signs', s.safety_signs, 'safetyAt', s.safety_at,
      'repos', COALESCE(p.repos, '[]')
    ) ORDER BY c.hot DESC, s.id)
    FROM candidate_ids c JOIN stories s ON s.id = c.id LEFT JOIN paths p ON p.story_id = s.id
  ) AS verdicts FROM run r`).bind(runId, Number(live))
    .first<{ stage: string | null; stats: string; startedAt: number; verdicts: string }>();
  const rows: CandidateRow[] = checkpoint ? JSON.parse(checkpoint.verdicts) : [];
  return {
    stage: checkpoint?.stage,
    startedAt: checkpoint?.startedAt,
    stats: (checkpoint ? JSON.parse(checkpoint.stats) : {}) as RelevanceStats,
    candidates: rows.filter(row => row.eligible).map((row): RelevanceCandidate => ({
      ...row, repoKeys: (JSON.parse(row.repos) as string[]),
      verdict: { answer: row.kind && row.score !== null ? { kind: row.kind, score: row.score, unsafe: !!row.unsafe } : undefined,
        scoreVersion: row.scoreVersion ?? undefined, version: row.version ?? undefined, stale: !!row.stale, failures: row.failures, unsafe: !!row.unsafe },
    })),
    savedVerdictCount: rows.reduce((count, row) => count + row.savedThisRun, 0),
  };
}

const hasText = "i.removed_at IS NULL AND i.text_cleared_at IS NULL AND (trim(i.title) <> '' OR trim(i.excerpt) <> '')";

export async function loadCheckItems(db: D1Database, ids: readonly string[], limit: number): Promise<Map<string, CheckItem[]>> {
  const grouped = new Map<string, CheckItem[]>();
  if (ids.length === 0 || limit === 0) return grouped;
  const { results } = await db.prepare(`WITH pending AS (
    SELECT p.value AS id, p.key AS priority FROM json_each(?) p
    WHERE EXISTS (SELECT 1 FROM items i WHERE i.story_id = p.value AND ${hasText})
    ORDER BY priority LIMIT ?
  )
  SELECT p.id AS storyId, i.id, i.first_seen_at AS firstSeenAt, i.title, i.excerpt,
    COALESCE(i.canonical_url, i.url) AS canonicalUrl, src.name AS sourceName,
    src.kind AS sourceKind, i.hf_model AS hfModel, i.id = s.anchor_item_id AS isFounding
  FROM pending p JOIN stories s ON s.id = p.id JOIN items i ON i.story_id = p.id JOIN sources src ON src.id = i.source_id
  WHERE ${hasText} ORDER BY p.priority, isFounding DESC, firstSeenAt DESC, i.id`).bind(JSON.stringify(ids), limit)
    .all<Omit<CheckItem, 'isFounding'> & { isFounding: number }>();
  for (const row of results) {
    if (!grouped.has(row.storyId)) grouped.set(row.storyId, []);
    grouped.get(row.storyId)!.push({ ...row, isFounding: !!row.isFounding });
  }
  return grouped;
}

export interface SafetySave { storyId: string; signs: number }

export async function saveSafetyWave(db: D1Database, runId: string, now: number, saves: readonly SafetySave[], progress: RelevanceProgress): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE stories SET safety_signs = json_extract(j.value, '$.signs'), safety_at = ?
      FROM json_each(?) j WHERE stories.id = json_extract(j.value, '$.storyId')`).bind(now, JSON.stringify(saves)),
    progressStatement(db, runId, progress),
  ]);
}

function progressStatement(db: D1Database, runId: string, progress: RelevanceProgress): D1PreparedStatement {
  return db.prepare("UPDATE runs SET stats = json_set(stats, '$.relevanceProgress', json(?)) WHERE id = ? AND stage = 'matched'")
    .bind(JSON.stringify(progress), runId);
}

export async function checkpointRelevanceProgress(db: D1Database, runId: string, progress: RelevanceProgress): Promise<void> {
  await progressStatement(db, runId, progress).run();
}

export async function saveVerdictWave(db: D1Database, runId: string, now: number, progress: RelevanceProgress): Promise<void> {
  const saves = (progress.pendingVerdicts ?? []).map(({ storyId, verdict }) => [
    storyId, verdict.answer?.kind ?? null, verdict.answer?.score ?? null, Number(verdict.unsafe),
    verdict.scoreVersion ?? null, verdict.version ?? null, Number(verdict.stale), verdict.failures,
  ]);
  const { pendingVerdicts: _pending, ...checkpoint } = progress;
  await db.batch([
    ...(saves.length ? [db.prepare(`UPDATE stories SET verdict_kind = json_extract(j.value, '$[1]'),
      verdict_score = json_extract(j.value, '$[2]'), verdict_unsafe = json_extract(j.value, '$[3]'),
      verdict_score_version = json_extract(j.value, '$[4]'), verdict_version = json_extract(j.value, '$[5]'),
      verdict_stale = json_extract(j.value, '$[6]'), verdict_failures = json_extract(j.value, '$[7]'), verdict_at = ?
      FROM json_each(?) j WHERE stories.id = json_extract(j.value, '$[0]')`).bind(now, JSON.stringify(saves))] : []),
    progressStatement(db, runId, checkpoint),
  ]);
  delete progress.pendingVerdicts;
}

export async function loadSelectionSources(db: D1Database, ids: readonly string[], now: number) {
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const { results } = await db.prepare(`SELECT s.id AS storyId, src.id AS sourceId, src.kind AS sourceKind,
    s.selected_as AS kind, s.headline, s.selected_at >= ?2 AND s.selected_at < ?3 AS today
    FROM stories s JOIN items i ON i.id = s.anchor_item_id JOIN sources src ON src.id = i.source_id
    WHERE s.id IN (SELECT value FROM json_each(?1)) OR (s.selected_at >= ?2 AND s.selected_at < ?3)`)
    .bind(JSON.stringify(ids), dayStart, dayStart + DAY_MS).all<Omit<SelectedToday, 'kind'> & { storyId: string; headline: string | null; kind: SelectedToday['kind'] | null; today: number }>();
  return { byStory: new Map(results.map(row => [row.storyId, row])), selectedToday: results.filter((row): row is typeof row & SelectedToday => !!row.today && row.kind !== null) };
}

type HeadlineItem = { storyId: string; title: string; sourceKind: SourceKind };

export async function loadHeadlineItems(db: D1Database, ids: readonly string[]): Promise<Map<string, HeadlineItem[]>> {
  const grouped = new Map<string, HeadlineItem[]>();
  if (!ids.length) return grouped;
  const { results } = await db.prepare(`SELECT i.story_id AS storyId, i.title, src.kind AS sourceKind
    FROM json_each(?) p JOIN stories s ON s.id = p.value JOIN items i ON i.story_id = s.id JOIN sources src ON src.id = i.source_id
    WHERE ${hasText} AND NULLIF(trim(s.headline), '') IS NULL AND src.kind <> 'x'
    ORDER BY i.id <> s.anchor_item_id, i.first_seen_at DESC, i.id`).bind(JSON.stringify(ids))
    .all<HeadlineItem>();
  for (const row of results) {
    if (!grouped.has(row.storyId)) grouped.set(row.storyId, []);
    grouped.get(row.storyId)!.push(row);
  }
  return grouped;
}

type SelectionRow = StorySelection & { headline?: string; heldForHeadline?: boolean };

export const safeToPublish = (failSigns: string) => `s.verdict_unsafe = 0 AND (
  s.safety_at IS NOT NULL AND s.safety_signs < ${failSigns} OR NOT EXISTS (
    SELECT 1 FROM items repo_item WHERE repo_item.story_id = s.id AND repo_item.removed_at IS NULL AND repo_item.repo IS NOT NULL))`;

const selections = (failSigns: string) => `WITH eligible AS (
  SELECT s.id, s.summary_mode, p.key AS priority, i.source_id AS sourceId, json_extract(p.value, '$.reason') AS reason,
    CASE WHEN trim(s.headline) <> '' THEN s.headline ELSE NULLIF(trim(json_extract(p.value, '$.headline')), '') END AS headline,
    ?3 AND (${liveSetting}) AS live, json_extract(p.value, '$.heldForHeadline') AS held
  FROM json_each(?2) p JOIN stories s ON s.id = json_extract(p.value, '$.storyId')
  JOIN items i ON i.id = s.anchor_item_id
  WHERE ${eligibleWhenLive('?3')} AND s.pinned = (json_extract(p.value, '$.reason') = 'pin')
    AND ${safeToPublish(failSigns)}
), selected AS (SELECT * FROM eligible WHERE NOT COALESCE(held, 0) AND (NOT live OR headline IS NOT NULL) ORDER BY priority)`;

export async function finishRelevance(
  { db, runId, now, stats }: { db: D1Database; runId: string; now: number; stats: RunStats },
  choices: readonly SelectionRow[], live: boolean,
): Promise<void> {
  const rows = JSON.stringify(choices);
  const { relevanceProgress, ...finalStats } = stats as RelevanceStats;
  // Both statements use current eligibility and the current live switch within the same transaction.
  const [checkpoint] = await db.batch<{ stats: string }>([
    db.prepare(`${selections('?7')}
      UPDATE runs SET stage = 'scored', stats = json_set(?4,
        '$.storiesPublished', (SELECT count(*) FROM selected WHERE live),
        '$.heldForHeadline', (SELECT count(*) FROM eligible WHERE live AND headline IS NULL),
        '$.safetyStopped', (
          SELECT count(*) FROM json_each(?4, '$.candidates') c
          JOIN stories s ON s.id = json_extract(c.value, '$.storyId')
          WHERE ${eligibleWhenLive('?3')} AND (s.verdict_unsafe = 1 OR
            s.id IN (SELECT value FROM json_each(?6)) OR
            ((s.safety_at IS NULL OR s.safety_signs IS NULL OR s.safety_signs >= ?7)
              AND EXISTS (SELECT 1 FROM items repo_item WHERE repo_item.story_id = s.id AND repo_item.removed_at IS NULL AND repo_item.repo IS NOT NULL)))
        ),
        '$.selected', json_object(
          'find', (SELECT count(*) FROM selected WHERE reason = 'find'),
          'news', (SELECT count(*) FROM selected WHERE reason = 'news'),
          'pin', (SELECT count(*) FROM selected WHERE reason = 'pin'),
          'bySource', (SELECT json_group_object(sourceId, total) FROM (SELECT sourceId, count(*) AS total FROM selected GROUP BY sourceId))),
        '$.summaryNeeds', (SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(?5)
          UNION ALL
          SELECT json_object('storyId', id, 'need', 'first') FROM selected WHERE live AND summary_mode IN ('none', 'links_only')
          UNION ALL
          SELECT json_object('storyId', id, 'need', 'held', 'reason', reason) FROM eligible WHERE live AND held AND headline IS NULL
        )))
      WHERE id = ?1 RETURNING stats`)
      .bind(runId, rows, Number(live), JSON.stringify(finalStats), JSON.stringify(stats.summaryNeeds ?? []),
        JSON.stringify(relevanceProgress?.safety?.noAnswerIds ?? []), SAFETY_FAIL_SIGNS),
    ...(choices.length ? [db.prepare(`${selections('?4')}
      UPDATE stories AS s SET selected_at = ?1, selected_as = p.reason,
        published_at = CASE WHEN p.live THEN ?1 END,
        published_by = CASE WHEN p.live THEN CASE WHEN p.reason = 'pin' THEN 'pin' ELSE 'haiku' END END,
        headline = CASE WHEN p.live THEN p.headline ELSE s.headline END
      FROM selected p WHERE s.id = p.id`).bind(now, rows, Number(live), SAFETY_FAIL_SIGNS)] : []),
  ]);
  delete stats.relevanceProgress;
  Object.assign(stats, JSON.parse(checkpoint!.results[0]!.stats));
}

export type PublishedSafetyStory = {
  storyId: string; publishedAt: number; signs: number | null; safetyAt: number | null; unsafe: boolean; repos: string[];
};
type LaterSafetyProgress = { attemptedIds: string[]; checked: number; failed: number };
type PublishedSafetySave = Pick<PublishedSafetyStory, 'storyId' | 'publishedAt' | 'safetyAt'> & { signs: number; failed: boolean };
const laterEligibility = "s.published_at IS NOT NULL AND s.hidden = 0 AND s.merged_into IS NULL";

export async function loadPublishedSafetyChecks(db: D1Database, runId: string, now: number, retentionCutoff: number) {
  const row = await db.prepare(`WITH due AS MATERIALIZED (
    SELECT s.id, s.published_at, s.safety_signs, s.safety_at, s.verdict_unsafe FROM stories s WHERE ${laterEligibility} AND s.published_at <= ?2 - ?4
      -- A repo that never answers must not hold a place among the 20 checks for good.
      AND s.published_at > ?2 - ?5
      AND (s.safety_at IS NULL OR s.safety_at < s.published_at + ?6)
  )
  SELECT EXISTS (SELECT 1 FROM stories WHERE state = 'closed' AND closed_at <= ?3) AS pruningDue,
    json_extract(r.stats, '$.laterSafetyProgress') AS progress, (
    SELECT json_group_array(json_object(
      'storyId', s.id, 'publishedAt', s.published_at, 'signs', s.safety_signs, 'safetyAt', s.safety_at,
      'unsafe', json(CASE WHEN s.verdict_unsafe THEN 'true' ELSE 'false' END), 'repos', json(k.repos)
    ) ORDER BY s.published_at, s.id)
    FROM due s JOIN (
      SELECT story_id, json_group_array(repo ORDER BY repo) AS repos FROM (
        SELECT DISTINCT story_id, lower(repo) AS repo FROM items
        WHERE repo IS NOT NULL AND removed_at IS NULL AND story_id IN (SELECT id FROM due)
      ) GROUP BY story_id
    ) k ON k.story_id = s.id
  ) AS stories FROM runs r WHERE r.id = ?1`).bind(runId, now, retentionCutoff, SAFETY_FIRST_RECHECK_MS, SAFETY_PUBLISHED_WINDOW_MS, SAFETY_LAST_RECHECK_MS).first<{ progress: string | null; stories: string; pruningDue: number }>();
  return {
    pruningDue: row?.pruningDue !== 0,
    stories: row ? JSON.parse(row.stories) as PublishedSafetyStory[] : [],
    progress: row?.progress ? JSON.parse(row.progress) as LaterSafetyProgress : { attemptedIds: [], checked: 0, failed: 0 },
  };
}

export async function savePublishedSafetyWave(db: D1Database, runId: string, now: number, progress: LaterSafetyProgress, checks: readonly PublishedSafetySave[]) {
  const eligible = `${laterEligibility} AND s.id = json_extract(j.value, '$.storyId')
    AND s.published_at = json_extract(j.value, '$.publishedAt') AND s.safety_at IS json_extract(j.value, '$.safetyAt')`;
  const rows = JSON.stringify(checks.map(check => ({ ...check, alertId: check.failed ? ulid() : undefined })));
  // The alert and the Hide use the same eligibility snapshot in one transaction.
  await db.batch([
    ...(checks.some(check => check.failed) ? [db.prepare(`INSERT INTO alerts (id, kind, subject, opened_at, resolved_at, payload)
      SELECT json_extract(j.value, '$.alertId'), 'repo_unsafe', s.id, ?1, ?1,
        json_object('kind', 'repo_unsafe', 'subject', s.id, 'openedAt', ?1,
          'headline', COALESCE(NULLIF(trim(s.headline), ''), 'Story ' || s.id))
      FROM json_each(?2) j JOIN stories s ON ${eligible} WHERE json_extract(j.value, '$.failed')
      ON CONFLICT DO NOTHING`).bind(now, rows)] : []),
    ...(checks.length ? [db.prepare(`UPDATE stories AS s SET safety_signs = json_extract(j.value, '$.signs'),
      safety_at = ?1, hidden = json_extract(j.value, '$.failed')
      FROM json_each(?2) j WHERE ${eligible}`).bind(now, rows)] : []),
    db.prepare("UPDATE runs SET stats = json_set(stats, '$.laterSafetyProgress', json(?)) WHERE id = ?")
      .bind(JSON.stringify(progress), runId),
  ]);
}
