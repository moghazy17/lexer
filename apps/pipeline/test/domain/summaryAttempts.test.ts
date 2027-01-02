import { expect, it } from 'vitest';
import {
  chooseSummaryAttempt, nextSummaryAttemptState, type SummaryAttemptContext, type SummaryAttemptState,
} from '../../src/domain/summaryAttempts.js';

const empty: SummaryAttemptState = {
  haikuFailures: 0, fallbackFailures: 0, failureVersion: null, failureSources: [],
};
const context: SummaryAttemptContext = { sources: ['a', 'b'], version: 'current', need: 'summary' };
const failed: SummaryAttemptState = {
  haikuFailures: 2, fallbackFailures: 2, failureVersion: 'current', failureSources: ['a', 'b'],
};

it('asks each model at most twice for a summary when its answers are unusable', () => {
  expect(chooseSummaryAttempt(empty, context)).toBe('haiku');
  const firstHaiku = nextSummaryAttemptState(empty, context, 'haiku_unusable');
  expect(chooseSummaryAttempt(firstHaiku, context)).toBe('haiku');
  const secondHaiku = nextSummaryAttemptState(firstHaiku, context, 'haiku_unusable');
  expect(chooseSummaryAttempt(secondHaiku, context)).toBe('fallback');
  const firstFallback = nextSummaryAttemptState(secondHaiku, context, 'fallback_unusable');
  expect(chooseSummaryAttempt(firstFallback, context)).toBe('fallback');
  const secondFallback = nextSummaryAttemptState(firstFallback, context, 'fallback_unusable');
  expect(secondFallback).toEqual(failed);
  expect(chooseSummaryAttempt(secondFallback, context)).toBe('stop');
});

it.each(['private', 'upgrade'] as const)('asks only Haiku for %s and stops after two unusable answers', (need) => {
  expect(chooseSummaryAttempt({ ...failed, haikuFailures: 1 }, { ...context, need })).toBe('haiku');
  expect(chooseSummaryAttempt({ ...failed, fallbackFailures: 0 }, { ...context, need })).toBe('stop');
});

it('uses the first counted failure as the Source baseline even if a Source leaves and comes back', () => {
  const first = nextSummaryAttemptState(empty, context, 'haiku_unusable');
  const second = nextSummaryAttemptState(first, { ...context, sources: ['b', 'c'] }, 'haiku_unusable');
  expect(second).toEqual({ ...failed, fallbackFailures: 0 });
  expect(chooseSummaryAttempt(second, { ...context, sources: ['a', 'b', 'c'] })).toBe('fallback');
  expect(chooseSummaryAttempt(second, { ...context, sources: ['c', 'd'] })).toBe('haiku');
  expect(chooseSummaryAttempt(second, { ...context, sources: ['a', 'c', 'c'] })).toBe('fallback');
});

it.each([
  ['extra Sources', failed, { ...context, sources: ['a', 'c', 'd'] }],
  ['a changed request', failed, { ...context, version: 'changed' }],
  ['a legacy row', { ...failed, failureVersion: null }, context],
] as const)('starts again after %s and records a new baseline on the next failure', (_change, stored, current) => {
  expect(chooseSummaryAttempt(stored, current)).toBe('haiku');
  expect(nextSummaryAttemptState(stored, current, 'haiku_unusable')).toEqual({
    haikuFailures: 1, fallbackFailures: 0, failureVersion: current.version, failureSources: current.sources,
  });
});

it('starts the failure baseline with a fallback answer when Haiku had no usable response to count', () => {
  expect(nextSummaryAttemptState(empty, context, 'fallback_unusable')).toEqual({
    haikuFailures: 0, fallbackFailures: 1, failureVersion: context.version, failureSources: context.sources,
  });
});

it('leaves stored counts untouched when a decision is made without a counted outcome', () => {
  const stored = Object.freeze({ ...failed, haikuFailures: 1, failureSources: Object.freeze(['a', 'b']) });
  expect(chooseSummaryAttempt(stored, context)).toBe('haiku');
  expect(chooseSummaryAttempt(stored, { ...context, version: 'changed' })).toBe('haiku');
  expect(stored).toEqual({ ...failed, haikuFailures: 1 });
});

it('clears both counts and their baseline when Haiku writes a summary', () => {
  expect(nextSummaryAttemptState({ ...failed, haikuFailures: 1 }, context, 'haiku_written')).toEqual(empty);
});

it.each([1, 2])('keeps %i Haiku failures when the fallback writes a summary', (haikuFailures) => {
  const saved = nextSummaryAttemptState({ ...failed, haikuFailures, fallbackFailures: 1 }, context, 'fallback_written');
  expect(saved).toEqual({ ...failed, haikuFailures, fallbackFailures: 0 });
  expect(chooseSummaryAttempt(saved, { ...context, need: 'upgrade' })).toBe(haikuFailures === 1 ? 'haiku' : 'stop');
});
