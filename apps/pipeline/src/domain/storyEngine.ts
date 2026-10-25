import { CandidatePool, decideMatch, identityKeys, validateVector, type MatchItem, type MatchStory } from './matching.js';
import type { Baseline, Config, Ms, ReferenceSet, SourceId, StoryState, VelocitySample } from './types.js';

export type Arrival = MatchItem & { readonly embedAttempts: number };
export const EMBED_ATTEMPTS_BEFORE_STORY = 3;
export interface EngineStory extends StoryState, MatchStory {}
export interface EngineInput {
  readonly arrivals: readonly Arrival[];
  readonly stories: readonly EngineStory[];
  readonly baselineSamples: readonly VelocitySample[];
  readonly references: ReferenceSet;
  readonly vectorVersion: string;
}
export interface EngineResult {
  readonly assignments: readonly { itemId: string; storyId: string; via: 'identity' | 'similarity' | 'new' }[];
  readonly newStories: readonly { id: string; anchorItemId: string; previousStoryId?: string }[];
  readonly waiting: readonly string[];
  readonly bumps: readonly { storyId: string; reason: 'new_item' | 'activity' }[];
  readonly closures: readonly string[];
  readonly baselines: readonly Baseline[];
  readonly scores: readonly { storyId: string; hot: number; breakdown: Record<SourceId, number>; relevant: boolean }[];
  readonly publish: readonly string[];
  readonly summaryNeeds: readonly { storyId: string; need: 'first' | 'rewrite' | 'upgrade' }[];
}
interface Grouping {
  assignments: EngineResult['assignments'][number][];
  newStories: EngineResult['newStories'][number][];
  waiting: string[];
}

function orderedArrivals(input: EngineInput): Arrival[] {
  for (const item of input.arrivals) {
    if (item.vector) validateVector({ vector: item.vector, vectorVersion: item.vectorVersion }, input.vectorVersion);
    for (let i = 1; i < item.observations.length; i++) {
      if (item.observations[i]!.at < item.observations[i - 1]!.at) throw new Error('Item observations must be ordered');
    }
  }
  return [...input.arrivals].sort((a, b) => a.firstSeenAt - b.firstSeenAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function overlay(item: Arrival, storyId: string, existing?: MatchStory): MatchStory {
  const embedded = item.vector ? { vector: item.vector, vectorVersion: item.vectorVersion } : undefined;
  return {
    id: storyId, state: 'active', keys: identityKeys(item),
    anchor: existing ? existing.anchor : embedded,
    items: embedded ? [{ itemId: item.id, at: item.firstSeenAt, ...embedded }] : [],
  };
}

function groupArrivals(input: EngineInput, cfg: Config, now: Ms): Grouping {
  const arrivals = orderedArrivals(input);
  const pool = new CandidatePool(input.stories, now, input.vectorVersion);
  const stories = new Map<string, MatchStory>(input.stories.map(story => [story.id, story]));
  const result: Grouping = { assignments: [], newStories: [], waiting: [] };
  for (const item of arrivals) {
    const decision = decideMatch(item, pool, cfg);
    if (decision.kind === 'new' && !item.vector && item.embedAttempts < EMBED_ATTEMPTS_BEFORE_STORY) {
      result.waiting.push(item.id);
      continue;
    }
    const storyId = decision.kind === 'join' ? decision.storyId : `s_${item.id}`;
    result.assignments.push({ itemId: item.id, storyId, via: decision.kind === 'join' ? decision.via : 'new' });
    if (decision.kind === 'new') result.newStories.push({ id: storyId, anchorItemId: item.id,
      ...(decision.previousStoryId ? { previousStoryId: decision.previousStoryId } : {}) });
    addToPool(item, storyId, stories, pool);
  }
  return result;
}

function addToPool(item: Arrival, storyId: string, stories: Map<string, MatchStory>, pool: CandidatePool): void {
  const added = overlay(item, storyId, stories.get(storyId));
  pool.add(added);
  stories.set(storyId, added);
}

export function advance(input: EngineInput, cfg: Config, now: Ms): EngineResult {
  const grouping = groupArrivals(input, cfg, now);
  return { ...grouping, bumps: [], closures: [], baselines: [], scores: [], publish: [], summaryNeeds: [] };
}
