import { decide, periodFor } from '../../domain/budget.js';
import { BgeM3Embedder, BGE_M3_ESTIMATED_NEURONS_PER_ITEM, EMBEDDING_BATCH_SIZE, type Embedder, type EmbedResult } from '../../ports/embedder.js';
import { countMissedAttempts, listItemsNeedingEmbeddings, listUnembeddedReferences, loadReferences, MODEL_VERSION, RECIPE_VERSION, persistEmbeddings, persistReferenceEmbeddings, refreshRelevance } from '../../store/embeddings.js';
import { addActualCost, readLedger } from '../../store/spend.js';
import { recordSpendStats } from '../budgetAlerts.js';
import type { RunContext } from '../runPipeline.js';

interface EmbedOptions { embedder?: Embedder }

async function allowed(ctx: RunContext, size: number): Promise<boolean> {
  const ledger = await readLedger(ctx.db, periodFor('workers_ai', ctx.now));
  return decide(ledger, { service: 'workers_ai', estimate: size * BGE_M3_ESTIMATED_NEURONS_PER_ITEM, purpose: 'embed' }, ctx.cfg, ctx.now).allow;
}

async function recordUsage(ctx: RunContext, result: EmbedResult): Promise<void> {
  await addActualCost(ctx.db, { period: periodFor('workers_ai', ctx.now), service: 'workers_ai',
    cost: result.neurons, cap: ctx.cfg.budget.workersAiNeuronsDay });
}

async function embedReferences(ctx: RunContext, embedder: Embedder): Promise<void> {
  const rows = await listUnembeddedReferences(ctx.db);
  for (let offset = 0; offset < rows.results.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = rows.results.slice(offset, offset + EMBEDDING_BATCH_SIZE);
    if (!await allowed(ctx, batch.length)) break;
    const result = await embedder.embed(batch);
    await recordUsage(ctx, result);
    if (result.embeddings.length) await persistReferenceEmbeddings(ctx.db, result.embeddings, ctx.now);
  }
}

export async function embedStage(ctx: RunContext, options: EmbedOptions = {}): Promise<void> {
  const embedder = options.embedder ?? new BgeM3Embedder(ctx.env.AI);
  if (embedder.version !== MODEL_VERSION || embedder.recipe !== RECIPE_VERSION) throw new Error('Unsupported embedding model or recipe');
  await embedReferences(ctx, embedder);
  const refs = await loadReferences(ctx.db);
  const rows = await listItemsNeedingEmbeddings(ctx.db, ctx.now);
  let embedded = 0;
  for (let offset = 0; offset < rows.results.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = rows.results.slice(offset, offset + EMBEDDING_BATCH_SIZE).map(row => ({ ...row, excerpt: row.excerpt ?? undefined }));
    if (!await allowed(ctx, batch.length)) {
      // A refused guard is a run without an embedding too (FR-011a), so the attempts still count.
      await countMissedAttempts(ctx.db, rows.results.slice(offset).map(row => row.id));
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
