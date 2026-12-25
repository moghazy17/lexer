import { BASELINE_WINDOW_END_MS, BASELINE_WINDOW_START_MS, fitBaselines, hotScore, velocityEvidence } from '../../../apps/pipeline/src/domain/hotScore.js';
import { identityKeys, MATCH_WINDOW_MS } from '../../../apps/pipeline/src/domain/matching.js';
import { decidePublication } from '../../../apps/pipeline/src/domain/publication.js';
import { checkRelevance } from '../../../apps/pipeline/src/domain/relevance.js';
import { advance, type EngineResult, type EngineStory } from '../../../apps/pipeline/src/domain/storyEngine.js';
import type { Baseline, Config, Ms, NormKey, VelocitySample } from '../../../apps/pipeline/src/domain/types.js';
import { VECTOR_VERSION, type Dump, type DumpItem, type DumpRun } from './dump.js';

export interface GridPoint {
  readonly tMatch: number;
  readonly tAnchor: number;
  readonly relevanceThreshold: number;
  readonly mapKnots: readonly (readonly [number, number])[];
  readonly mapPreset: string;
  readonly publishBar: number;
  readonly rssContribution: number;
}

export interface PointOutcome {
  /** Item id → Story id, for Items grouped during the replay. */
  readonly assignments: ReadonlyMap<string, string>;
  readonly closed: ReadonlySet<string>;
  /** Hot score and Relevance check of each Story, as of the last run it was active in. */
  readonly finalHot: ReadonlyMap<string, number>;
  readonly relevant: ReadonlyMap<string, boolean>;
  /** Stories in the order they were Published, without Pinned ones (SC-009). */
  readonly published: readonly { readonly storyId: string; readonly at: Ms }[];
  readonly runTimes: readonly Ms[];
}

interface ReplayStory { id: string; anchorItemId: string; lastActivityAt: Ms; itemIds: string[] }

function configFor(base: Config, point: GridPoint): Config {
  return { ...base, match: { tMatch: point.tMatch, tAnchor: point.tAnchor }, relevance: { ...base.relevance, threshold: point.relevanceThreshold },
    hot: { ...base.hot, mapKnots: point.mapKnots, rssContribution: point.rssContribution }, publish: { bar: point.publishBar } };
}

function removedBy(item: DumpItem, now: Ms): boolean { return item.removedAt !== undefined && item.removedAt <= now; }

/** Item facts as a run at `now` saw them. The engine ignores later observations by itself. */
function factsAt(dump: Dump, itemId: string, now: Ms): DumpItem {
  const item = dump.items.get(itemId)!;
  return removedBy(item, now) ? { ...item, removed: true } : item;
}

/** Baselines depend on observations and hot.defaults only, so every grid point shares them. */
function baselinesByRun(dump: Dump, runs: readonly DumpRun[], since: Ms): Map<string, Baseline[]> {
  const evidence = [...dump.items.values()].filter(item => item.sourceKind !== 'rss').map(item => ({ item,
    samples: velocityEvidence({ ...item, vector: new Float32Array(0) }, Infinity) }));
  let prior: Baseline[] = [...new Map<NormKey, Baseline>(dump.baselines.filter(row => row.fittedAt <= since).map(row => [row.normKey, row])).values()];
  return new Map(runs.map(run => {
    const from = run.now - BASELINE_WINDOW_START_MS;
    const to = run.now - BASELINE_WINDOW_END_MS;
    const samples: VelocitySample[] = evidence.flatMap(({ item, samples }) => removedBy(item, run.now) ? []
      : samples.filter(sample => sample.at >= from && sample.at < to).map(sample => ({ ...sample, normKey: item.normKey })));
    prior = fitBaselines(samples, prior, run.now, dump.config);
    return [run.id, prior];
  }));
}

/** The active Stories production had at `since`. Their grouping is fixed: new settings only place new Items. */
function initialStories(dump: Dump, since: Ms): Map<string, ReplayStory> {
  const stories = new Map<string, ReplayStory>();
  for (const story of dump.stories.values()) {
    if (story.merged || story.createdAt > since || (story.closedAt !== undefined && story.closedAt <= since)) continue;
    stories.set(story.id, { id: story.id, anchorItemId: story.anchorItemId, lastActivityAt: story.createdAt, itemIds: [] });
  }
  for (const item of dump.items.values()) {
    if (item.storyId && item.firstSeenAt <= since) stories.get(item.storyId)?.itemIds.push(item.id);
  }
  for (const bump of dump.bumps) {
    const story = stories.get(bump.storyId);
    if (story && bump.at <= since) story.lastActivityAt = Math.max(story.lastActivityAt, bump.at);
  }
  return stories;
}

