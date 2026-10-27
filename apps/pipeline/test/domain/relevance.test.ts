import { expect, it } from 'vitest';
import { checkRelevance, referenceSimilarity } from '../../src/domain/relevance.js';
import { seededConfig } from './helpers/config.js';

const cfg = seededConfig;
const vector = (...values: number[]) => new Float32Array(values);

it('uses the maximum cosine in each reference set, including negative similarities', () => {
  expect(referenceSimilarity(vector(3, 0), {
    positives: [vector(0, 2), vector(2, 0)], negatives: [vector(-2, 0), vector(-1, 1)],
  })).toEqual({ relPos: 1, relNeg: -Math.SQRT1_2 });
});

it.each([
  ['AI regulation', vector(4, 1), true],
  ['unrelated politics naming an AI company', vector(1, 4), false],
])('%s passes the appropriate Relevance check', (_name, item, relevant) => {
  const similarity = referenceSimilarity(item, { positives: [vector(1, 0)], negatives: [vector(0, 1)] });
  expect(checkRelevance([similarity], cfg).relevant).toBe(relevant);
});

it('takes the mean so one tangential Item cannot carry an off-topic Story', () => {
  expect(checkRelevance([{ relPos: 1, relNeg: 0 }, { relPos: 0, relNeg: 1 }, { relPos: 0, relNeg: 1 }], cfg))
    .toEqual({ score: -1 / 3, relevant: false });
  expect(checkRelevance([{ relPos: 0.5, relNeg: 0.5 }], cfg)).toEqual({ score: 0, relevant: true });
});

it('does not mark a Story without Items relevant and handles absent or zero references', () => {
  expect(checkRelevance([], cfg)).toEqual({ score: 0, relevant: false });
  expect(referenceSimilarity(vector(0, 0), { positives: [vector(1, 0)], negatives: [] }))
    .toEqual({ relPos: 0, relNeg: 0 });
});
