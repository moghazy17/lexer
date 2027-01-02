import { MATCH_WINDOW_MS } from '../domain/matching.js';
import { BASELINE_WINDOW_START_MS, BASELINE_WINDOW_END_MS } from '../domain/hotScore.js';
import { identityKeys, type IdentityKey } from '../domain/matching.js';
import { velocityEvidence } from '../domain/hotScore.js';
import { normKeyFor } from '../domain/normKey.js';
import { checkRelevance } from '../domain/relevance.js';
import { SELECTION_WINDOW_MS } from '../domain/selection.js';
import type { Arrival, EngineInput, EngineItem, EngineResult, EngineStory } from '../domain/storyEngine.js';
import type { Config, ItemFacts, NormKey, SourceKind, VelocitySample } from '../domain/types.js';
import type { RunStats } from './runs.js';
import { decodeVector, loadReferences, MODEL_VERSION, RECIPE_VERSION, VECTOR_VERSION, type VectorBlob } from './embeddings.js';

export const CLOSED_RETENTION_MS = 30 * 86400000;
interface LoadOptions { now: number; cfg: Config; runId: string; itemPageSize?: number }
// D1 caps one result at 50 MB and returns vectors as JSON number arrays, so Items load in pages.
const ITEM_PAGE_SIZE = 400;
interface ItemRow {
  id: string; source_id: string; kind: SourceKind; publisher: string | null; author: string | null;
  canonical_url: string | null; repo: string | null; hf_model: string | null; published_at: number | null;
  first_seen_at: number; backfill: number; removed_at: number | null; story_id: string | null;
  embed_attempts: number; vector: Float32Array | null; rel_pos: number | null; rel_neg: number | null;
  tracked_only: number; skipped_at: number | null; all_observations: number;
}
type RawItemRow = Omit<ItemRow, 'vector'> & { vector: VectorBlob | null };
interface StoryRow {
  id: string; state: 'active' | 'closed'; anchor_item_id: string; previous_story_id: string | null;
  created_at: number; selected_at: number | null; last_item_joined_at: number | null; safety_signs: number | null;
  last_activity_at: number; closed_at: number | null; hot_score: number; relevant: number;
  relevance_score: number; published_at: number | null; pinned: number; hidden: number;
  merged_into: string | null; summary_mode: EngineStory['summaryMode']; summary_sources: string;
}
type Observation = { at: number; activity: number };
const eligibleStories = "SELECT id FROM stories WHERE state = 'active' OR closed_at >= ?";
// Old Stories remain linkable by identity after their embeddings have been pruned.
const matchingArrivalKeys = `SELECT k.story_id FROM story_keys k JOIN items i ON i.story_id IS NULL AND i.removed_at IS NULL AND i.skipped_at IS NULL
  AND ((k.kind = 'url' AND k.key = i.canonical_url) OR (k.kind = 'repo' AND k.key = i.repo)
    OR (k.kind = 'model' AND k.key = i.hf_model))`;

function normKey(row: ItemRow): string {
  return normKeyFor({ kind: row.kind, sourceId: row.source_id, author: row.author });
}

function itemFacts(row: ItemRow, observations: readonly Observation[]): EngineItem {
  return { id: row.id, sourceId: row.source_id, sourceKind: row.kind, publisher: row.publisher ?? undefined, normKey: normKey(row),
    canonicalUrl: row.canonical_url ?? undefined, repo: row.repo ?? undefined, hfModel: row.hf_model ?? undefined,
    publishedAt: row.published_at ?? undefined, firstSeenAt: row.first_seen_at, backfill: row.backfill === 1,
    removed: row.removed_at !== null, trackedOnly: row.tracked_only === 1, observations,
    relPos: row.rel_pos ?? undefined, relNeg: row.rel_neg ?? undefined };
}

