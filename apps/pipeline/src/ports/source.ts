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
  /** X only: accounts that could not be read, whether the request failed or X refused it. */
  readonly xAccountErrors?: readonly {
    readonly handle: string;
    readonly message: string;
    /** This response already counts toward malformed. */
    readonly unexpectedResponse?: true;
  }[];
  readonly validRecords?: number;
  /** X returned a valid empty posts response and did not stop at the unknown-charge limit. */
  readonly hasEmptyRead?: boolean;
  readonly skippedCap?: boolean;
  readonly state?: unknown;
}
