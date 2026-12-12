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
  /** Requests that failed outright (HTTP error, timeout, network), kept apart from malformed records. */
  readonly requestErrors?: readonly string[];
  readonly validRecords?: number;
  readonly skippedCap?: boolean;
  readonly state?: unknown;
}