interface StoryFacts { observations: Map<string, Observation[]>; keys: IdentityKey[]; now: number }
function engineStory(row: StoryRow, items: ItemRow[], facts: StoryFacts): EngineStory {
  const anchor = items.find(item => item.id === row.anchor_item_id);
  return { id: row.id, state: row.state, anchorItemId: row.anchor_item_id, previousStoryId: row.previous_story_id ?? undefined,
    createdAt: row.created_at, safetySigns: row.safety_signs ?? undefined, selectedAt: row.selected_at ?? undefined, lastItemJoinedAt: items.reduce((latest, item) => Math.max(latest, item.first_seen_at), row.last_item_joined_at ?? 0),
    lastActivityAt: row.last_activity_at, closedAt: row.closed_at ?? undefined, hotScore: row.hot_score,
    relevant: row.relevant === 1, relevanceScore: row.relevance_score, published: row.published_at !== null,
    publishedAt: row.published_at ?? undefined, pinned: row.pinned === 1, hidden: row.hidden === 1,
    mergedInto: row.merged_into ?? undefined, summaryMode: row.summary_mode, summarySources: JSON.parse(row.summary_sources) as string[],
    keys: facts.keys, itemFacts: items.map(item => itemFacts(item, facts.observations.get(item.id) ?? [])),
    anchor: anchor?.vector ? { vector: anchor.vector, vectorVersion: VECTOR_VERSION } : undefined,
    items: items.flatMap(item => item.vector && (row.state === 'closed' || item.first_seen_at >= facts.now - MATCH_WINDOW_MS)
      ? [{ itemId: item.id, at: item.first_seen_at, vector: item.vector, vectorVersion: VECTOR_VERSION }] : []) };
}

/** Loads Items with their observations. Every page reads only its own rows: D1 refuses queries when it is overloaded. */
async function loadItemRows(db: D1Database, now: number, pageSize: number) {
  const cutoff = now - CLOSED_RETENTION_MS;
  const rows: ItemRow[] = [];
  const observations = new Map<string, Observation[]>();
  let after: { at: number; id: string } = { at: -1, id: '' };
  for (;;) {
    const page = await db.prepare(`SELECT i.*, s.kind, s.publisher, CASE WHEN (i.story_id IS NULL AND i.skipped_at IS NULL) OR i.first_seen_at >= ?
      OR (st.state = 'active' AND st.anchor_item_id = i.id) OR (st.state = 'closed' AND st.closed_at >= ?) THEN e.vector END AS vector,
      e.rel_pos, e.rel_neg, COALESCE(st.state = 'active' OR st.closed_at >= ?, i.story_id IS NULL AND i.skipped_at IS NULL) AS all_observations
      FROM items i JOIN sources s ON s.id = i.source_id LEFT JOIN stories st ON st.id = i.story_id
      LEFT JOIN item_embeddings e ON e.item_id = i.id AND e.model_version = ? AND e.recipe_version = ?
      WHERE i.first_seen_at <= ? AND (i.first_seen_at, i.id) > (?, ?)
        AND (st.state = 'active' OR st.closed_at >= ? OR (i.story_id IS NULL AND i.removed_at IS NULL AND i.skipped_at IS NULL)
        OR EXISTS (SELECT 1 FROM observations o WHERE o.item_id = i.id AND o.observed_at >= ? AND o.observed_at < ?))
      ORDER BY i.first_seen_at, i.id LIMIT ?`)
      .bind(now - MATCH_WINDOW_MS, cutoff, cutoff, MODEL_VERSION, RECIPE_VERSION, now, after.at, after.id, cutoff,
        now - BASELINE_WINDOW_START_MS, now - BASELINE_WINDOW_END_MS, pageSize).all<RawItemRow>();
    if (page.results.length) await loadObservations(db, { now, items: page.results, into: observations });
    for (const row of page.results) rows.push({ ...row, vector: row.vector ? decodeVector(row.vector) : null });
    const last = page.results.at(-1);
    if (!last || page.results.length < pageSize) return { rows, observations };
    after = { at: last.first_seen_at, id: last.id };
  }
}

