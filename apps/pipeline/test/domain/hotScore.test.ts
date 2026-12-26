import { describe, expect, it } from 'vitest';
import { BASELINE_PRIOR_COUNT, MAD_FLOOR, FIRST_SIGHT_MIN_AGE_HOURS, fitBaselines, hotScore } from '../../src/domain/hotScore.js';
import type { Baseline, ItemFacts, VelocitySample } from '../../src/domain/types.js';
import { seededConfig } from './helpers/config.js';

const cfg = seededConfig;
const hour = 3_600_000;
const day = 24 * hour;
const now = 20 * day;
const baseline: Baseline = { normKey: 'hn', median: 0, mad: 1 / 1.4826, n: 100, fittedAt: now };
const baselines = new Map([['hn', baseline]]);
function item(overrides: Partial<ItemFacts> = {}): ItemFacts {
  return { id: 'item', sourceId: 'hn', sourceKind: 'hn', normKey: 'hn', firstSeenAt: now - hour, backfill: false,
    vector: new Float32Array(), removed: false,
    observations: [{ at: now - hour, activity: 0 }, { at: now, activity: Math.expm1(2) }], ...overrides };
}
const score = (items: readonly ItemFacts[], at = now) => hotScore(items, baselines, at, cfg);

it('scores RSS by kind when its row id and normalization key do not use an RSS prefix', () => {
  expect(score([item({ sourceId: 'lab-news', sourceKind: 'rss', normKey: 'lab-news', firstSeenAt: now, observations: [] })]).hot)
    .toBe(0.9);
});

it('seeded defaults satisfy publication inequalities with ordinary z=2 and exceptional z=5', () => {
  const ordinary = score([item()]).hot;
  const exceptional = score([item({ observations: [{ at: now - hour, activity: 0 }, { at: now, activity: Math.expm1(5) }] })]).hot;
  const rss = score([item({ sourceId: 'rss:lab', sourceKind: 'rss', normKey: 'rss', publisher: 'Lab', firstSeenAt: now })]).hot;
  expect(ordinary).toBeCloseTo(0.35);
  expect(exceptional).toBeCloseTo(1.4);
  expect(rss).toBe(cfg.hot.rssContribution);
  expect(rss).toBeLessThan(cfg.publish.bar);
  expect(rss * Math.exp(-6 / cfg.hot.tauHours) + ordinary).toBeGreaterThanOrEqual(cfg.publish.bar);
  expect(ordinary).toBeLessThan(cfg.publish.bar);
  expect(exceptional).toBeGreaterThanOrEqual(cfg.publish.bar);
  expect(exceptional).toBeLessThanOrEqual(cfg.hot.cap);
});

it('low-baseline Sources beat high-baseline Sources and independent Sources add', () => {
  const high = new Map([['hn', { ...baseline, median: 1 }]]);
  expect(score([item()]).hot).toBeGreaterThan(hotScore([item()], high, now, cfg).hot);
  expect(score([item(), item({ sourceId: 'hf-models', sourceKind: 'hf_models' }), item({ sourceId: 'github', sourceKind: 'github' })]).hot).toBeCloseTo(1.05);
  expect(score([item(), item({ id: 'duplicate' })]).hot).toBeCloseTo(0.35);
});

it('tracked-only repo activity can strengthen existing evidence without adding a corroborating Source', () => {
  const hn = item({ repo: 'o/r' });
  const tracked = item({ id: 'tracked', sourceId: 'github', sourceKind: 'github', repo: 'o/r', trackedOnly: true,
    observations: [{ at: now - hour, activity: 0 }, { at: now, activity: Math.expm1(5) }] });
  const result = score([hn, tracked]);
  expect(result.hot).toBeCloseTo(1.4);
  expect(result.breakdown).toEqual({ hn: expect.closeTo(1.4) });
  expect(score([{ ...tracked, observations: [] }, hn]).hot).toBeCloseTo(0.35);
  expect(score([hn, { ...tracked, trackedOnly: false }]).hot).toBeCloseTo(1.75);
});

it('decays the strongest evidence independently without a later tiny delta refreshing it', () => {
  const original = item();
  const bumped = item({ observations: [...original.observations, { at: now + 6 * hour, activity: Math.expm1(2) + 0.01 }] });
  expect(score([original], now + 6 * hour).hot).toBeCloseTo(0.2725802741);
  expect(score([bumped], now + 6 * hour).hot).toBeCloseTo(0.2725802741);
  expect(score([original], now + 12 * hour).hot).toBeLessThan(score([original], now + 6 * hour).hot);
});

