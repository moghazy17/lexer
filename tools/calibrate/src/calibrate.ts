import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { advance, type Arrival, type EngineInput, type EngineStory } from '../../../apps/pipeline/src/domain/storyEngine.js';
import { identityKeys } from '../../../apps/pipeline/src/domain/matching.js';
import type { Baseline, Config, ItemFacts, ReferenceSet, SourceId, Vector, VelocitySample } from '../../../apps/pipeline/src/domain/types.js';

type Label = { readonly itemId: string; readonly storyLabel: string; readonly onTopic: boolean; readonly boundaryPair?: string };
type SqlRow = Record<string, unknown>;
type SqlParameter = string | number | bigint | Uint8Array | null;
type StoredFacts = Omit<ItemFacts, 'vector'> & { readonly vector?: Vector; readonly vectorVersion: string; readonly relPos: number; readonly relNeg: number; readonly embedAttempts: number };
type ReplayStory = EngineStory & { readonly itemIds: readonly string[] };
type ReplayRun = { readonly id: string; readonly scheduledFor: number };

export interface GridPoint {
  readonly tMatch: number;
  readonly tAnchor: number;
  readonly relevanceThreshold: number;
  readonly mapKnots: readonly (readonly [number, number])[];
  readonly mapPreset: string;
  readonly publishBar: number;
}

export interface CalibrationMetrics {
  readonly matchPrecision: number;
  readonly matchRecall: number;
  readonly matchF1: number;
  readonly duplicateRate: number;
  readonly relevancePrecision: number;
  readonly relevanceRecall: number;
  readonly boundaryPairAccuracy: number;
  readonly publishedPerDay: number;
}

export interface CalibrationReport extends CalibrationMetrics { readonly point: GridPoint }

const HOT_PRESETS: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  baseline: [[0, 0], [2, 0.35], [5, 1.4], [6, 1.5]],
  gentle: [[0, 0], [2, 0.25], [5, 1.1], [6, 1.5]],
  strict: [[0, 0], [2, 0.45], [5, 1.45], [6, 1.5]],
};

const defaults = { tMatch: [0.75, 0.8, 0.85], tAnchor: [0.65, 0.7, 0.75], relevance: [-0.1, 0, 0.1], publish: [0.8, 1, 1.2], presets: ['baseline', 'gentle', 'strict'] };

function numberList(raw: string | undefined, fallback: readonly number[]): readonly number[] {
  if (!raw) return fallback;
  const numbers = raw.split(',').map(Number);
  if (!numbers.length || numbers.some(number => !Number.isFinite(number))) throw new Error(`invalid numeric grid: ${raw}`);
  return numbers;
}

function stringList(raw: string | undefined, fallback: readonly string[]): readonly string[] {
  if (!raw) return fallback;
  const values = raw.split(',').filter(Boolean);
  if (!values.length) throw new Error('grid cannot be empty');
  return values;
}

export function expandGrid(flags: Readonly<Record<string, string | undefined>>): GridPoint[] {
  const tMatches = numberList(flags['t-match'], defaults.tMatch);
  const tAnchors = numberList(flags['t-anchor'], defaults.tAnchor);
  const relevance = numberList(flags.relevance, defaults.relevance);
  const publish = numberList(flags['publish-bar'], defaults.publish);
  const presets = stringList(flags['hot-presets'], defaults.presets);
  return tMatches.flatMap(tMatch => tAnchors.flatMap(tAnchor => relevance.flatMap(relevanceThreshold => presets.flatMap(mapPreset => {
    const mapKnots = HOT_PRESETS[mapPreset];
    if (!mapKnots) throw new Error(`unknown hot preset: ${mapPreset}`);
    return publish.map(publishBar => ({ tMatch, tAnchor, relevanceThreshold, mapKnots, mapPreset, publishBar }));
  }))));
}

function text(row: SqlRow, field: string): string | undefined {
  const fieldValue = row[field];
  return typeof fieldValue === 'string' ? fieldValue : undefined;
}

function number(row: SqlRow, field: string, fallback = 0): number {
  const fieldValue = row[field];
  return typeof fieldValue === 'number' ? fieldValue : fallback;
}

function boolean(row: SqlRow, field: string): boolean { return number(row, field) !== 0; }

function vector(row: SqlRow): Vector | undefined {
  const bytes = row.vector;
  if (!(bytes instanceof Uint8Array)) return undefined;
  if (bytes.byteLength !== 4096) throw new Error('embedding vector must contain 1024 float32 values');
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function jsonStrings(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some(entry => typeof entry !== 'string')) throw new Error('summary_sources must be a string array');
  return parsed;
}