async function loadObservations(db: D1Database, page: { now: number; items: readonly RawItemRow[]; into: Map<string, Observation[]> }): Promise<void> {
  const loaded = await db.prepare(`SELECT o.item_id, o.observed_at AS at, o.activity FROM json_each(?) j JOIN observations o ON o.item_id = j.value
    WHERE o.observed_at <= ? ORDER BY o.observed_at, o.run_id`)
    .bind(JSON.stringify(page.items.map(item => item.id)), page.now).all<Observation & { item_id: string }>();
  for (const { item_id, at, activity } of loaded.results) {
    const observations = page.into.get(item_id) ?? [];
    observations.push({ at, activity });
    page.into.set(item_id, observations);
  }
  // Other Items only feed the baselines: the window, plus the observation before it to measure the first velocity.
  const start = page.now - BASELINE_WINDOW_START_MS;
  const end = page.now - BASELINE_WINDOW_END_MS;
  for (const { id } of page.items.filter(item => !item.all_observations)) {
    const observations = page.into.get(id) ?? [];
    const before = observations.filter(({ at }) => at < start).at(-1)?.at;
    page.into.set(id, observations.filter(({ at }) => at === before || (at >= start && at < end)));
  }
}

async function loadRows(db: D1Database, options: LoadOptions) {
  const { now, itemPageSize = ITEM_PAGE_SIZE } = options;
  const cutoff = now - CLOSED_RETENTION_MS;
  return Promise.all([
    // A join counts as activity, so Bumps are read only for Stories active within the selection window.
    db.prepare(`SELECT s.*, CASE WHEN s.published_at IS NULL AND s.last_activity_at >= ? THEN (
        SELECT MAX(b.at) FROM bumps b WHERE b.story_id = s.id AND b.reason = 'new_item') END AS last_item_joined_at
      FROM stories s WHERE id IN (${eligibleStories}) OR id IN (${matchingArrivalKeys}) ORDER BY id`).bind(now - SELECTION_WINDOW_MS, cutoff).all<StoryRow>(),
    loadItemRows(db, now, itemPageSize),
    db.prepare(`SELECT k.* FROM story_keys k WHERE story_id IN (${eligibleStories}) OR story_id IN (${matchingArrivalKeys}) ORDER BY kind, key`).bind(cutoff)
      .all<IdentityKey & { story_id: string }>(),
    db.prepare('SELECT DISTINCT norm_key AS normKey FROM baselines ORDER BY norm_key').all<{ normKey: NormKey }>(),
  ]);
}

function grouped<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) { const id = key(row); const group = groups.get(id) ?? []; group.push(row); groups.set(id, group); }
  return groups;
}

export async function loadEngineInput(db: D1Database, options: LoadOptions): Promise<EngineInput> {
  const [storyRows, { rows: itemRows, observations }, keyRows, baselineKeys] = await loadRows(db, options);
  const byStory = grouped(itemRows.filter(row => row.story_id !== null), row => row.story_id!);
  const keys = grouped(keyRows.results, row => row.story_id);
  const failed = await db.prepare("SELECT source_id FROM run_sources WHERE run_id = ? AND status = 'failed'")
    .bind(options.runId).all<{ source_id: string }>();
  const arrivals: Arrival[] = itemRows.filter(row => row.story_id === null && row.removed_at === null && row.skipped_at === null).map(row => ({
    ...itemFacts(row, observations.get(row.id) ?? []), embedAttempts: row.embed_attempts,
    vector: row.vector ?? undefined, vectorVersion: VECTOR_VERSION,
    relPos: row.rel_pos ?? 0, relNeg: row.rel_neg ?? 0,
  }));
  const baselineSamples: VelocitySample[] = itemRows.filter(row => row.removed_at === null && row.kind !== 'rss').flatMap(row => {
    const facts: ItemFacts = { ...itemFacts(row, observations.get(row.id) ?? []), vector: new Float32Array(0) };
    return velocityEvidence(facts, options.now).filter(sample => sample.at >= options.now - BASELINE_WINDOW_START_MS && sample.at < options.now - BASELINE_WINDOW_END_MS)
      .map(sample => ({ ...sample, normKey: facts.normKey }));
  });
  return { arrivals, stories: storyRows.results.map(row => engineStory(row, byStory.get(row.id) ?? [], { observations, keys: keys.get(row.id) ?? [], now: options.now })),
    baselineSamples, baselineKeys: baselineKeys.results.map(row => row.normKey), failedSourceIds: new Set(failed.results.map(row => row.source_id)),
    references: await loadReferences(db), vectorVersion: VECTOR_VERSION };
}