it('equal, decreasing, zero-time, and future observations create no new evidence', () => {
  const original = item();
  const replay = item({ observations: [...original.observations,
    { at: now, activity: 1000 }, { at: now + hour, activity: 6 },
    { at: now + 2 * hour, activity: 6 }, { at: now + 4 * hour, activity: 10000 }] });
  expect(score([replay], now + 3 * hour).hot).toBe(score([original], now + 3 * hour).hot);
  const firstSightOnly = item({ observations: [{ at: now - hour, activity: 5 }] });
  expect(score([item({ observations: [{ at: now - hour, activity: 5 }, { at: now, activity: 4 }] })]).hot)
    .toBe(score([firstSightOnly]).hot);
});

it('uses actual elapsed hours and clamps mapped evidence to the configured cap', () => {
  const twice = item({ observations: [{ at: now - 2 * hour, activity: 0 }, { at: now, activity: 2 * Math.expm1(2) }] });
  expect(score([twice]).hot).toBeCloseTo(0.35);
  expect(score([item({ observations: [{ at: now - hour, activity: 0 }, { at: now, activity: 1e30 }] })]).hot).toBe(cfg.hot.cap);
  expect(score([item({ observations: [] })]).hot).toBe(0);
});

it('RSS is once per publisher, replay does not refresh it, and breakdown sums exactly', () => {
  const rss = item({ sourceId: 'rss:a', sourceKind: 'rss', normKey: 'rss', publisher: 'Lab', firstSeenAt: now - 6 * hour });
  const result = score([rss, { ...rss, sourceId: 'rss:b' }, item(),
    item({ sourceId: 'rss:other', sourceKind: 'rss', normKey: 'rss', publisher: 'Other', firstSeenAt: now })]);
  expect(result.hot).toBeCloseTo(1.9509207048);
  expect(Object.values(result.breakdown).reduce((sum, value) => sum + value, 0)).toBe(result.hot);
  expect(result.breakdown['rss:a']).toBeCloseTo(0.7009207048);
  expect(result.breakdown['rss:b']).toBeUndefined();
  expect(score([rss], now + hour).hot).toBeLessThan(score([rss]).hot);
});

it('a fresh non-backfill Item scores at first sight from activity per hour since publication', () => {
  const fresh = item({ publishedAt: now - 2 * hour, firstSeenAt: now, observations: [{ at: now, activity: 2 * Math.expm1(2) }] });
  expect(score([fresh]).hot).toBeCloseTo(0.35);
  const justPosted = item({ publishedAt: now, firstSeenAt: now, observations: [{ at: now, activity: Math.expm1(2) * FIRST_SIGHT_MIN_AGE_HOURS }] });
  expect(score([justPosted]).hot).toBeCloseTo(0.35);
});

it('backfill ignores first-sight levels and RSS, while later positive deltas count; removed Items give zero', () => {
  expect(score([item({ backfill: true, observations: [{ at: now, activity: 1e9 }] })]).hot).toBe(0);
  expect(score([item({ backfill: true })]).hot).toBeCloseTo(0.35);
  expect(score([item({ sourceId: 'rss:a', sourceKind: 'rss', normKey: 'rss', backfill: true })]).hot).toBe(0);
  expect(score([item({ removed: true })]).hot).toBe(0);
  expect(score([item({ normKey: 'github', backfill: true, observations: [{ at: now, activity: 1e9 }] })]).hot).toBe(0);
});

it('X uses engagement per hour since publication with a 30 minute minimum and account baselines', () => {
  const xBaselines = new Map([['x:lab', { ...baseline, normKey: 'x:lab' }], ['x:busy', { ...baseline, normKey: 'x:busy', median: 2 }]]);
  const x = item({ sourceId: 'x', sourceKind: 'x', normKey: 'x:lab', publishedAt: now - 60_000,
    observations: [{ at: now, activity: Math.expm1(2) * FIRST_SIGHT_MIN_AGE_HOURS }] });
  expect(hotScore([x], xBaselines, now, cfg).hot).toBeCloseTo(0.35);
  expect(hotScore([{ ...x, publishedAt: now - hour }], xBaselines, now, cfg).hot).toBeLessThan(0.35);
  expect(hotScore([{ ...x, normKey: 'x:busy' }], xBaselines, now, cfg).hot).toBe(0);
  expect(hotScore([{ ...x, observations: [...x.observations, { at: now + hour, activity: Math.expm1(2) * FIRST_SIGHT_MIN_AGE_HOURS }] }], xBaselines, now + hour, cfg).hot)
    .toBe(hotScore([x], xBaselines, now + hour, cfg).hot);
  expect(hotScore([{ ...x, backfill: true }], xBaselines, now, cfg).hot).toBe(0);
  expect(hotScore([{ ...x, backfill: true, observations: [{ at: now - hour, activity: 100 },
    { at: now, activity: 100 + Math.expm1(2) }] }], xBaselines, now, cfg).hot).toBeCloseTo(0.35);
});

