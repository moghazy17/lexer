import { describe, expect, test } from 'vitest';
import settings from '../../../apps/pipeline/seed/settings.json';
import { bCubed, buildRunArrivals, expandGrid, openDump, parseLabels, replay, type GridPoint } from '../src/calibrate.js';

const point: GridPoint = { tMatch: 0.8, tAnchor: 0.7, relevanceThreshold: 0, mapKnots: [[0, 0], [2, 0.35], [5, 1.4], [6, 1.5]], mapPreset: 'baseline', publishBar: 1 };
const vector = new Uint8Array(4096);
// The dump carries the seeded settings, as a real export does.
const settingsSql = Object.entries(settings).map(([key, value]) => `INSERT INTO settings VALUES ('${key}', '${JSON.stringify(value)}');`).join(' ');
const dump = `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE runs (id TEXT PRIMARY KEY, scheduled_for INTEGER, status TEXT); CREATE TABLE items (id TEXT PRIMARY KEY, source_id TEXT, canonical_url TEXT, repo TEXT, hf_model TEXT, published_at INTEGER, first_seen_at INTEGER, backfill INTEGER, embed_attempts INTEGER, removed_at INTEGER); CREATE TABLE sources (id TEXT PRIMARY KEY, kind TEXT, publisher TEXT); CREATE TABLE observations (item_id TEXT, run_id TEXT, observed_at INTEGER, activity REAL); CREATE TABLE item_embeddings (item_id TEXT PRIMARY KEY, model_version TEXT, vector BLOB, rel_pos REAL, rel_neg REAL); CREATE TABLE relevance_references (id TEXT, polarity TEXT, vector BLOB, model_version TEXT); CREATE TABLE run_sources (run_id TEXT, source_id TEXT, status TEXT); CREATE TABLE stories (anchor_item_id TEXT, pinned INTEGER, hidden INTEGER, summary_mode TEXT, summary_sources TEXT); INSERT INTO sources VALUES ('hn', 'hn', NULL); ${settingsSql} INSERT INTO runs VALUES ('r1', 1000, 'completed'); INSERT INTO items VALUES ('a', 'hn', 'u', NULL, NULL, 0, 1000, 0, 0, NULL); INSERT INTO observations VALUES ('a', 'r1', 1000, 2);`;

describe('calibration pure pieces', () => {
  test('calculates B-cubed matching precision and recall', () => {
    expect(bCubed([{ expected: 'one', actual: 'a' }, { expected: 'one', actual: 'b' }, { expected: 'two', actual: 'b' }])).toMatchObject({ matchPrecision: 2 / 3, matchRecall: 2 / 3 });
  });

  test('expands a named hot preset across flag grids', () => {
    expect(expandGrid({ 't-match': '0.8,0.9', 't-anchor': '0.7', relevance: '0', 'publish-bar': '1,2', 'hot-presets': 'baseline' })).toHaveLength(4);
  });

  test('builds run arrivals and metrics from a tiny SQL dump', () => {
    const db = openDump(dump);
    db.prepare('INSERT INTO item_embeddings VALUES (?, ?, ?, ?, ?)').run('a', 'v1', vector, 1, 0);
    expect(buildRunArrivals(db, undefined, { id: 'r1', scheduledFor: 1000 })).toMatchObject([{ id: 'a', sourceId: 'hn', observations: [{ at: 1000, activity: 2 }] }]);
    const metrics = replay(db, point, parseLabels('{"item_id":"a","story_label":"release","on_topic":true}'));
    expect(metrics.matchF1).toBe(1);
    expect(metrics.relevanceRecall).toBe(1);
    db.close();
  });
});
