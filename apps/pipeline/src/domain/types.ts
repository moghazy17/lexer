export type Ms = number;
export type SourceId = string;
/** A Source adapter type, as stored in sources.kind. Compare kinds, never Source ids: ids come from seed/sources.json. */
export type SourceKind = 'hn' | 'hf_models' | 'hf_papers' | 'rss' | 'x' | 'github';
export type NormKey = string;
export type Vector = Float32Array;
export type Topic = 'Models' | 'Tools' | 'Repos' | 'Security' | 'Industry';

export interface Config {
  readonly version: string;
  readonly publish: {
    readonly bar: number;
    readonly live: boolean;
    readonly findsPerDay: number;
    readonly findsPerSource: number;
    readonly papersPerDay: number;
    readonly findMark: number;
    readonly newsPerDay: number;
  };
  readonly hot: {
    readonly tauHours: number;
    readonly rssContribution: number;
    readonly cap: number;
    readonly mapKnots: readonly (readonly [number, number])[];
    readonly defaults: Readonly<Record<NormKey, { readonly median: number; readonly mad: number }>>;
  };
  readonly match: { readonly tMatch: number; readonly tAnchor: number };
  readonly relevance: {
    readonly threshold: number;
    readonly version: string;
    readonly newsMark: number;
    readonly maxChecksPerRun: number;
  };
  readonly safety: {
    readonly minAccountDays: number;
    readonly minStars: number;
    readonly maxForks: number;
    readonly maxFollowers: number;
  };
  readonly hn: { readonly minPoints: number };
  readonly summary: { readonly maxPerRun: number };
  readonly budget: {
    readonly haikuUsd: number;
    readonly xUsd: number;
    readonly workersAiNeuronsDay: number;
  };
}

export interface ItemFacts {
  readonly id: string;
  readonly sourceId: SourceId;
  readonly sourceKind: SourceKind;
  readonly publisher?: string;
  readonly normKey: NormKey;
  readonly canonicalUrl?: string;
  readonly repo?: string;
  readonly hfModel?: string;
  readonly publishedAt?: Ms;
  readonly firstSeenAt: Ms;
  readonly backfill: boolean;
  readonly vector: Vector;
  readonly observations: readonly { readonly at: Ms; readonly activity: number }[];
  readonly removed: boolean;
  readonly trackedOnly?: boolean;
  readonly contributingSourceFailed?: boolean;
}

export interface StoryState {
  readonly id: string;
  readonly state: 'active' | 'closed';
  readonly anchorItemId: string;
  readonly previousStoryId?: string;
  readonly lastActivityAt: Ms;
  readonly closedAt?: Ms;
  readonly hotScore: number;
  readonly relevant: boolean;
  readonly relevanceScore: number;
  readonly publishedAt?: Ms;
  readonly pinned: boolean;
  readonly hidden: boolean;
  readonly mergedInto?: string;
  readonly topic?: Topic;
  readonly summaryMode: 'none' | 'haiku' | 'fallback' | 'links_only';
  readonly summarySources: readonly SourceId[];
}

export interface Baseline {
  readonly normKey: NormKey;
  readonly median: number;
  readonly mad: number;
  readonly n: number;
  readonly fittedAt: Ms;
}

export interface VelocitySample {
  readonly normKey: NormKey;
  readonly at: Ms;
  readonly velocity: number;
}

export interface ReferenceSet {
  readonly positives: readonly Vector[];
  readonly negatives: readonly Vector[];
}

export interface Alert {
  readonly kind: 'source_failing' | 'source_recovered' | 'pipeline_stalled' | 'pipeline_recovered' | 'cap_reached' | 'run_failed' | 'paid_source_empty' | 'relevance_unavailable' | 'relevance_recovered' | 'repo_unsafe';
  readonly subject: string;
  readonly openedAt: Ms;
}
