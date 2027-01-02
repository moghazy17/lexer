import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { configFromSettings } from '../../../apps/pipeline/src/domain/config.js';
import { normKeyFor } from '../../../apps/pipeline/src/domain/normKey.js';
import { referenceSimilarity } from '../../../apps/pipeline/src/domain/relevance.js';
import type { Arrival } from '../../../apps/pipeline/src/domain/storyEngine.js';
import type { Baseline, Config, Ms, ReferenceSet, SourceKind, Vector } from '../../../apps/pipeline/src/domain/types.js';

const seedSettings = createRequire(import.meta.url)('../../../apps/pipeline/seed/settings.json') as typeof import('../../../apps/pipeline/seed/settings.json');

/** Vectors of any other model are dropped at load, so one constant stands for the loaded version. */
export const VECTOR_VERSION = 'dump';
const VECTOR_BYTES = 4096;

/** An Item as the dump holds it. `removed` depends on the replayed time, so the replay sets it from `removedAt`. */
export type DumpItem = Arrival & { readonly removedAt?: Ms; readonly storyId?: string };
export interface DumpStory {
  readonly id: string; readonly anchorItemId: string; readonly createdAt: Ms; readonly closedAt?: Ms; readonly state: 'active' | 'closed';
  readonly publishedAt?: Ms; readonly pinned: boolean; readonly hidden: boolean; readonly merged: boolean;
  readonly relevant: boolean; readonly hotScore: number;
}
export interface DumpRun { readonly id: string; readonly now: Ms; readonly failedSourceIds: ReadonlySet<string> }
export interface Dump {
  readonly config: Config;
  /** Runs whose grouping was saved, oldest first, whatever happened to them afterwards. */
  readonly runs: readonly DumpRun[];
  readonly items: ReadonlyMap<string, DumpItem>;
  readonly stories: ReadonlyMap<string, DumpStory>;
  readonly bumps: readonly { readonly storyId: string; readonly at: Ms }[];
  readonly baselines: readonly Baseline[];
}

type Row = Record<string, unknown>;

function required<T>(row: Row, field: string, type: 'string' | 'number'): T {
  if (typeof row[field] !== type) throw new Error(`dump column ${field} must be a ${type}, got ${typeof row[field]}`);
  return row[field] as T;
}
const text = (row: Row, field: string) => required<string>(row, field, 'string');
const number = (row: Row, field: string) => required<number>(row, field, 'number');
const flag = (row: Row, field: string) => number(row, field) === 1;
// A wrong type throws instead of reading as missing: that is how publish dates were once lost.
const optionalText = (row: Row, field: string) => row[field] === null ? undefined : text(row, field);
const optionalNumber = (row: Row, field: string) => row[field] === null ? undefined : number(row, field);

function decodeVector(value: unknown): Vector {
  if (!(value instanceof Uint8Array) || value.byteLength !== VECTOR_BYTES) throw new Error('embedding vector must contain 1024 float32 values');
  return new Float32Array(value.slice().buffer);
}

export function openDump(sql: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  // D1 exports tables alphabetically, so rows can arrive before the rows they reference.
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(sql);
  return db;
}

function loadReferences(db: DatabaseSync, modelVersion: string): ReferenceSet {
  const rows = db.prepare('SELECT polarity, vector FROM relevance_references WHERE model_version = ? AND vector IS NOT NULL').all(modelVersion) as Row[];
  const vectors = (polarity: string) => rows.filter(row => row.polarity === polarity).map(row => decodeVector(row.vector));
  return { positives: vectors('positive'), negatives: vectors('negative') };
}

interface Embedding { readonly vector: Vector; readonly relPos: number; readonly relNeg: number }
function loadEmbeddings(db: DatabaseSync): Map<string, Embedding> {
  const current = db.prepare(`SELECT model_version, recipe_version FROM item_embeddings
    GROUP BY model_version, recipe_version ORDER BY COUNT(*) DESC LIMIT 1`).get() as Row | undefined;
  if (!current) return new Map();
  const references = loadReferences(db, text(current, 'model_version'));
  // Production refreshes similarity for the last 72h only, so older rows can predate the current examples.
  const refresh = references.positives.length > 0 && references.negatives.length > 0;
  const rows = db.prepare('SELECT item_id, vector, rel_pos, rel_neg FROM item_embeddings WHERE model_version = ? AND recipe_version = ?')
    .iterate(text(current, 'model_version'), text(current, 'recipe_version')) as Iterable<Row>;
  const embeddings = new Map<string, Embedding>();
  for (const row of rows) {
    const vector = decodeVector(row.vector);
    const similarity = refresh ? referenceSimilarity(vector, references) : { relPos: optionalNumber(row, 'rel_pos') ?? 0, relNeg: optionalNumber(row, 'rel_neg') ?? 0 };
    embeddings.set(text(row, 'item_id'), { vector, ...similarity });
  }
  return embeddings;
}