interface JsonInsert { table: string; columns: string[]; rows: readonly (readonly unknown[])[]; conflict: string }
function insertJson(db: D1Database, { table, columns, rows, conflict }: JsonInsert): D1PreparedStatement {
  return db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map((_, index) => `json_extract(value, '$[${index}]')`).join(', ')}
    FROM json_each(?) WHERE 1 ON CONFLICT ${conflict}`).bind(JSON.stringify(rows));
}

interface PersistOptions extends LoadOptions { input: EngineInput; stats: RunStats }

function groupingStatements(db: D1Database, result: EngineResult, options: PersistOptions): D1PreparedStatement[] {
  const arrivals = new Map(options.input.arrivals.map(item => [item.id, item]));
  return [
    insertJson(db, { table: 'stories', columns: ['id', 'anchor_item_id', 'previous_story_id', 'created_at', 'last_activity_at'],
      rows: result.newStories.map(story => [story.id, story.anchorItemId, story.previousStoryId ?? null, options.now, options.now]), conflict: '(id) DO NOTHING' }),
    db.prepare(`UPDATE items SET story_id = json_extract(j.value, '$.storyId') FROM json_each(?) j
      WHERE items.id = json_extract(j.value, '$.itemId') AND items.story_id IS NULL`).bind(JSON.stringify(result.assignments)),
    insertJson(db, { table: 'story_keys', columns: ['kind', 'key', 'story_id'], rows: result.assignments.flatMap(assignment =>
      identityKeys(arrivals.get(assignment.itemId)!).map(key => [key.kind, key.key, assignment.storyId])), conflict: '(kind, key, story_id) DO NOTHING' }),
  ];
}

function scoreStatements(db: D1Database, result: EngineResult, options: PersistOptions): D1PreparedStatement[] {
  const byStory = grouped([...options.input.stories.flatMap(story => story.itemFacts.map(item => ({ storyId: story.id, item }))),
    ...result.assignments.map(assignment => ({ storyId: assignment.storyId, item: options.input.arrivals.find(item => item.id === assignment.itemId)! }))], row => row.storyId);
  const scores = result.scores.map(score => ({ ...score, relevanceScore: checkRelevance((byStory.get(score.storyId) ?? [])
    .flatMap(({ item }) => !item.removed && item.relPos !== undefined && item.relNeg !== undefined && ('vector' in item ? !!item.vector : true)
      ? [{ relPos: item.relPos, relNeg: item.relNeg }] : []), options.cfg).score }));
  return [db.prepare(`UPDATE stories SET hot_score = json_extract(j.value, '$.hot'), hot_breakdown = json_extract(j.value, '$.breakdown'),
    relevant = json_extract(j.value, '$.relevant'), relevance_score = json_extract(j.value, '$.relevanceScore')
    FROM json_each(?) j WHERE stories.id = json_extract(j.value, '$.storyId')`).bind(JSON.stringify(scores)),
  insertJson(db, { table: 'baselines', columns: ['norm_key', 'run_id', 'median', 'mad', 'n', 'fitted_at'],
    rows: result.baselines.map(baseline => [baseline.normKey, options.runId, baseline.median, baseline.mad, baseline.n, baseline.fittedAt]),
    conflict: '(norm_key, run_id) DO NOTHING' })];
}

function lifetimeStatements(db: D1Database, result: EngineResult, options: PersistOptions): D1PreparedStatement[] {
  const previous = new Map(options.input.stories.map(story => [story.id, story]));
  const activity = result.bumps.map(bump => {
    const story = previous.get(bump.storyId);
    const at = bump.reason === 'new_item' ? options.now : Math.max(story?.lastActivityAt ?? options.now,
      ...story?.itemFacts.filter(item => !item.removed && item.sourceKind !== 'x').flatMap(item => item.observations
        .filter((observation, index) => index > 0 && observation.activity > item.observations[index - 1]!.activity)
        .map(observation => observation.at)) ?? []);
    const sources = new Set(story?.itemFacts.filter(item => !item.removed).map(item => item.sourceId));
    for (const assignment of result.assignments.filter(assignment => assignment.storyId === bump.storyId)) {
      sources.add(options.input.arrivals.find(item => item.id === assignment.itemId)!.sourceId);
    }
    return { ...bump, at, sources: [...sources].sort() };
  });
  return [insertJson(db, { table: 'bumps', columns: ['story_id', 'run_id', 'at', 'reason', 'sources'],
    rows: activity.map(bump => [bump.storyId, options.runId, bump.at, bump.reason, JSON.stringify(bump.sources)]), conflict: '(story_id, run_id) DO NOTHING' }),
  db.prepare(`UPDATE stories SET last_activity_at = MAX(last_activity_at, json_extract(j.value, '$.at'))
    FROM json_each(?) j WHERE stories.id = json_extract(j.value, '$.storyId')`).bind(JSON.stringify(activity)),
  db.prepare(`UPDATE stories SET state = 'closed', closed_at = COALESCE(closed_at, ?) WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(options.now, JSON.stringify(result.closures))];
}

