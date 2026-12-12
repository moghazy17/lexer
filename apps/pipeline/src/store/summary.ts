import type { SourceKind } from '../domain/types.js';
import type { Summary } from '../domain/summary.js';
import type { RunStats } from './runs.js';

type Mode = 'haiku' | 'fallback' | 'links_only';
export interface StoryNeed { storyId: string; need: 'first' | 'rewrite' | 'upgrade'; state: string; summary: string | null; headline: string | null; summaryFailures: number; alreadySummarized: number; summaryMode: Mode | 'none' }

export async function saveSummary(db: D1Database, input: { storyId: string; sources: string[]; now: number; mode: Mode; summary: Summary }): Promise<void> {
  const { storyId, sources, now, mode, summary } = input;
  await db.prepare(`UPDATE stories SET headline = ?, summary = ?, topic = ?, key_names = ?, summary_mode = ?,
    summary_sources = ?, summarized_at = ?, summary_failures = CASE WHEN ? = 'links_only' THEN summary_failures ELSE 0 END
    WHERE id = ? AND hidden = 0`)
    .bind(summary.headline, mode === 'links_only' ? null : summary.summary, summary.topic, JSON.stringify(summary.key_names), mode,
      JSON.stringify(sources), now, mode, storyId).run();
}

export async function listSummaryItems(db: D1Database, storyId: string) {
  return db.prepare(`SELECT i.title, i.excerpt, i.repo, i.hf_model AS hfModel, s.kind AS sourceKind, i.source_key AS sourceKey,
    CASE WHEN i.tracked_only = 0 THEN COALESCE(s.publisher, s.id) END AS sourceIdentity FROM items i JOIN sources s ON s.id = i.source_id
    WHERE i.story_id = ? AND i.removed_at IS NULL AND i.text_cleared_at IS NULL ORDER BY i.first_seen_at, i.id`)
    .bind(storyId).all<{ title: string; excerpt: string | null; repo: string | null; hfModel: string | null; sourceKind: SourceKind; sourceKey: string; sourceIdentity: string | null }>();
}

export async function recordSummaryFailure(db: D1Database, now: number, storyId: string): Promise<void> {
  await db.prepare('UPDATE stories SET summary_failures = summary_failures + 1, summarized_at = ? WHERE id = ?').bind(now, storyId).run();
}

export async function listSummaryNeeds(db: D1Database, runId: string, needs: RunStats[string]) {
  return db.prepare(`SELECT s.id AS storyId, json_extract(n.value, '$.need') AS need, s.state, s.summary, s.headline, s.summary_failures AS summaryFailures,
    s.summary_mode AS summaryMode, COALESCE(s.summarized_at >= (SELECT started_at FROM runs WHERE id = ?), 0) AS alreadySummarized
    FROM stories s JOIN json_each(?) n ON s.id = json_extract(n.value, '$.storyId')
    WHERE s.hidden = 0 AND (json_extract(n.value, '$.need') != 'upgrade' OR s.state = 'active')
    ORDER BY s.hot_score DESC, s.id`).bind(runId, JSON.stringify(needs)).all<StoryNeed>();
}