function loadObservations(db: DatabaseSync): Map<string, { at: Ms; activity: number }[]> {
  const observations = new Map<string, { at: Ms; activity: number }[]>();
  for (const row of db.prepare('SELECT item_id, observed_at, activity FROM observations ORDER BY observed_at, run_id').iterate() as Iterable<Row>) {
    const id = text(row, 'item_id');
    const list = observations.get(id) ?? [];
    list.push({ at: number(row, 'observed_at'), activity: number(row, 'activity') });
    observations.set(id, list);
  }
  return observations;
}

function loadItems(db: DatabaseSync): Map<string, DumpItem> {
  const embeddings = loadEmbeddings(db);
  const observations = loadObservations(db);
  const rows = db.prepare(`SELECT i.id, i.source_id, i.author, i.canonical_url, i.repo, i.hf_model, i.published_at, i.first_seen_at, i.backfill,
    i.embed_attempts, i.removed_at, i.tracked_only, i.story_id, s.kind, s.publisher FROM items i JOIN sources s ON s.id = i.source_id
    ORDER BY i.first_seen_at, i.id`).all() as Row[];
  return new Map(rows.map(row => {
    const id = text(row, 'id');
    const embedding = embeddings.get(id);
    const sourceId = text(row, 'source_id');
    const kind = text(row, 'kind') as SourceKind;
    return [id, { id, sourceId, sourceKind: kind, publisher: optionalText(row, 'publisher'),
      normKey: normKeyFor({ kind, sourceId, author: optionalText(row, 'author') ?? null }),
      canonicalUrl: optionalText(row, 'canonical_url'), repo: optionalText(row, 'repo'), hfModel: optionalText(row, 'hf_model'),
      publishedAt: optionalNumber(row, 'published_at'), firstSeenAt: number(row, 'first_seen_at'), backfill: flag(row, 'backfill'),
      trackedOnly: flag(row, 'tracked_only'), removed: false, removedAt: optionalNumber(row, 'removed_at'), storyId: optionalText(row, 'story_id'),
      embedAttempts: number(row, 'embed_attempts'), observations: observations.get(id) ?? [],
      vector: embedding?.vector, vectorVersion: VECTOR_VERSION, relPos: embedding?.relPos ?? 0, relNeg: embedding?.relNeg ?? 0 }];
  }));
}

function loadStories(db: DatabaseSync): Map<string, DumpStory> {
  return new Map((db.prepare('SELECT * FROM stories').all() as Row[]).map(row => [text(row, 'id'), {
    id: text(row, 'id'), anchorItemId: text(row, 'anchor_item_id'), createdAt: number(row, 'created_at'), closedAt: optionalNumber(row, 'closed_at'),
    state: text(row, 'state') as DumpStory['state'], publishedAt: optionalNumber(row, 'published_at'), pinned: flag(row, 'pinned'), hidden: flag(row, 'hidden'),
    merged: row.merged_into !== null, relevant: flag(row, 'relevant'), hotScore: number(row, 'hot_score') }]));
}

function loadRuns(db: DatabaseSync): DumpRun[] {
  const failed = db.prepare("SELECT source_id FROM run_sources WHERE run_id = ? AND status = 'failed'");
  // Grouping commits with the 'matched' stage, so a run that failed later still grouped its Items.
  return (db.prepare(`SELECT id, started_at FROM runs WHERE stage IN ('matched', 'scored', 'maintained', 'summarized', 'alerted')
    ORDER BY started_at, id`).all() as Row[]).map(row => ({ id: text(row, 'id'), now: number(row, 'started_at'),
    failedSourceIds: new Set((failed.all(text(row, 'id')) as Row[]).map(source => text(source, 'source_id'))) }));
}

function loadDumpConfig(db: DatabaseSync): Config {
  const settings = (db.prepare('SELECT key, value FROM settings').all() as Row[])
    .map(row => ({ key: text(row, 'key'), value: text(row, 'value') }));
  // Older dumps predate the Haiku Relevance check or the Find and Safety check settings.
  for (const key of [
    'relevance.max_checks_per_run', 'relevance.news_mark',
    'publish.live', 'publish.finds_per_day', 'publish.finds_per_source', 'publish.papers_per_day', 'publish.find_mark', 'publish.news_per_day',
    'safety.min_account_days', 'safety.min_stars', 'safety.max_forks', 'safety.max_followers',
  ] as const) {
    if (!settings.some(row => row.key === key)) settings.push({ key, value: JSON.stringify(seedSettings[key]) });
  }
  return configFromSettings(settings);
}

export function loadDump(db: DatabaseSync): Dump {
  return {
    config: loadDumpConfig(db),
    runs: loadRuns(db), items: loadItems(db), stories: loadStories(db),
    bumps: (db.prepare('SELECT story_id, at FROM bumps ORDER BY at').all() as Row[]).map(row => ({ storyId: text(row, 'story_id'), at: number(row, 'at') })),
    baselines: (db.prepare('SELECT norm_key, median, mad, n, fitted_at FROM baselines ORDER BY fitted_at, run_id').all() as Row[]).map(row => ({
      normKey: text(row, 'norm_key'), median: number(row, 'median'), mad: number(row, 'mad'), n: number(row, 'n'), fittedAt: number(row, 'fitted_at') })),
  };
}
