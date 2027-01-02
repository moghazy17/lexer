import type { Config, ItemFacts, Vector } from '../../../src/domain/types.js';
import { seededConfig } from './config.js';

export const now = 100 * 24 * 60 * 60 * 1000;
export const version = 'bge-m3@1:recipe@1';
export const cfg: Config = {
  version: 'test', publish: seededConfig.publish,
  hot: { defaults: {}, tauHours: 24, rssContribution: 0.9, cap: 1.5, mapKnots: [[0, 0], [6, 1.5]] },
  match: { tMatch: 0.8, tAnchor: 0.6 }, relevance: { ...seededConfig.relevance },
  safety: seededConfig.safety,
  hn: { minPoints: 20 }, summary: { maxPerRun: 40 },
  budget: { haikuUsd: 3, xUsd: 5, workersAiNeuronsDay: 10000 },
};
export function vector(x = 1, y = 0): Vector {
  const result = new Float32Array(1024);
  result[0] = x;
  result[1] = y;
  return result;
}
export function item(id: string, overrides: Partial<ItemFacts> = {}) {
  return { id, sourceId: 'hn', sourceKind: 'hn' as const, normKey: 'hn', firstSeenAt: now, backfill: false,
    vector: vector(), vectorVersion: version, observations: [], removed: false, ...overrides };
}
