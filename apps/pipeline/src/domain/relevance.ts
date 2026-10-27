import type { Config, ReferenceSet, Vector } from './types.js';

function cosine(left: Vector, right: Vector): number {
  let dot = 0;
  let leftSquared = 0;
  let rightSquared = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    dot += a * b;
    leftSquared += a * a;
    rightSquared += b * b;
  }
  return leftSquared && rightSquared ? dot / Math.sqrt(leftSquared * rightSquared) : 0;
}

function maxSimilarity(vector: Vector, references: readonly Vector[]): number {
  return references.length ? Math.max(...references.map(reference => cosine(vector, reference))) : 0;
}

export function referenceSimilarity(vector: Vector, refs: ReferenceSet): { relPos: number; relNeg: number } {
  return { relPos: maxSimilarity(vector, refs.positives), relNeg: maxSimilarity(vector, refs.negatives) };
}

export function checkRelevance(items: readonly { relPos: number; relNeg: number }[], cfg: Config): { relevant: boolean; score: number } {
  const score = items.length ? items.reduce((sum, item) => sum + item.relPos - item.relNeg, 0) / items.length : 0;
  return { relevant: items.length > 0 && score >= cfg.relevance.threshold, score };
}
