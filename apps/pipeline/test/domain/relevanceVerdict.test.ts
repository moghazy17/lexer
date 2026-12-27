import { describe, expect, it } from 'vitest';
import {
  decideFromReply, decideFromStored, type RelevanceDecision, type Reply, type StoredVerdict,
} from '../../src/domain/relevanceVerdict.js';
import { seededConfig } from './helpers/config.js';

const current = 'current';
const previous = 'previous';
const cfg = { ...seededConfig, relevance: { ...seededConfig.relevance, passMark: 60 } };
const empty: StoredVerdict = { stale: false, failures: 0 };
const ask = { kind: 'ask' } as const;
const hold = { kind: 'hold' } as const;
const decided = (pass: boolean, by: 'haiku' | 'free' = 'haiku'): RelevanceDecision => ({ kind: 'decided', pass, by });

function scored(score: number, version = current): StoredVerdict {
  return { ...empty, score, scoreVersion: version, version };
}

describe('stored Relevance check', () => {
  it.each<[string, StoredVerdict, boolean, RelevanceDecision]>([
    ['asks with no verdict', empty, true, ask],
    ['asks with an old rejection', scored(59, previous), false, ask],
    ['asks with an old score at the pass mark', scored(60, previous), true, ask],
    ['fails one below the pass mark', scored(59), true, decided(false)],
    ['passes exactly at the pass mark', scored(60), false, decided(true)],
    ['asks when an Item joins after rejection', { ...scored(59), stale: true }, true, ask],
    ['keeps a pass when an Item joins', { ...scored(60), stale: true }, false, decided(true)],
    ['asks after one unusable answer', { ...empty, version: current, failures: 1 }, true, ask],
    ['asks again when a rejected Story got one unusable answer', { ...scored(59), failures: 1 }, true, ask],
    ['uses a free pass after two unusable answers', { ...empty, version: current, failures: 2 }, true, decided(true, 'free')],
    ['uses a free failure after two unusable answers', { ...empty, version: current, failures: 2 }, false, decided(false, 'free')],
    ['holds an old rejection after two current unusable answers', { ...scored(59, previous), version: current, failures: 2 }, true, hold],
    ['uses the free check with an old score at the pass mark', { ...scored(60, previous), version: current, failures: 2 }, false, decided(false, 'free')],
    ['asks when an Item joins after two unusable answers', { version: current, stale: true, failures: 2 }, true, ask],
    ['asks when the version changes after two unusable answers', { version: previous, stale: false, failures: 2 }, true, ask],
  ])('%s', (_name, stored, freeRelevant, decision) => {
    expect(decideFromStored(stored, current, freeRelevant, cfg)).toEqual(decision);
  });

  it.each([
    [59, 59, true],
    [60, 61, false],
  ] as const)('re-judges stored score %i when the pass mark becomes %i', (score, passMark, pass) => {
    const changed = { ...cfg, relevance: { ...cfg.relevance, passMark } };
    expect(decideFromStored(scored(score), current, !pass, changed)).toEqual(decided(pass));
  });
});

describe('Relevance check replies', () => {
  it.each([
    [59, false],
    [60, true],
  ] as const)('stores score %i and clears the stale mark and failures', (score, pass) => {
    const stored = { ...scored(58, previous), stale: true, failures: 2 };
    expect(decideFromReply({ kind: 'score', score }, stored, current, !pass, cfg)).toEqual({
      decision: decided(pass),
      next: scored(score),
    });
  });

  it.each<[string, Extract<Reply, { kind: 'cap' | 'no_answer' }>['kind'], StoredVerdict, boolean, RelevanceDecision]>([
    ['holds when there is no answer', 'no_answer', { ...scored(60, previous), stale: true, failures: 1 }, true, hold],
    ['uses a free pass at the cap', 'cap', empty, true, decided(true, 'free')],
    ['uses a free failure at the cap with an old score at the pass mark', 'cap', scored(60, previous), false, decided(false, 'free')],
    ['holds a stale current rejection at the cap', 'cap', { ...scored(59), stale: true }, true, hold],
    ['holds an old rejection at the cap', 'cap', scored(59, previous), true, hold],
  ])('%s without changing storage', (_name, kind, stored, freeRelevant, decision) => {
    expect(decideFromReply({ kind }, stored, current, freeRelevant, cfg)).toEqual({ decision, next: stored });
  });

  it.each<[string, StoredVerdict, boolean, number, RelevanceDecision]>([
    ['holds after one unusable answer', empty, true, 1, hold],
    ['uses a free pass after the second unusable answer', { ...empty, version: current, failures: 1 }, true, 2, decided(true, 'free')],
    ['uses a free failure after the second unusable answer', { ...empty, version: current, failures: 1 }, false, 2, decided(false, 'free')],
    ['holds a current rejection after the second unusable answer', { ...scored(59), stale: true, failures: 1 }, true, 2, hold],
    ['holds an old rejection after the second unusable answer', { ...scored(59, previous), version: current, failures: 1 }, true, 2, hold],
    ['starts the new version at one failure and keeps the old score', { ...scored(60, previous), stale: true, failures: 2 }, true, 1, hold],
    ['clears the stale mark after asking again for the same version', { version: current, stale: true, failures: 2 }, true, 3, decided(true, 'free')],
  ])('%s', (_name, stored, freeRelevant, failures, decision) => {
    expect(decideFromReply({ kind: 'unusable' }, stored, current, freeRelevant, cfg)).toEqual({
      decision,
      next: { ...stored, version: current, stale: false, failures },
    });
  });
});
