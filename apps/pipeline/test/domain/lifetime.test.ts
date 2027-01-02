import { describe, expect, it } from 'vitest';
import { advanceLifetime, STORY_INACTIVITY_MS, type ActivityEvent, type LifetimeState } from '../../src/domain/lifetime.js';
import type { Config } from '../../src/domain/types.js';
import { seededConfig } from './helpers/config.js';

const cfg: Config = {
  version: 'test', publish: seededConfig.publish,
  hot: { defaults: {}, tauHours: 24, rssContribution: 0.9, cap: 1.5, mapKnots: [] },
  match: { tMatch: 0.8, tAnchor: 0.7 }, relevance: { ...seededConfig.relevance, version: 'test' },
  safety: seededConfig.safety,
  hn: { minPoints: 20 }, summary: { maxPerRun: 40 },
  budget: { haikuUsd: 3, xUsd: 5, workersAiNeuronsDay: 10_000 },
};
const day = 86_400_000;
const story: LifetimeState = Object.freeze({ state: 'active', lastActivityAt: day, pinned: false, contributingSourceFailed: false });

describe('advanceLifetime', () => {
  it.each([
    [[], undefined, day],
    [[{ kind: 'activity', at: 2 * day, previous: 10, current: 10 }], undefined, day],
    [[{ kind: 'activity', at: 2 * day, previous: 10, current: 9 }], undefined, day],
    [[{ kind: 'activity', at: 2 * day, previous: 10, current: 11 }], 'activity', 2 * day],
    [[{ kind: 'new_item', at: day }], undefined, day],
  ] satisfies [ActivityEvent[], 'activity' | undefined, number][])
  ('only new activity moves the lifetime forward: %j', (activity, bump, lastActivityAt) => {
    const decision = advanceLifetime(story, activity, 2 * day, cfg);
    expect(decision.lastActivityAt).toBe(lastActivityAt);
    expect(decision.bump).toBe(bump);
    expect(decision.closed).toBe(false);
  });

  it('combines multiple events into one Bump, preferring a new Item regardless of order', () => {
    const activity: ActivityEvent[] = [
      { kind: 'activity', at: 3 * day, previous: 10, current: 12 },
      { kind: 'new_item', at: 2 * day },
      { kind: 'activity', at: 4 * day, previous: 12, current: 13 },
    ];
    const expected = { lastActivityAt: 4 * day, bump: 'new_item', closed: false };
    expect(advanceLifetime(story, activity, 4 * day, cfg)).toEqual(expected);
    expect(advanceLifetime(story, [...activity].reverse(), 4 * day, cfg)).toEqual(expected);
  });

  it.each([
    [STORY_INACTIVITY_MS - 1, false, false, false],
    [STORY_INACTIVITY_MS, false, false, true],
    [STORY_INACTIVITY_MS + day, false, false, true],
    [STORY_INACTIVITY_MS, true, false, true],
    [STORY_INACTIVITY_MS + day, true, true, false],
  ])('closes after %i ms, pinned=%s, failed Source=%s: %s', (elapsed, pinned, contributingSourceFailed, closed) => {
    expect(advanceLifetime({ ...story, pinned, contributingSourceFailed }, [], day + elapsed, cfg))
      .toEqual({ lastActivityAt: day, closed });
  });

  it('closes after an outage ends without inventing activity during the outage', () => {
    const now = 10 * day;
    const held = advanceLifetime({ ...story, contributingSourceFailed: true }, [], now, cfg);
    expect(held).toEqual({ lastActivityAt: day, closed: false });
    expect(advanceLifetime({ ...story, lastActivityAt: held.lastActivityAt }, [], now, cfg).closed).toBe(true);
  });

  it('never Bumps or reopens a closed Story even when a Source failed', () => {
    expect(advanceLifetime({ ...story, state: 'closed', contributingSourceFailed: true }, [
      { kind: 'new_item', at: 10 * day },
      { kind: 'activity', at: 10 * day, previous: 10, current: 20 },
    ], 10 * day, cfg)).toEqual({ lastActivityAt: day, closed: true });
  });

  it('records a new Item without returning or changing old Hot score evidence', () => {
    const evidence = Object.freeze({ ...story, observations: Object.freeze([{ at: day, activity: 10 }]), firstSeenAt: day });
    expect(advanceLifetime(evidence, [{ kind: 'new_item', at: 2 * day }], 2 * day, cfg))
      .toEqual({ lastActivityAt: 2 * day, bump: 'new_item', closed: false });
    expect(evidence.observations).toEqual([{ at: day, activity: 10 }]);
    expect(evidence.firstSeenAt).toBe(day);
  });
});