function waitingAt(dump: Dump, since: Ms, stories: ReadonlyMap<string, ReplayStory>): string[] {
  return [...dump.items.values()].filter(item => item.firstSeenAt <= since && item.firstSeenAt >= since - MATCH_WINDOW_MS
    && !(item.storyId && (stories.has(item.storyId) || (dump.stories.get(item.storyId)?.createdAt ?? Infinity) <= since))).map(item => item.id);
}

function toEngineStory(dump: Dump, story: ReplayStory, now: Ms): EngineStory {
  const items = story.itemIds.map(id => factsAt(dump, id, now));
  const admin = dump.stories.get(story.id);
  const anchor = dump.items.get(story.anchorItemId)?.vector;
  return { id: story.id, state: 'active', anchorItemId: story.anchorItemId, lastActivityAt: story.lastActivityAt, hotScore: 0, relevant: false, relevanceScore: 0,
    published: false, pinned: admin?.pinned ?? false, hidden: admin?.hidden ?? false, summaryMode: 'none', summarySources: [],
    keys: items.flatMap(identityKeys), anchor: anchor ? { vector: anchor, vectorVersion: VECTOR_VERSION } : undefined,
    items: items.flatMap(item => item.vector && item.firstSeenAt >= now - MATCH_WINDOW_MS
      ? [{ itemId: item.id, at: item.firstSeenAt, vector: item.vector, vectorVersion: VECTOR_VERSION }] : []),
    // As in production, only an embedded Item takes part in the Relevance check.
    itemFacts: items.map(item => item.vector ? item : { ...item, relPos: undefined, relNeg: undefined }) };
}

/** Mirrors the last_activity_at update in the pipeline's store. */
function activityAt(story: EngineStory | undefined, now: Ms): Ms {
  return Math.max(0, ...(story?.itemFacts ?? []).filter(item => !item.removed && item.sourceKind !== 'x').flatMap(item => item.observations
    .filter((observation, index) => index > 0 && observation.at <= now && observation.activity > item.observations[index - 1]!.activity).map(observation => observation.at)));
}

function applyGrouping(stories: Map<string, ReplayStory>, input: ReadonlyMap<string, EngineStory>, result: EngineResult, now: Ms): void {
  for (const created of result.newStories) stories.set(created.id, { id: created.id, anchorItemId: created.anchorItemId, lastActivityAt: now, itemIds: [] });
  for (const assignment of result.assignments) stories.get(assignment.storyId)!.itemIds.push(assignment.itemId);
  for (const bump of result.bumps) {
    const story = stories.get(bump.storyId)!;
    story.lastActivityAt = Math.max(story.lastActivityAt, bump.reason === 'new_item' ? now : activityAt(input.get(bump.storyId), now));
  }
}

interface ScoredPoint { readonly cfg: Config; readonly publishedIds: Set<string>; readonly published: { storyId: string; at: Ms }[] }
/** Points that differ only in threshold and bar share the Hot score; points with one threshold share the Relevance check. */
interface HotGroup { readonly cfg: Config; readonly finalHot: Map<string, number>; readonly byThreshold: readonly ThresholdGroup[] }
interface ThresholdGroup { readonly cfg: Config; readonly relevant: Map<string, boolean>; readonly points: readonly ScoredPoint[] }

function groupBy<T>(rows: readonly T[], key: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...groups.get(key(row)) ?? [], row]);
  return [...groups.values()];
}

function hotGroups(points: readonly ScoredPoint[]): HotGroup[] {
  return groupBy(points, ({ cfg }) => JSON.stringify([cfg.hot.mapKnots, cfg.hot.rssContribution])).map(sameHot => ({ cfg: sameHot[0]!.cfg, finalHot: new Map(),
    byThreshold: groupBy(sameHot, ({ cfg }) => String(cfg.relevance.threshold)).map(sameThreshold => ({ cfg: sameThreshold[0]!.cfg, relevant: new Map(), points: sameThreshold })) }));
}

function publishStory(story: EngineStory, score: { readonly hot: number; readonly relevant: boolean }, points: readonly ScoredPoint[], now: Ms): void {
  for (const { cfg, publishedIds, published } of points) {
    if (publishedIds.has(story.id) || !decidePublication({ ...story, ...score, active: true, sourcesAtSummary: [], sourcesNow: [] }, cfg).publishNow) continue;
    publishedIds.add(story.id);
    if (!story.pinned) published.push({ storyId: story.id, at: now });
  }
}

function scoreRun(stories: readonly EngineStory[], groups: readonly HotGroup[], baselines: ReadonlyMap<NormKey, Baseline>, now: Ms): void {
  for (const story of stories) {
    const items = story.itemFacts.filter(item => !item.removed);
    const relevance = items.flatMap(item => item.relPos === undefined || item.relNeg === undefined ? [] : [{ relPos: item.relPos, relNeg: item.relNeg }]);
    const facts = items.map(item => ({ ...item, vector: new Float32Array(0) }));
    for (const group of groups) {
      const { hot } = hotScore(facts, baselines, now, group.cfg);
      group.finalHot.set(story.id, hot);
      for (const threshold of group.byThreshold) {
        const { relevant } = checkRelevance(relevance, threshold.cfg);
        threshold.relevant.set(story.id, relevant);
        publishStory(story, { hot, relevant }, threshold.points, now);
      }
    }
  }
}