describe('baseline fitting', () => {
  it('uses configurable Source defaults for both unseen scoring and sparse baseline fitting, with account overrides for X', () => {
    const configured = { ...cfg, hot: { ...cfg.hot, defaults: {
      hn: { median: 0, mad: 1 / 1.4826 }, github: { median: 2, mad: 0.5 },
      x: { median: 1, mad: 0.5 }, 'x:lab': { median: 3, mad: 0.5 },
    } } };
    expect(hotScore([item()], new Map(), now, configured).hot).toBeCloseTo(0.35);
    expect(hotScore([item({ sourceId: 'github', sourceKind: 'github', normKey: 'github' })], new Map(), now, configured).hot).toBe(0);
    const fitted = fitBaselines([
      { normKey: 'github', at: now - 2 * day, velocity: Math.expm1(4) },
      { normKey: 'x:lab', at: now - 2 * day, velocity: Math.expm1(4) },
      { normKey: 'x:other', at: now - 2 * day, velocity: Math.expm1(4) },
    ], [], now, configured);
    expect(fitted.find(b => b.normKey === 'github')?.median).toBeCloseTo(24 / 11);
    expect(fitted.find(b => b.normKey === 'x:lab')?.median).toBeCloseTo(34 / 11);
    expect(fitted.find(b => b.normKey === 'x:other')?.median).toBeCloseTo(14 / 11);
  });

  const sample = (logVelocity: number, at = now - 2 * day, normKey = 'hn'): VelocitySample => ({ normKey, at, velocity: Math.expm1(logVelocity) });

  it('uses [now-15d, now-24h), per-key log1p median and MAD, shrunk toward the configured default', () => {
    const fitted = fitBaselines([sample(2, now - 15 * day), sample(4), sample(6),
      sample(100, now - day), sample(100, now - 15 * day - 1), sample(8, now - 2 * day, 'x:lab')], ['hn'], now, cfg);
    const hn = fitted.find(value => value.normKey === 'hn')!;
    expect(hn.n).toBe(3);
    expect(hn.median).toBeCloseTo((10 * 1.15 + 12) / 13);
    expect(hn.mad).toBeCloseTo((5 + 6) / 13);
    expect(hn.fittedAt).toBe(now);
    expect(fitted.find(value => value.normKey === 'x:lab')?.n).toBe(1);
  });

  it('uses the midpoint for even medians, floors MAD, and returns defaults for empty windows', () => {
    const flatCfg = { ...cfg, hot: { ...cfg.hot, defaults: { ...cfg.hot.defaults, hn: { median: 3, mad: 0 } } } };
    const [even] = fitBaselines([sample(2), sample(4)], ['hn'], now, flatCfg);
    expect(even?.median).toBeCloseTo(3);
    expect(even?.mad).toBeCloseTo(2 / (BASELINE_PRIOR_COUNT + 2));
    const [flat] = fitBaselines([sample(3)], ['hn'], now, flatCfg);
    expect(flat?.mad).toBe(MAD_FLOOR);
    expect(fitBaselines([], ['hn'], now, cfg)).toEqual([{ normKey: 'hn', median: 1.15, mad: 0.5, n: 0, fittedAt: now }]);
    expect(fitBaselines([], [], now, cfg)).toEqual([]);
  });

  it('reflects changes to hot.defaults for a key with an earlier baseline', () => {
    const samples = [sample(4), sample(6)];
    const lowDefault = { ...cfg, hot: { ...cfg.hot, defaults: { ...cfg.hot.defaults, hn: { median: 1, mad: 0.5 } } } };
    const highDefault = { ...cfg, hot: { ...cfg.hot, defaults: { ...cfg.hot.defaults, hn: { median: 4, mad: 0.5 } } } };
    const [before] = fitBaselines(samples, ['hn'], now, lowDefault);
    const [after] = fitBaselines(samples, [before!.normKey], now, highDefault);
    expect(after!.median).toBeGreaterThan(before!.median);
    expect(after!.median).toBeCloseTo((10 * 4 + 2 * 5) / 12);
    expect(fitBaselines([], [before!.normKey], now, highDefault)).toEqual([{ normKey: 'hn', median: 4, mad: 0.5, n: 0, fittedAt: now }]);
  });

  it('gives the same baseline when fitted repeatedly on the same samples', () => {
    const samples = [sample(2), sample(4), sample(6)];
    const first = fitBaselines(samples, ['hn'], now, cfg);
    const second = fitBaselines(samples, first.map(value => value.normKey), now, cfg);
    expect(second).toEqual(first);
  });
});
