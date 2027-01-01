import type { Ms, SourceId } from '../domain/types.js';

export interface RawItem {
  readonly sourceId: SourceId;
  readonly sourceKey: string;
  readonly title: string;
  readonly excerpt?: string;
  readonly url?: string;
  readonly author?: string;
  readonly publishedAt?: Ms;
  readonly repo?: string;
  readonly hfModel?: string;
  readonly publisher?: string;
  readonly trackedOnly?: boolean;
}

export interface FetchResult {
  readonly items: readonly RawItem[];
  readonly observations: readonly { sourceKey: string; activity: number; raw: unknown }[];
  readonly removals: readonly string[];
  readonly starSnapshots?: readonly { repo: string; stars: number }[];
  readonly githubRepos?: readonly string[];
  readonly costUsd?: number;
  readonly malformed: number;
  /** Requests that failed outright, including an explicit API rejection. */
  readonly requestErrors?: readonly string[];
  /** Diagnostics for malformed response envelopes already counted in malformed. */
  readonly malformedResponses?: readonly string[];
  readonly validRecords?: number;
  /** At least one X account returned a valid empty posts response. */
  readonly hasEmptyRead?: boolean;
  readonly skippedCap?: boolean;
  readonly state?: unknown;
}
