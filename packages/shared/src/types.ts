export type Topic = 'Models' | 'Tools' | 'Repos' | 'Security' | 'Industry';

export type SummaryMode = 'none' | 'haiku' | 'fallback' | 'links_only';

export type StoryState = 'active' | 'closed';

/** A row of the `stories` table as the web Worker reads it. Times are epoch milliseconds (UTC). */
export interface StoryRecord {
  readonly id: string;
  readonly state: StoryState;
  readonly created_at: number;
  readonly anchor_item_id: string;
  readonly previous_story_id: string | null;
  readonly last_activity_at: number;
  readonly closed_at: number | null;
  readonly hot_score: number;
  /** JSON object of per-Source contributions. */
  readonly hot_breakdown: string;
  readonly relevant: 0 | 1;
  readonly relevance_score: number;
  readonly published_at: number | null;
  readonly pinned: 0 | 1;
  readonly hidden: 0 | 1;
  readonly merged_into: string | null;
  readonly headline: string | null;
  readonly summary: string | null;
  readonly topic: Topic | null;
  /** JSON array of strings. */
  readonly key_names: string | null;
  readonly summary_mode: SummaryMode;
  /** JSON array of publisher-deduped Source ids. */
  readonly summary_sources: string;
  readonly summarized_at: number | null;
  readonly summary_failures: number;
}
