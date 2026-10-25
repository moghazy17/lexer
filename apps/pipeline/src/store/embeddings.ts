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
    .bind(input.now - 72 * 3600000, input.now, MODEL_VERSION, RECIPE_VERSION, input.version).all<{ item_id: string; vector: VectorBlob }>();
  if (!rows.results.length) return;
  const cache = rows.results.map(row => ({ id: row.item_id, ...referenceSimilarity(decodeVector(row.vector), input.refs) }));
  await db.prepare(`UPDATE item_embeddings SET rel_pos = json_extract(j.value, '$.relPos'),
    rel_neg = json_extract(j.value, '$.relNeg'), rel_version = ? FROM json_each(?) j
    WHERE item_id = json_extract(j.value, '$.id')`).bind(input.version, JSON.stringify(cache)).run();
}