function query(db: DatabaseSync, sql: string, ...parameters: SqlParameter[]): SqlRow[] {
  return db.prepare(sql).all(...parameters) as SqlRow[];
}

export function openDump(sql: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(sql);
  return db;
}

export function parseLabels(jsonl: string): Label[] {
  return jsonl.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object') throw new Error(`label ${index + 1} must be an object`);
    const row = parsed as Record<string, unknown>;
    if (typeof row.item_id !== 'string' || typeof row.story_label !== 'string' || typeof row.on_topic !== 'boolean') throw new Error(`label ${index + 1} is missing item_id, story_label, or on_topic`);
    if (row.boundary_pair !== undefined && typeof row.boundary_pair !== 'string') throw new Error(`label ${index + 1} has invalid boundary_pair`);
    return { itemId: row.item_id, storyLabel: row.story_label, onTopic: row.on_topic, ...(typeof row.boundary_pair === 'string' ? { boundaryPair: row.boundary_pair } : {}) };
  });
}

function config(db: DatabaseSync): Config {
  const settings = new Map(query(db, 'SELECT key, value FROM settings').map(row => [text(row, 'key')!, JSON.parse(text(row, 'value')!)]));
  const setting = <T>(key: string, fallback: T): T => (settings.get(key) as T | undefined) ?? fallback;
  return { version: 'calibrate', publish: { bar: setting('publish.bar', 1) }, hot: { tauHours: setting('hot.tau_hours', 24), rssContribution: setting('hot.rss_contribution', 0.9), cap: setting('hot.cap', 1.5), mapKnots: setting('hot.map_knots', HOT_PRESETS.baseline!) }, match: { tMatch: setting('match.t_match', 0.8), tAnchor: setting('match.t_anchor', 0.7) }, relevance: { threshold: setting('relevance.threshold', 0), version: setting('relevance.version', '1') }, hn: { minPoints: setting('hn.min_points', 20) }, summary: { maxPerRun: setting('summary.max_per_run', 40) }, budget: { haikuUsd: setting('budget.haiku_usd', 3), xUsd: setting('budget.x_usd', 5), workersAiNeuronsDay: setting('budget.workers_ai_neurons_day', 10000) } };
}

function itemFacts(db: DatabaseSync, itemId: string, now: number): StoredFacts {
  const row = query(db, `SELECT i.*, s.publisher, e.vector, e.model_version, e.rel_pos, e.rel_neg FROM items i LEFT JOIN sources s ON s.id = i.source_id LEFT JOIN item_embeddings e ON e.item_id = i.id WHERE i.id = ?`, itemId)[0];
  if (!row) throw new Error(`missing item: ${itemId}`);
  const observations = query(db, 'SELECT observed_at, activity FROM observations WHERE item_id = ? AND observed_at <= ? ORDER BY observed_at, run_id', itemId, now).map(observation => ({ at: number(observation, 'observed_at'), activity: number(observation, 'activity') }));
  const embedding = vector(row);
  return { id: text(row, 'id')!, sourceId: text(row, 'source_id')!, publisher: text(row, 'publisher'), normKey: text(row, 'source_id') === 'x' ? `x:${text(row, 'author')}` : text(row, 'source_id')!, canonicalUrl: text(row, 'canonical_url'), repo: text(row, 'repo'), hfModel: text(row, 'hf_model'), publishedAt: text(row, 'published_at') === undefined ? undefined : number(row, 'published_at'), firstSeenAt: number(row, 'first_seen_at'), backfill: boolean(row, 'backfill'), vector: embedding ?? new Float32Array(0), vectorVersion: text(row, 'model_version') ?? 'missing', observations, removed: text(row, 'removed_at') !== undefined, relPos: number(row, 'rel_pos'), relNeg: number(row, 'rel_neg'), embedAttempts: number(row, 'embed_attempts') };
}

function references(db: DatabaseSync, modelVersion: string): ReferenceSet {
  const rows = query(db, 'SELECT polarity, vector FROM relevance_references WHERE model_version = ? AND vector IS NOT NULL', modelVersion);
  return { positives: rows.filter(row => text(row, 'polarity') === 'positive').flatMap(row => vector(row) ?? []), negatives: rows.filter(row => text(row, 'polarity') === 'negative').flatMap(row => vector(row) ?? []) };
}

