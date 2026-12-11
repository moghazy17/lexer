import { CLOSED_RETENTION_MS } from './stories.js';
import { MATCH_WINDOW_MS } from '../domain/matching.js';
import type { ReferenceSet, Vector } from '../domain/types.js';
import { referenceSimilarity } from '../domain/relevance.js';
import type { EmbedResult } from '../ports/embedder.js';

export const MODEL_VERSION = 'bge-m3@1';
export const RECIPE_VERSION = 't+e500@1';
export const VECTOR_VERSION = `${MODEL_VERSION}/${RECIPE_VERSION}`;
export type VectorBlob = ArrayBuffer | number[];

export function encodeVector(vector: Vector): ArrayBufferLike {
  return vector.byteOffset === 0 && vector.byteLength === vector.buffer.byteLength
    ? vector.buffer : vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength);
}

export function decodeVector(blob: VectorBlob): Vector {
  const buffer = blob instanceof ArrayBuffer ? blob : Uint8Array.from(blob).buffer;
  return new Float32Array(buffer);
}

export async function loadReferences(db: D1Database): Promise<ReferenceSet> {
  const rows = await db.prepare('SELECT polarity, vector FROM relevance_references WHERE vector IS NOT NULL AND model_version = ?')
    .bind(MODEL_VERSION).all<{ polarity: string; vector: VectorBlob }>();
  return { positives: rows.results.filter(row => row.polarity === 'positive').map(row => decodeVector(row.vector)),
    negatives: rows.results.filter(row => row.polarity === 'negative').map(row => decodeVector(row.vector)) };
}

export async function persistEmbeddings(db: D1Database, result: EmbedResult, refs: ReferenceSet, relVersion: string): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < result.embeddings.length; offset += 14) {
    const rows = result.embeddings.slice(offset, offset + 14);
    statements.push(db.prepare(`INSERT INTO item_embeddings (item_id, model_version, recipe_version, vector, rel_pos, rel_neg, rel_version)
      VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')} ON CONFLICT (item_id) DO UPDATE SET
      model_version = excluded.model_version, recipe_version = excluded.recipe_version, vector = excluded.vector,
      rel_pos = excluded.rel_pos, rel_neg = excluded.rel_neg, rel_version = excluded.rel_version`)
      .bind(...rows.flatMap(row => {
        const rel = referenceSimilarity(row.vector, refs);
        return [row.itemId, MODEL_VERSION, RECIPE_VERSION, encodeVector(row.vector), rel.relPos, rel.relNeg, relVersion];
      })));
  }
  if (result.failures.length) statements.push(db.prepare(`UPDATE items SET embed_attempts = embed_attempts + 1
    WHERE id IN (SELECT json_extract(value, '$.itemId') FROM json_each(?))`).bind(JSON.stringify(result.failures.map(({ itemId }) => ({ itemId })))));
  if (statements.length) await db.batch(statements);
}

export async function refreshRelevance(db: D1Database, input: { now: number; version: string; refs: ReferenceSet }): Promise<void> {
  const rows = await db.prepare(`SELECT e.item_id, e.vector FROM item_embeddings e JOIN items i ON i.id = e.item_id
    WHERE i.first_seen_at >= ? AND i.first_seen_at <= ? AND e.model_version = ? AND e.recipe_version = ?
    AND (e.rel_version IS NULL OR e.rel_version != ? OR e.rel_pos IS NULL OR e.rel_neg IS NULL)`)
    .bind(input.now - MATCH_WINDOW_MS, input.now, MODEL_VERSION, RECIPE_VERSION, input.version).all<{ item_id: string; vector: VectorBlob }>();
  if (!rows.results.length) return;
  const cache = rows.results.map(row => ({ id: row.item_id, ...referenceSimilarity(decodeVector(row.vector), input.refs) }));
  await db.prepare(`UPDATE item_embeddings SET rel_pos = json_extract(j.value, '$.relPos'),
    rel_neg = json_extract(j.value, '$.relNeg'), rel_version = ? FROM json_each(?) j
    WHERE item_id = json_extract(j.value, '$.id')`).bind(input.version, JSON.stringify(cache)).run();
}

export async function listUnembeddedReferences(db: D1Database) {
  return db.prepare(`SELECT id, text AS title FROM relevance_references
    WHERE vector IS NULL OR model_version IS NULL OR model_version != ? ORDER BY id`).bind(MODEL_VERSION).all<import('../ports/embedder.js').EmbedItem>();
}

export async function persistReferenceEmbeddings(db: D1Database, embeddings: EmbedResult['embeddings'], now: number): Promise<void> {
  await db.batch([...embeddings.map(row => db.prepare(
    'UPDATE relevance_references SET vector = ?, model_version = ? WHERE id = ?').bind(encodeVector(row.vector), MODEL_VERSION, row.itemId)),
  db.prepare(`UPDATE item_embeddings SET rel_version = NULL WHERE item_id IN (
    SELECT id FROM items WHERE first_seen_at >= ? AND first_seen_at <= ?)`)
    .bind(now - MATCH_WINDOW_MS, now)]);
}

export async function countMissedAttempts(db: D1Database, itemIds: readonly string[]): Promise<void> {
  await db.prepare('UPDATE items SET embed_attempts = embed_attempts + 1 WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(itemIds)).run();
}

export async function listItemsNeedingEmbeddings(db: D1Database, now: number) {
  return db.prepare(`SELECT i.id, i.title, i.excerpt FROM items i
    LEFT JOIN item_embeddings e ON e.item_id = i.id AND e.model_version = ? AND e.recipe_version = ?
    LEFT JOIN stories s ON s.id = i.story_id
    WHERE e.item_id IS NULL AND i.removed_at IS NULL AND i.skipped_at IS NULL AND i.text_cleared_at IS NULL AND i.first_seen_at <= ?
    AND (s.id IS NULL OR s.state = 'active' OR s.closed_at >= ?) ORDER BY i.first_seen_at, i.id`)
    .bind(MODEL_VERSION, RECIPE_VERSION, now, now - CLOSED_RETENTION_MS).all<{ id: string; title: string; excerpt: string | null }>();
}