interface GroupReplay { readonly dump: Dump; readonly runs: readonly DumpRun[]; readonly baselines: ReadonlyMap<string, Baseline[]>; readonly since: Ms }

interface GroupState {
  readonly stories: Map<string, ReplayStory>; readonly assignments: Map<string, string>; readonly closed: Set<string>;
  readonly upcoming: DumpItem[]; waiting: string[];
}

function initialState(dump: Dump, since: Ms): GroupState {
  const stories = initialStories(dump, since);
  return { stories, assignments: new Map(), closed: new Set(), waiting: waitingAt(dump, since, stories),
    upcoming: [...dump.items.values()].filter(item => item.firstSeenAt > since).reverse() };
}

/** Moves Items this run fetched into the waiting list, and drops those removed or past the match window. */
function takeArrivals(dump: Dump, state: GroupState, now: Ms): DumpItem[] {
  while (state.upcoming.length && state.upcoming.at(-1)!.firstSeenAt <= now) state.waiting.push(state.upcoming.pop()!.id);
  return state.waiting.map(id => dump.items.get(id)!).filter(item => item.firstSeenAt >= now - MATCH_WINDOW_MS && !removedBy(item, now));
}

/** Groups one run's arrivals, updates the state and returns the Stories to score. */
function groupRun(dump: Dump, state: GroupState, run: DumpRun, engine: { readonly cfg: Config; readonly baselines: readonly Baseline[] }): EngineStory[] {
  const input = new Map([...state.stories.values()].map(story => [story.id, toEngineStory(dump, story, run.now)]));
  // No samples: the baselines are already fitted, and fitting nothing returns them unchanged.
  const result = advance({ arrivals: takeArrivals(dump, state, run.now), stories: [...input.values()], baselineSamples: [], priorBaselines: engine.baselines,
    failedSourceIds: run.failedSourceIds, references: { positives: [], negatives: [] }, vectorVersion: VECTOR_VERSION }, engine.cfg, run.now);
  applyGrouping(state.stories, input, result, run.now);
  for (const { itemId, storyId } of result.assignments) state.assignments.set(itemId, storyId);
  for (const id of result.closures) { state.stories.delete(id); state.closed.add(id); }
  state.waiting = [...result.waiting];
  const changed = new Set(result.assignments.map(assignment => assignment.storyId));
  return [...state.stories.values()].map(story => changed.has(story.id) ? toEngineStory(dump, story, run.now) : input.get(story.id)!);
}

/** Replays the runs once for one pair of match settings; the points differ only in scoring and Publishing. */
function replayGroup({ dump, runs, baselines, since }: GroupReplay, points: readonly GridPoint[]): PointOutcome[] {
  const alreadyPublished = [...dump.stories.values()].filter(story => story.publishedAt !== undefined && story.publishedAt <= since).map(story => story.id);
  const scored = points.map((point): ScoredPoint => ({ cfg: configFor(dump.config, point), publishedIds: new Set(alreadyPublished), published: [] }));
  const groups = hotGroups(scored);
  const state = initialState(dump, since);
  for (const run of runs) {
    const fitted = baselines.get(run.id)!;
    const stories = groupRun(dump, state, run, { cfg: scored[0]!.cfg, baselines: fitted });
    scoreRun(stories, groups, new Map(fitted.map(baseline => [baseline.normKey, baseline])), run.now);
  }
  const { assignments, closed } = state;
  const runTimes = runs.map(run => run.now);
  const outcomes = new Map(groups.flatMap(group => group.byThreshold.flatMap(threshold => threshold.points.map(point =>
    [point, { assignments, closed, finalHot: group.finalHot, relevant: threshold.relevant, published: point.published, runTimes }] as const))));
  return scored.map(point => outcomes.get(point)!);
}

/** Replays every run after `since` from the state production was in, and returns one outcome per point, in order. */
export function replayGrid(dump: Dump, points: readonly GridPoint[], since: Ms): PointOutcome[] {
  const runs = dump.runs.filter(run => run.now > since);
  const context: GroupReplay = { dump, runs, since, baselines: baselinesByRun(dump, runs, since) };
  const groups = groupBy(points, point => `${point.tMatch}/${point.tAnchor}`);
  const outcomes = new Map<GridPoint, PointOutcome>();
  for (const group of groups) replayGroup(context, group).forEach((outcome, index) => outcomes.set(group[index]!, outcome));
  return points.map(point => outcomes.get(point)!);
}