function toArrival(facts: StoredFacts): Arrival {
  const { vector: embedded, ...withoutVector } = facts;
  return embedded ? { ...withoutVector, vector: embedded } : withoutVector;
}

function toEngineItem(facts: StoredFacts) {
  const { vector: _vector, vectorVersion: _vectorVersion, embedAttempts: _embedAttempts, ...engineItem } = facts;
  return engineItem;
}

function runs(db: DatabaseSync): ReplayRun[] {
  return query(db, "SELECT id, scheduled_for FROM runs WHERE status = 'completed' ORDER BY scheduled_for, id").map(row => ({ id: text(row, 'id')!, scheduledFor: number(row, 'scheduled_for') }));
}

export function buildRunArrivals(db: DatabaseSync, after: number | undefined, run: ReplayRun): Arrival[] {
  const condition = after === undefined ? 'first_seen_at <= ?' : 'first_seen_at > ? AND first_seen_at <= ?';
  const parameters = after === undefined ? [run.scheduledFor] : [after, run.scheduledFor];
  return query(db, `SELECT id FROM items WHERE ${condition} ORDER BY first_seen_at, id`, ...parameters).map(row => toArrival(itemFacts(db, text(row, 'id')!, run.scheduledFor)));
}

function sourcesFailed(db: DatabaseSync, runId: string): ReadonlySet<SourceId> {
  return new Set(query(db, "SELECT source_id FROM run_sources WHERE run_id = ? AND status = 'failed'", runId).map(row => text(row, 'source_id')!));
}

function velocitySamples(db: DatabaseSync, now: number): VelocitySample[] {
  return query(db, `SELECT i.source_id, o.observed_at, o.activity, lag(o.observed_at) OVER (PARTITION BY o.item_id ORDER BY o.observed_at, o.run_id) AS previous_at, lag(o.activity) OVER (PARTITION BY o.item_id ORDER BY o.observed_at, o.run_id) AS previous_activity FROM observations o JOIN items i ON i.id = o.item_id WHERE o.observed_at <= ?`, now).flatMap(row => {
    const previousAt = row.previous_at;
    const previousActivity = row.previous_activity;
    if (typeof previousAt !== 'number' || typeof previousActivity !== 'number' || number(row, 'observed_at') <= previousAt) return [];
    return [{ normKey: text(row, 'source_id')!, at: number(row, 'observed_at'), velocity: Math.max(0, number(row, 'activity') - previousActivity) * 3_600_000 / (number(row, 'observed_at') - previousAt) }];
  });
}

function storyMetadata(db: DatabaseSync): ReadonlyMap<string, Pick<EngineStory, 'pinned' | 'hidden' | 'summaryMode' | 'summarySources'>> {
  return new Map(query(db, 'SELECT anchor_item_id, pinned, hidden, summary_mode, summary_sources FROM stories').map(row => [`s_${text(row, 'anchor_item_id')!}`, { pinned: boolean(row, 'pinned'), hidden: boolean(row, 'hidden'), summaryMode: (text(row, 'summary_mode') ?? 'none') as EngineStory['summaryMode'], summarySources: jsonStrings(text(row, 'summary_sources')) }]));
}

function updateStories(stories: readonly ReplayStory[], input: EngineInput, outcome: ReturnType<typeof advance>, metadata: ReadonlyMap<string, Pick<EngineStory, 'pinned' | 'hidden' | 'summaryMode' | 'summarySources'>>, now: number): ReplayStory[] {
  const arrivalsById = new Map(input.arrivals.map(arrival => [arrival.id, arrival]));
  const scores = new Map(outcome.scores.map(score => [score.storyId, score]));
  const added = new Map<string, string[]>();
  for (const assignment of outcome.assignments) (added.get(assignment.storyId) ?? added.set(assignment.storyId, []).get(assignment.storyId)!).push(assignment.itemId);
  const existing = new Map(stories.map(story => [story.id, story]));
  return [...new Set([...existing.keys(), ...added.keys()])].map(storyId => {
    const prior = existing.get(storyId);
    const newIds = added.get(storyId) ?? [];
    const first = arrivalsById.get(newIds[0] ?? prior?.anchorItemId ?? '');
    if (!first) throw new Error(`missing anchor for ${storyId}`);
    const state = outcome.closures.includes(storyId) ? 'closed' as const : 'active' as const;
    const score = scores.get(storyId);
    const admin = metadata.get(storyId);
    const itemIds = [...(prior?.itemIds ?? []), ...newIds];
    const facts = itemIds.map(itemId => itemFactsForRun(input, itemId));
    const anchorItemId = prior?.anchorItemId ?? first.id;
    const anchor = facts.find(facts => facts.id === anchorItemId)?.vector;
    return { id: storyId, state, anchorItemId, lastActivityAt: now, hotScore: score?.hot ?? prior?.hotScore ?? 0, relevant: score?.relevant ?? prior?.relevant ?? false, relevanceScore: prior?.relevanceScore ?? 0, pinned: admin?.pinned ?? prior?.pinned ?? false, hidden: admin?.hidden ?? prior?.hidden ?? false, published: prior?.published || outcome.publish.includes(storyId), summaryMode: admin?.summaryMode ?? prior?.summaryMode ?? 'none', summarySources: admin?.summarySources ?? prior?.summarySources ?? [], keys: facts.flatMap(identityKeys), ...(anchor ? { anchor: { vector: anchor, vectorVersion: first.vectorVersion }, items: facts.flatMap(facts => facts.vector ? [{ itemId: facts.id, at: facts.firstSeenAt, vector: facts.vector, vectorVersion: facts.vectorVersion }] : []) } : { items: [] }), itemFacts: facts.map(toEngineItem), itemIds };
  });
}

