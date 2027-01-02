import type { Arrival, EngineInput, EngineStory } from '../../../src/domain/storyEngine.js';
import { item, now, vector, version } from './grouping.js';
export { now, vector, version } from './grouping.js';
export { seededConfig as cfg } from './config.js';

export function arrival(id: string, overrides: Partial<Arrival> = {}): Arrival {
  return { ...item(id), relPos: 0.8, relNeg: 0.1, embedAttempts: 0,
    observations: [{ at: now, activity: 10000 }], ...overrides };
}
export function story(id: string, overrides: Partial<EngineStory> = {}): EngineStory {
  return { id, state: 'active', anchorItemId: `${id}_anchor`, createdAt: now, lastActivityAt: now,
    hotScore: 0, relevant: false, relevanceScore: 0, pinned: false, hidden: false, published: false,
    summaryMode: 'none', summarySources: [], keys: [], itemFacts: [],
    anchor: { vector: vector(), vectorVersion: version }, items: [], ...overrides };
}
export function input(overrides: Partial<EngineInput> = {}): EngineInput {
  return { arrivals: [], stories: [], baselineSamples: [], baselineKeys: [], failedSourceIds: new Set(),
    references: { positives: [], negatives: [] }, vectorVersion: version, ...overrides };
}
