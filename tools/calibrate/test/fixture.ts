import { readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import settings from '../../../apps/pipeline/seed/settings.json';
import { openDump } from '../src/dump.js';

const migrations = new URL('../../../apps/pipeline/migrations/', import.meta.url);
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Runs start here; tests express every time relative to it. */
export const START = Date.UTC(2026, 11, 12);

/** A unit vector along one axis: equal axes are identical, different axes are unrelated. */
export function axis(index: number): Uint8Array {
  const vector = new Float32Array(1024);
  vector[index] = 1;
  return new Uint8Array(vector.buffer);
}

interface ItemSeed {
  id: string; at: number; source?: string; url?: string; repo?: string; publishedAt?: number; removedAt?: number;
  vector?: Uint8Array | null; attempts?: number; trackedOnly?: boolean; storyId?: string; observations?: readonly (readonly [number, number])[];
  relPos?: number; relNeg?: number;
}

/** A dump built from the real migrations, so a schema change breaks these tests instead of the next calibration. */
export class DumpFixture {
  readonly db: DatabaseSync;

  constructor() {
    this.db = openDump(readdirSync(migrations).sort().map(file => readFileSync(new URL(file, migrations), 'utf8')).join('\n'));
    this.db.exec('PRAGMA foreign_keys = OFF');
    for (const [key, value] of Object.entries(settings)) this.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)').run(key, JSON.stringify(value));
    for (const [id, kind] of [['hn', 'hn'], ['github', 'github'], ['rss:openai', 'rss']] as const) {
      this.db.prepare('INSERT INTO sources (id, kind, name, publisher) VALUES (?, ?, ?, ?)').run(id, kind, id, kind === 'rss' ? 'OpenAI' : null);
    }
  }

  run(at: number, options: { status?: string; stage?: string; failed?: readonly string[] } = {}): this {
    const id = `run-${at}`;
    this.db.prepare('INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version) VALUES (?, ?, ?, ?, 0, ?, ?)')
      .run(id, at, at, options.status ?? 'completed', options.stage ?? 'alerted', 'v');
    for (const source of options.failed ?? []) this.db.prepare("INSERT INTO run_sources (run_id, source_id, status) VALUES (?, ?, 'failed')").run(id, source);
    return this;
  }

  item(seed: ItemSeed): this {
    this.db.prepare(`INSERT INTO items (id, source_id, source_key, canonical_url, repo, title, published_at, first_seen_at, story_id, embed_attempts, removed_at, tracked_only)
      VALUES (?, ?, ?, ?, ?, 'title', ?, ?, ?, ?, ?, ?)`).run(seed.id, seed.source ?? 'hn', seed.id, seed.url ?? null, seed.repo ?? null,
      seed.publishedAt ?? null, seed.at, seed.storyId ?? null, seed.attempts ?? 1, seed.removedAt ?? null, seed.trackedOnly ? 1 : 0);
    if (seed.vector) this.db.prepare("INSERT INTO item_embeddings (item_id, model_version, recipe_version, vector, rel_pos, rel_neg) VALUES (?, 'm', 'r', ?, ?, ?)")
      .run(seed.id, seed.vector, seed.relPos ?? 0.6, seed.relNeg ?? 0.3);
    for (const [at, activity] of seed.observations ?? []) this.db.prepare('INSERT INTO observations (item_id, run_id, observed_at, activity) VALUES (?, ?, ?, ?)').run(seed.id, `obs-${at}`, at, activity);
    return this;
  }

  story(seed: { id: string; anchor: string; at: number; closedAt?: number; bumpAt?: number }): this {
    this.db.prepare('INSERT INTO stories (id, state, created_at, anchor_item_id, last_activity_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(seed.id, seed.closedAt ? 'closed' : 'active', seed.at, seed.anchor, seed.bumpAt ?? seed.at, seed.closedAt ?? null);
    if (seed.bumpAt) this.db.prepare("INSERT INTO bumps (story_id, run_id, at, reason, sources) VALUES (?, 'b', ?, 'activity', '[]')").run(seed.id, seed.bumpAt);
    return this;
  }
}