function itemFactsForRun(input: EngineInput, itemId: string) {
  const known = input.arrivals.find(arrival => arrival.id === itemId);
  if (!known) throw new Error(`replay is missing item facts for ${itemId}`);
  return known;
}

export function bCubed(labels: readonly { readonly expected: string; readonly actual: string }[]): Pick<CalibrationMetrics, 'matchPrecision' | 'matchRecall' | 'matchF1'> {
  if (!labels.length) return { matchPrecision: 0, matchRecall: 0, matchF1: 0 };
  const precision = labels.reduce((sum, label) => sum + labels.filter(other => other.actual === label.actual && other.expected === label.expected).length / labels.filter(other => other.actual === label.actual).length, 0) / labels.length;
  const recall = labels.reduce((sum, label) => sum + labels.filter(other => other.actual === label.actual && other.expected === label.expected).length / labels.filter(other => other.expected === label.expected).length, 0) / labels.length;
  return { matchPrecision: precision, matchRecall: recall, matchF1: precision + recall === 0 ? 0 : 2 * precision * recall / (precision + recall) };
}

function relevanceMetrics(labels: readonly Label[], predictions: ReadonlyMap<string, boolean>): Pick<CalibrationMetrics, 'relevancePrecision' | 'relevanceRecall' | 'boundaryPairAccuracy'> {
  const labelled = labels.filter(label => predictions.has(label.itemId));
  const truePositive = labelled.filter(label => label.onTopic && predictions.get(label.itemId)).length;
  const falsePositive = labelled.filter(label => !label.onTopic && predictions.get(label.itemId)).length;
  const falseNegative = labelled.filter(label => label.onTopic && !predictions.get(label.itemId)).length;
  const boundary = labelled.filter(label => label.boundaryPair);
  return { relevancePrecision: truePositive / (truePositive + falsePositive || 1), relevanceRecall: truePositive / (truePositive + falseNegative || 1), boundaryPairAccuracy: boundary.filter(label => label.onTopic === predictions.get(label.itemId)).length / (boundary.length || 1) };
}

