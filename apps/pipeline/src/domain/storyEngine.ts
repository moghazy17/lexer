import { SAFETY_FAIL_SIGNS, SAFETY_LAST_RECHECK_MS } from './safety.js';
import { CandidatePool, decideMatch, identityKeys, validateVector, type MatchItem, type MatchStory } from './matching.js';
import { fitBaselines, hotScore } from './hotScore.js';
import { checkRelevance } from './relevance.js';
import { SELECTION_WINDOW_MS } from './selection.js';
import { publishedSummaryNeed } from './publication.js';
import { advanceLifetime, type ActivityEvent } from './lifetime.js';
import type { Baseline, Config, ItemFacts, Ms, NormKey, ReferenceSet, SourceId, StoryState, VelocitySample } from './types.js';

export type Arrival = MatchItem & { readonly embedAttempts: number; readonly relPos: number; readonly relNeg: number };
// Scoring does not consume vectors; an absent relevance pair denotes no embedding.
export type EngineItem = Omit<ItemFacts, 'vector'> & { readonly relPos?: number; readonly relNeg?: number };
export const EMBED_ATTEMPTS_BEFORE_STORY = 3;
export interface EngineStory extends StoryState, MatchStory {
  readonly itemFacts: readonly EngineItem[];
  readonly published: boolean;
  readonly createdAt: Ms;
  readonly lastItemJoinedAt?: Ms;
  readonly selectedAt?: Ms;
  readonly safetySigns?: number;
}
export interface EngineInput {
  readonly arrivals: readonly Arrival[];
  readonly stories: readonly EngineStory[];
  readonly baselineSamples: readonly VelocitySample[];
  readonly baselineKeys: readonly NormKey[];
  /** Source ids whose run_sources record failed in this run, not historical health streaks. */
  readonly failedSourceIds: ReadonlySet<SourceId>;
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
  readonly candidates: readonly { storyId: string; hot: number }[];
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
    validateObservations(item);
  }
  for (const story of input.stories) for (const item of story.itemFacts) validateObservations(item);
  return [...input.arrivals].sort((a, b) => a.firstSeenAt - b.firstSeenAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function validateObservations(item: EngineItem): void {
  for (let index = 1; index < item.observations.length; index++) {
    if (item.observations[index]!.at < item.observations[index - 1]!.at) throw new Error('Item observations must be ordered');
  }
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

function assignedStories(input: EngineInput, grouping: Grouping, now: Ms): EngineStory[] {
  const stories = new Map(input.stories.map(story => [story.id, { ...story, itemFacts: [...story.itemFacts] }]));
  const arrivals = new Map(input.arrivals.map(item => [item.id, item]));
  for (const assignment of grouping.assignments) {
    const item = arrivals.get(assignment.itemId)!;
    let story = stories.get(assignment.storyId);
    if (!story) {
      story = { ...newStory(assignment.storyId, item, now), itemFacts: [] };
      stories.set(story.id, story);
    }
    if (!story.itemFacts.some(facts => facts.id === item.id)) {
      story.itemFacts.push({ ...item, relPos: item.vector ? item.relPos : undefined, relNeg: item.vector ? item.relNeg : undefined });
    }
  }
  return [...stories.values()].filter(story => !story.mergedInto);
}

function newStory(id: string, item: Arrival, now: Ms): EngineStory {
  return { id, state: 'active', anchorItemId: item.id, createdAt: now, lastActivityAt: now,
    hotScore: 0, relevant: false, relevanceScore: 0, pinned: false, hidden: false, published: false,
    summaryMode: 'none', summarySources: [], keys: identityKeys(item), items: [], itemFacts: [] };
}

function risingActivity(item: EngineItem, now: Ms): ActivityEvent[] {
  if (item.removed || item.sourceKind === 'x') return [];
  const events: ActivityEvent[] = [];
  for (let index = 1; index < item.observations.length; index++) {
    const previous = item.observations[index - 1]!;
    const current = item.observations[index]!;
    if (current.at <= now && current.at > previous.at) {
      events.push({ kind: 'activity', at: current.at, previous: previous.activity, current: current.activity });
    }
  }
  return events;
}

function activityEvents(story: EngineStory, previous: EngineStory | undefined, now: Ms): ActivityEvent[] {
  const known = new Set(previous?.itemFacts.map(item => item.id));
  return story.itemFacts.flatMap(item => {
    if (item.removed || item.firstSeenAt > now) return [];
    const added: ActivityEvent[] = known.has(item.id) ? [] : [{ kind: 'new_item', at: now }];
    return [...added, ...risingActivity(item, now)];
  });
}

function maintainStories(stories: readonly EngineStory[], input: EngineInput, cfg: Config, now: Ms) {
  const previous = new Map(input.stories.map(story => [story.id, story]));
  const bumps: EngineResult['bumps'][number][] = [];
  const closures: string[] = [];
  const maintained = stories.map(story => {
    const contributingSourceFailed = story.itemFacts.some(item => !item.removed && input.failedSourceIds.has(item.sourceId));
    const events = activityEvents(story, previous.get(story.id), now);
    const lifetime = advanceLifetime({ ...story, contributingSourceFailed }, events, now, cfg);
    if (lifetime.bump) bumps.push({ storyId: story.id, reason: lifetime.bump });
    if (lifetime.closed && story.state === 'active') closures.push(story.id);
    return { ...story, ...(events.some(event => event.kind === 'new_item') ? { lastItemJoinedAt: now } : {}), lastActivityAt: lifetime.lastActivityAt, state: lifetime.closed ? 'closed' as const : 'active' as const };
  });
  return { stories: maintained, bumps, closures };
}

function scoreStories(stories: readonly EngineStory[], baselines: readonly Baseline[], cfg: Config, now: Ms): EngineResult['scores'] {
  const byKey = new Map(baselines.map(baseline => [baseline.normKey, baseline]));
  return stories.filter(story => story.state === 'active').map(story => {
    const items = story.itemFacts.filter(item => !item.removed);
    const embedded = items.flatMap(item => item.relPos === undefined || item.relNeg === undefined ? [] : [{ relPos: item.relPos, relNeg: item.relNeg }]);
    // hotScore's ItemFacts interface requires a vector, but never reads it.
    const facts = items.map(item => ({ ...item, vector: new Float32Array(0) }));
    return { storyId: story.id, ...hotScore(facts, byKey, now, cfg), relevant: checkRelevance(embedded, cfg).relevant };
  });
}

function publication(stories: readonly EngineStory[], scores: EngineResult['scores'], cfg: Config, now: Ms): Pick<EngineResult, 'candidates' | 'summaryNeeds'> {
  const byId = new Map(stories.map(story => [story.id, story]));
  const candidates: EngineResult['candidates'][number][] = [];
  const summaryNeeds: EngineResult['summaryNeeds'][number][] = [];
  for (const { storyId, hot } of [...scores].sort((a, b) => b.hot - a.hot || compareIds(a.storyId, b.storyId))) {
    const story = byId.get(storyId)!;
    if (story.hidden) continue;
    if (story.published) {
      const sourcesNow = story.itemFacts.filter(item => !item.removed && !item.trackedOnly).map(item => item.publisher ?? item.sourceId);
      const need = publishedSummaryNeed({ ...story, active: true, sourcesAtSummary: story.summarySources, sourcesNow });
      if (need) summaryNeeds.push({ storyId, need });
    } else if (story.pinned ? story.selectedAt === undefined || cfg.publish.live
      : story.selectedAt === undefined && (hot >= cfg.publish.bar || needsSafetyRecheck(story, now) ||
        Math.max(story.createdAt, story.lastItemJoinedAt ?? 0) >= now - SELECTION_WINDOW_MS)) {
      candidates.push({ storyId, hot });
    }
  }
  return { candidates, summaryNeeds };
}

function needsSafetyRecheck(story: EngineStory, now: Ms): boolean {
  return story.safetySigns !== undefined && story.safetySigns >= SAFETY_FAIL_SIGNS &&
    now - story.createdAt < SAFETY_LAST_RECHECK_MS && story.itemFacts.some(item => item.repo && !item.removed);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function advance(input: EngineInput, cfg: Config, now: Ms): EngineResult {
  const grouping = groupArrivals(input, cfg, now);
  const lifetime = maintainStories(assignedStories(input, grouping, now), input, cfg, now);
  const baselines = fitBaselines(input.baselineSamples, input.baselineKeys, now, cfg);
  const scores = scoreStories(lifetime.stories, baselines, cfg, now);
  return { ...grouping, bumps: lifetime.bumps, closures: lifetime.closures, baselines, scores,
    ...publication(lifetime.stories, scores, cfg, now) };
}