function storiesWithNewRepos(result: EngineResult, input: EngineInput): string[] {
  const reposByStory = new Map(input.stories.filter(story => !story.published).map(story => [
    story.id, new Set(story.itemFacts.filter(item => !item.removed && item.repo).map(item => item.repo!.toLowerCase())),
  ]));
  const arrivals = new Map(input.arrivals.map(item => [item.id, item]));
  const changed = new Set<string>();
  for (const { storyId, itemId } of result.assignments) {
    const repo = arrivals.get(itemId)?.repo?.toLowerCase();
    const knownRepos = reposByStory.get(storyId);
    if (repo && knownRepos && !knownRepos.has(repo)) changed.add(storyId);
  }
  return [...changed];
}

export async function persistGrouping(db: D1Database, result: EngineResult, options: PersistOptions): Promise<void> {
  const newStories = new Set(result.newStories.map(story => story.id));
  const joined = [...new Set(result.assignments.map(assignment => assignment.storyId))].filter(id => !newStories.has(id));
  Object.assign(options.stats, { storiesCreated: result.newStories.length, storiesBumped: result.bumps.length,
    storiesClosed: result.closures.length, storiesPublished: 0,
    itemsWaiting: options.stats.itemsWaiting ?? options.input.arrivals.filter(item => !item.vector).length,
    candidates: [...result.candidates], summaryNeeds: [...result.summaryNeeds], engineNow: options.now });
  const newRepos = storiesWithNewRepos(result, options.input);
  await db.batch([...groupingStatements(db, result, options),
    ...(joined.length ? [db.prepare('UPDATE stories SET verdict_stale = 1 WHERE published_at IS NULL AND id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(joined))] : []),
    // A stored Safety check covers the repos present when it ran.
    ...(newRepos.length ? [db.prepare('UPDATE stories SET safety_signs = NULL, safety_at = NULL WHERE published_at IS NULL AND id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(newRepos))] : []),
    ...scoreStatements(db, result, options), ...lifetimeStatements(db, result, options),
    db.prepare("UPDATE runs SET stage = 'matched', stats = ? WHERE id = ?")
      .bind(JSON.stringify(options.stats), options.runId)]);
}

/** Skips Items still unassigned after the match window so they never surface as new Stories. */
export async function skipStaleArrivals(db: D1Database, now: number): Promise<number> {
  const result = await db.prepare(`UPDATE items SET skipped_at = ?
    WHERE story_id IS NULL AND removed_at IS NULL AND skipped_at IS NULL AND first_seen_at < ?`).bind(now, now - MATCH_WINDOW_MS).run();
  return result.meta.changes;
}

export async function pruneClosedStories(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE items SET title = '', excerpt = NULL, text_cleared_at = COALESCE(text_cleared_at, ?)
      WHERE source_id IN (SELECT id FROM sources WHERE kind = 'x') AND story_id IN (
        SELECT id FROM stories WHERE state = 'closed' AND closed_at <= ?)`)
      .bind(now, now - CLOSED_RETENTION_MS),
    db.prepare(`DELETE FROM item_embeddings WHERE item_id IN (SELECT i.id FROM items i JOIN stories s ON s.id = i.story_id
      WHERE s.state = 'closed' AND s.closed_at < ?)`).bind(now - CLOSED_RETENTION_MS),
  ]);
}