export function replay(db: DatabaseSync, point: GridPoint, labels: readonly Label[]): CalibrationMetrics {
  const base = config(db);
  const cfg: Config = { ...base, match: { tMatch: point.tMatch, tAnchor: point.tAnchor }, relevance: { ...base.relevance, threshold: point.relevanceThreshold }, hot: { ...base.hot, mapKnots: point.mapKnots }, publish: { bar: point.publishBar } };
  const vectorVersion = text(query(db, 'SELECT model_version FROM item_embeddings ORDER BY item_id LIMIT 1')[0] ?? {}, 'model_version') ?? 'missing';
  const replayRuns = runs(db);
  const metadata = storyMetadata(db);
  let stories: ReplayStory[] = [];
  let priorBaselines: readonly Baseline[] = [];
  let previousScheduled: number | undefined;
  const assignments = new Map<string, string>();
  const relevance = new Map<string, boolean>();
  const published: { storyId: string; at: number; pinned: boolean }[] = [];
  for (const run of replayRuns) {
    const runArrivals = buildRunArrivals(db, previousScheduled, run);
    const allFacts = [...stories.flatMap(story => story.itemIds), ...runArrivals.map(arrival => arrival.id)].map(itemId => itemFacts(db, itemId, run.scheduledFor));
    const factsById = new Map(allFacts.map(facts => [facts.id, facts]));
    const input: EngineInput = { arrivals: runArrivals, stories: stories.map(story => ({ ...story, itemFacts: story.itemIds.map(itemId => toEngineItem(factsById.get(itemId)!)) })), baselineSamples: velocitySamples(db, run.scheduledFor), priorBaselines, failedSourceIds: sourcesFailed(db, run.id), references: references(db, vectorVersion), vectorVersion };
    const output = advance(input, cfg, run.scheduledFor);
    for (const assignment of output.assignments) assignments.set(assignment.itemId, assignment.storyId);
    for (const score of output.scores) {
      const story = stories.find(candidate => candidate.id === score.storyId);
      for (const itemId of story?.itemIds ?? output.assignments.filter(assignment => assignment.storyId === score.storyId).map(assignment => assignment.itemId)) relevance.set(itemId, score.relevant);
    }
    stories = updateStories(stories, { ...input, arrivals: allFacts.map(toArrival) }, output, metadata, run.scheduledFor);
    for (const storyId of output.publish) published.push({ storyId, at: run.scheduledFor, pinned: stories.find(story => story.id === storyId)?.pinned ?? false });
    priorBaselines = output.baselines;
    previousScheduled = run.scheduledFor;
  }
  const matching = bCubed(labels.flatMap(label => {
    const actual = assignments.get(label.itemId);
    return actual ? [{ expected: label.storyLabel, actual }] : [];
  }));
  const labelByStory = new Map<string, Set<string>>();
  for (const label of labels) {
    const storyId = assignments.get(label.itemId);
    if (storyId) (labelByStory.get(label.storyLabel) ?? labelByStory.set(label.storyLabel, new Set()).get(label.storyLabel)!).add(storyId);
  }
  const publishedStories = published.filter(entry => !entry.pinned);
  const duplicateRate = publishedStories.filter(entry => [...labelByStory.values()].some(storiesForLabel => storiesForLabel.has(entry.storyId) && storiesForLabel.size > 1)).length / (publishedStories.length || 1);
  const days = new Set(replayRuns.map(run => new Date(run.scheduledFor).toISOString().slice(0, 10))).size;
  return { ...matching, duplicateRate, ...relevanceMetrics(labels, relevance), publishedPerDay: publishedStories.length / (days || 1) };
}

function parseFlags(argv: readonly string[]): Record<string, string | undefined> {
  const flags: Record<string, string | undefined> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith('--')) continue;
    const key = argument.slice(2);
    flags[key] = key === 'json' ? 'true' : argv[++index];
  }
  return flags;
}

function printReports(reports: readonly CalibrationReport[], json: boolean): void {
  if (json) { console.log(JSON.stringify(reports, null, 2)); return; }
  console.table(reports.map(report => ({ preset: report.point.mapPreset, tMatch: report.point.tMatch, tAnchor: report.point.tAnchor, relevance: report.point.relevanceThreshold, bar: report.point.publishBar, matchF1: report.matchF1.toFixed(3), duplicateRate: report.duplicateRate.toFixed(3), relevancePrecision: report.relevancePrecision.toFixed(3), relevanceRecall: report.relevanceRecall.toFixed(3), boundaryPairAccuracy: report.boundaryPairAccuracy.toFixed(3), publishedPerDay: report.publishedPerDay.toFixed(2) })));
  console.log('Matching metric: B-cubed precision/recall/F1. Duplicate rate: Published unpinned Stories sharing a labelled Story with another Published Story.');
  console.log('Best point:', reports[0]);
}

export async function main(argv: readonly string[]): Promise<void> {
  const flags = parseFlags(argv);
  const dumpPath = flags.dump ?? 'tools/calibrate/data/dump.sql';
  const labelsPath = flags.labels;
  if (!labelsPath) throw new Error('--labels is required');
  const [dump, labels] = await Promise.all([readFile(resolve(dumpPath), 'utf8'), readFile(resolve(labelsPath), 'utf8')]);
  const db = openDump(dump);
  const reports = expandGrid(flags).map(point => ({ point, ...replay(db, point, parseLabels(labels)) })).sort((left, right) => right.matchF1 - left.matchF1 || right.relevanceRecall - left.relevanceRecall || left.duplicateRate - right.duplicateRate || Math.abs(left.publishedPerDay - 17.5) - Math.abs(right.publishedPerDay - 17.5));
  printReports(reports, flags.json === 'true');
  db.close();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
