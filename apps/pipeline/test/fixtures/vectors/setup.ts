import { env } from 'cloudflare:workers';
import { seededConfig } from '../../domain/helpers/config.js';
import { Http } from '../../../src/sources/http.js';
import type { RunContext } from '../../../src/run/runPipeline.js';
import type { EmbedItem } from '../../../src/ports/embedder.js';
import { ModelError } from '../../../src/ports/summarizer.js';

export const now = Date.parse('2026-10-25T12:00:00Z');
export const day = 86400000;
export function vector(axis = 0): Float32Array { const v = new Float32Array(1024); v[axis] = 1; return v; }
export const embedder = {
  version: 'bge-m3@1', recipe: 't+e500@1',
  async embed(items: readonly EmbedItem[]) {
    return { embeddings: items.map(item => ({ itemId: item.id, vector: vector(item.title === 'different' ? 1 : 0) })),
      failures: [], neurons: items.length, neuronsEstimated: false };
  },
};
export function context(at = now, runId = 'run'): RunContext {
  return { runId, now: at, db: env.DB, env, cfg: seededConfig, stats: {}, http: new Http(async () => { throw new Error('Unexpected HTTP request'); }) };
}
export async function reset(): Promise<void> {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  await env.DB.prepare('UPDATE stories SET previous_story_id = NULL, merged_into = NULL').run();
  for (const table of ['story_keys', 'bumps', 'baselines', 'stories', 'item_embeddings', 'observations', 'star_snapshots', 'run_sources', 'items', 'runs', 'sources', 'relevance_references', 'spend', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('run', ?, ?, 'completed', 0, 'test')").bind(now, now).run();
  for (const [id, kind] of [['hn', 'hn'], ['x', 'x'], ['hf-models', 'hf_models'], ['rss:lab', 'rss'], ['github', 'github']]) {
    await env.DB.prepare('INSERT INTO sources (id, kind, name, publisher) VALUES (?, ?, ?, ?)').bind(id, kind, id, 'Lab').run();
  }
  await env.DB.prepare('INSERT INTO relevance_references (id, polarity, "group", text, vector, model_version) VALUES (?, ?, ?, ?, ?, ?)')
    .bind('positive', 'positive', 'test', 'release', vector().buffer, embedder.version).run();
}
export async function item(id: string, options: { source?: string; at?: number; url?: string; repo?: string; model?: string; title?: string; attempts?: number } = {}): Promise<void> {
  await env.DB.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at, canonical_url, repo, hf_model, embed_attempts, author)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'alice')`).bind(id, options.source ?? 'hn', id, options.title ?? 'release', options.at ?? now,
    options.url ?? null, options.repo ?? null, options.model ?? null, options.attempts ?? 0).run();
  await env.DB.prepare("INSERT INTO observations (item_id, run_id, observed_at, activity) VALUES (?, 'run', ?, 10000)").bind(id, options.at ?? now).run();
}
export async function story(id: string, options: { at?: number; closed?: number; hidden?: boolean; pinned?: boolean; axis?: number; url?: string } = {}): Promise<void> {
  await item(id, { at: options.at, url: options.url });
  await env.DB.prepare(`INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at, state, closed_at, hidden, pinned)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, id, options.at ?? now, options.at ?? now,
    options.closed === undefined ? 'active' : 'closed', options.closed ?? null, Number(options.hidden ?? false), Number(options.pinned ?? false)).run();
  await env.DB.prepare('UPDATE items SET story_id = ? WHERE id = ?').bind(id, id).run();
  await env.DB.prepare(`INSERT INTO item_embeddings (item_id, model_version, recipe_version, vector, rel_pos, rel_neg, rel_version)
    VALUES (?, ?, ?, ?, 1, 0, ?)`).bind(id, embedder.version, embedder.recipe, vector(options.axis).buffer, seededConfig.relevance.version).run();
  if (options.url) await env.DB.prepare("INSERT INTO story_keys (kind, key, story_id) VALUES ('url', ?, ?)").bind(options.url, id).run();
}

/** No model is reachable in tests: a summarize stage given these sees the fallback as down, never the real binding. */
export const offlineSummarizers = {
  fallback: { mode: 'fallback' as const, async summarize(): Promise<never> { throw new ModelError('offline in tests'); } },
};
