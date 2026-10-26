import { decide, periodFor } from '../../domain/budget.js';
import { BgeM3Embedder, BGE_M3_ESTIMATED_NEURONS_PER_ITEM, type EmbedItem, type EmbedResult } from '../../ports/embedder.js';
import { encodeVector, loadReferences, MODEL_VERSION, RECIPE_VERSION, persistEmbeddings, refreshRelevance } from '../../store/embeddings.js';
import { addActualCost, readLedger } from '../../store/spend.js';
import { recordSpendStats } from '../budgetAlerts.js';
import type { RunContext } from '../runPipeline.js';

export interface Embedder {
  readonly version: string;
  readonly recipe: string;
  embed(items: readonly EmbedItem[]): Promise<EmbedResult>;
}
interface EmbedOptions { embedder?: Embedder }
export const EMBEDDING_BATCH_SIZE = 50;

async function allowed(ctx: RunContext, size: number): Promise<boolean> {
  const ledger = await readLedger(ctx.db, periodFor('workers_ai', ctx.now));
  return decide(ledger, { service: 'workers_ai', estimate: size * BGE_M3_ESTIMATED_NEURONS_PER_ITEM, purpose: 'embed' }, ctx.cfg, ctx.now).allow;
}

async function recordUsage(ctx: RunContext, result: EmbedResult): Promise<void> {
  await addActualCost(ctx.db, { period: periodFor('workers_ai', ctx.now), service: 'workers_ai',
    cost: result.neurons, cap: ctx.cfg.budget.workersAiNeuronsDay });
}

async function embedReferences(ctx: RunContext, embedder: Embedder): Promise<void> {
  const rows = await ctx.db.prepare(`SELECT id, text AS title FROM relevance_references
    WHERE vector IS NULL OR model_version IS NULL OR model_version != ? ORDER BY id`).bind(MODEL_VERSION).all<EmbedItem>();
  for (let offset = 0; offset < rows.results.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = rows.results.slice(offset, offset + EMBEDDING_BATCH_SIZE);
    if (!await allowed(ctx, batch.length)) break;
    const result = await embedder.embed(batch);
    await recordUsage(ctx, result);
    if (result.embeddings.length) await ctx.db.batch([...result.embeddings.map(row => ctx.db.prepare(
      'UPDATE relevance_references SET vector = ?, model_version = ? WHERE id = ?').bind(encodeVector(row.vector), MODEL_VERSION, row.itemId)),
    ctx.db.prepare(`UPDATE item_embeddings SET rel_version = NULL WHERE item_id IN (
      SELECT id FROM items WHERE first_seen_at >= ? AND first_seen_at <= ?)`)
      .bind(ctx.now - 72 * 3600000, ctx.now)]);
  }
}

async function countMissedAttempts(ctx: RunContext, itemIds: readonly string[]): Promise<void> {
  await ctx.db.prepare('UPDATE items SET embed_attempts = embed_attempts + 1 WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(itemIds)).run();
}

export async function embedStage(ctx: RunContext, options: EmbedOptions = {}): Promise<void> {
  const embedder = options.embedder ?? new BgeM3Embedder(ctx.env.AI);
  if (embedder.version !== MODEL_VERSION || embedder.recipe !== RECIPE_VERSION) throw new Error('Unsupported embedding model or recipe');
  await embedReferences(ctx, embedder);
  const refs = await loadReferences(ctx.db);
  const rows = await ctx.db.prepare(`SELECT i.id, i.title, i.excerpt FROM items i
    LEFT JOIN item_embeddings e ON e.item_id = i.id AND e.model_version = ? AND e.recipe_version = ?
    LEFT JOIN stories s ON s.id = i.story_id
    WHERE e.item_id IS NULL AND i.removed_at IS NULL AND i.text_cleared_at IS NULL AND i.first_seen_at <= ?
    AND (s.id IS NULL OR s.state = 'active' OR s.closed_at >= ?) ORDER BY i.first_seen_at, i.id`)
    .bind(MODEL_VERSION, RECIPE_VERSION, ctx.now, ctx.now - 30 * 86400000).all<{ id: string; title: string; excerpt: string | null }>();
  let embedded = 0;
  for (let offset = 0; offset < rows.results.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = rows.results.slice(offset, offset + EMBEDDING_BATCH_SIZE).map(row => ({ ...row, excerpt: row.excerpt ?? undefined }));
    if (!await allowed(ctx, batch.length)) {
      // A refused guard is a run without an embedding too (FR-011a), so the attempts still count.
      await countMissedAttempts(ctx, rows.results.slice(offset).map(row => row.id));
      break;
    }
    const result = await embedder.embed(batch);
    await recordUsage(ctx, result);
    await persistEmbeddings(ctx.db, result, refs, ctx.cfg.relevance.version);
    embedded += result.embeddings.length;
  }
  await refreshRelevance(ctx.db, { now: ctx.now, version: ctx.cfg.relevance.version, refs });
  ctx.stats.itemsEmbedded = (typeof ctx.stats.itemsEmbedded === 'number' ? ctx.stats.itemsEmbedded : 0) + embedded;
  ctx.stats.itemsWaiting = rows.results.length - embedded;
  await recordSpendStats(ctx);
}
