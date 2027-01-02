import { estimateRelevanceCost, relevanceRequest } from '../../../apps/pipeline/src/ports/relevanceJudge.js';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRelevancePrompt, RELEVANCE_ANSWER_SCHEMA, RELEVANCE_REQUEST_OPTIONS } from '../../../apps/pipeline/src/domain/relevancePrompt.js';
import type { HaikuRequest } from '../../../apps/pipeline/src/ports/haiku.js';
import { parseLabels } from '../src/calibrate.js';
import { haikuCall, readItem } from '../src/judge.js';
import { judgeMetrics, judgeReport, judgeRows, MAX_RETRIES, PASS_MARKS, scoreAnswer, splitHalf, toJudgeRow, usageTokens, wrongAnswers, type Half, type JudgeAnswer, type JudgeItemRow, type JudgeRow } from '../src/judgeMetrics.js';
import type { Label } from '../src/metrics.js';
import { DumpFixture, START } from './fixture.js';

const label = (itemId: string, onTopic = true): Label => ({ itemId, storyLabel: itemId, onTopic });
const item = (id: string, overrides: Partial<JudgeItemRow> = {}): JudgeItemRow => ({ id, title: `Title of ${id}`, excerpt: 'An excerpt about a release', canonicalUrl: `https://${id}.test/post`,
  firstSeenAt: START, sourceName: 'Hacker News', removedAt: null, ...overrides });
const scored = (score: number, costUsd = 0.0001): JudgeAnswer => ({ kind: 'score', score, costUsd, inputTokens: 700, outputTokens: 8 });
const row = (id: string, onTopic = true, answer?: JudgeAnswer): JudgeRow => {
  const base = toJudgeRow(item(id), label(id, onTopic), {});
  return answer === undefined ? base : { ...base, answer };
};

/** A judge that answers at once and records how many calls were in flight at once. */
function fakeCall(answer: () => JudgeAnswer) {
  const seen: HaikuRequest[] = [];
  let inFlight = 0;
  let peak = 0;
  const call = async (request: HaikuRequest): Promise<JudgeAnswer> => {
    seen.push(request);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await Promise.resolve();
    inFlight -= 1;
    return answer();
  };
  return { call, seen, peak: () => peak };
}

/** Items with prompts of equal length, so every call has the same estimate. */
const sameLengthRows = (count: number) => Array.from({ length: count }, (_, index) => {
  const id = `i${String(index).padStart(2, '0')}`;
  return toJudgeRow(item(id), label(id), {});
});

describe('split', () => {
  it('splits the labelled set into two halves of similar size, each Story wholly in one', () => {
    const labels = parseLabels(readFileSync(new URL('../labels.jsonl', import.meta.url), 'utf8'));
    const halves = new Map<string, Set<Half>>();
    for (const { storyLabel } of labels) halves.set(storyLabel, new Set([...(halves.get(storyLabel) ?? []), splitHalf(storyLabel)]));
    expect([...halves.values()].every(set => set.size === 1)).toBe(true);
    const tune = labels.filter(({ storyLabel }) => splitHalf(storyLabel) === 'tune').length / labels.length;
    expect(tune).toBeGreaterThan(0.4);
    expect(tune).toBeLessThan(0.6);
  });

  // Halves must stay comparable from one run to the next, so the hash is fixed.
  it('is fixed for a given label', () => {
    expect(splitHalf('release')).toBe('check');
    expect(splitHalf('funding round')).toBe('tune');
  });
});

describe('metrics', () => {
  it('measures pass marks 10 to 90 in steps of 5 and counts a score equal to the pass mark as kept', () => {
    expect(PASS_MARKS).toHaveLength(17);
    expect(PASS_MARKS[0]).toBe(10);
    expect(PASS_MARKS.at(-1)).toBe(90);
    const rows = [row('a', false, scored(39)), row('b', false, scored(40)), row('c', true, scored(40)), row('d', true, scored(41)), row('e', true, scored(55))];
    const { curve } = judgeMetrics(rows);
    expect(curve[6]).toEqual({ passMark: 40, offTopicRejected: 0.5, onTopicLost: 0 });
    expect(curve[7]).toEqual({ passMark: 45, offTopicRejected: 1, onTopicLost: 2 / 3 });
  });

  it('leaves unusable answers out of the shares but counts them, their tokens and their price', () => {
    const unknown = row('e', true, { kind: 'failed', reason: 'Haiku request failed with HTTP 503', inputTokens: 0, outputTokens: 0 });
    const rows = [row('a', true, scored(80)), row('b', true, scored(90)),
      row('c', true, { kind: 'refusal', reason: 'refusal', costUsd: 0.0002, inputTokens: 650, outputTokens: 3 }),
      row('d', true, { kind: 'unusable', reason: 'Haiku answer was invalid JSON', costUsd: 0.0001, inputTokens: 650, outputTokens: 12 }), unknown];
    const metrics = judgeMetrics(rows);
    expect(metrics).toMatchObject({ items: 5, scored: 2, refusals: 1, unusable: 1, failed: 1, skipped: 0, notCalled: 0, inputTokens: 2700, outputTokens: 31, atEstimate: 1 });
    expect(metrics.curve[6]).toEqual({ passMark: 40, offTopicRejected: undefined, onTopicLost: 0 });
    expect(metrics.usd).toBeCloseTo(0.0001 + 0.0001 + 0.0002 + 0.0001 + estimateRelevanceCost(unknown.request!), 15);
  });

  it('counts Items without a prompt and Items the spend stop never called', () => {
    const removed = toJudgeRow(item('a', { removedAt: START }), label('a'), {});
    const blank = toJudgeRow(item('b', { title: ' ', excerpt: null }), label('b'), {});
    const metrics = judgeMetrics([removed, blank, row('c', true, scored(90)), row('d')]);
    expect(metrics).toMatchObject({ items: 4, scored: 1, skipped: 2, notCalled: 1, refusals: 0, unusable: 0, failed: 0, usd: 0.0001 });
  });

  it('lists the wrong answers of one half only', () => {
    const inHalf = (itemId: string, half: Half, onTopic: boolean, answer: JudgeAnswer): JudgeRow =>
      ({ ...toJudgeRow(item(itemId), { itemId, storyLabel: half === 'tune' ? 'funding round' : 'release', onTopic }, {}), answer });
    const rows = [inHalf('a', 'tune', true, scored(20)), inHalf('b', 'tune', false, scored(60)), inHalf('c', 'check', true, scored(10)), inHalf('d', 'tune', true, scored(90))];
    expect(rows.map(entry => entry.half)).toEqual(['tune', 'tune', 'check', 'tune']);
    const wrong = wrongAnswers(rows, 'tune', 40);
    expect(wrong).toHaveLength(2);
    expect(wrong).toEqual(expect.arrayContaining([
      { score: 20, sourceName: 'Hacker News', title: 'Title of a', lost: true },
      { score: 60, sourceName: 'Hacker News', title: 'Title of b', lost: false },
    ]));
    expect(wrongAnswers(rows, 'check', 40)).toEqual([{ score: 10, sourceName: 'Hacker News', title: 'Title of c', lost: true }]);
  });

  it('reports each half, the total and every Item without its prompt', () => {
    const report = judgeReport([row('a', true, scored(90)), row('b', false, scored(10)), row('c')], { experiment: { thinking: 'adaptive' }, passMark: 40, maxUsd: 1 });
    expect(report).toMatchObject({ model: RELEVANCE_REQUEST_OPTIONS.model, experiment: { thinking: 'adaptive', maxTokens: 80 }, passMark: 40, maxUsd: 1 });
    expect(report.total).toMatchObject({ items: 3, scored: 2, notCalled: 1 });
    expect(report.halves.tune.items + report.halves.check.items).toBe(3);
    expect(report.items.map(({ label: { itemId } }) => itemId)).toEqual(['a', 'b', 'c']);
    expect(report.items.every(item => !('request' in item))).toBe(true);
  });
});

describe('answers', () => {
  const usage = { input_tokens: 600, cache_read_input_tokens: 12, cache_creation_input_tokens: null, output_tokens: 8 };

  it('keeps a refusal apart from other unusable answers and takes only end_turn with a valid score', () => {
    expect(scoreAnswer({ text: '{"kind":"find","score":92,"unsafe":false}', stop_reason: 'end_turn', costUsd: 0.0001 }, usage, 1))
      .toEqual({ kind: 'score', score: 92, costUsd: 0.0001, inputTokens: 612, outputTokens: 8, retries: 1 });
    expect(scoreAnswer({ text: '{"kind":"find","score":92,"unsafe":false}', stop_reason: 'refusal', costUsd: 0.0001 }, usage)).toMatchObject({ kind: 'refusal', costUsd: 0.0001 });
    expect(scoreAnswer({ text: '{"kind":"find","score":92,"unsafe":false}', stop_reason: 'max_tokens', costUsd: 0.0001 }, usage)).toMatchObject({ kind: 'unusable', reason: 'max_tokens', costUsd: 0.0001 });
    expect(scoreAnswer({ text: '{"score": 101}', stop_reason: 'end_turn', costUsd: undefined }, usage)).toMatchObject({ kind: 'unusable', reason: 'Haiku answer did not contain a valid verdict', inputTokens: 612 });
    expect(scoreAnswer({ text: '{', stop_reason: 'end_turn', costUsd: undefined }, usage)).toMatchObject({ kind: 'unusable', reason: 'Haiku answer was invalid JSON' });
    expect(scoreAnswer({ text: undefined, stop_reason: 'end_turn', costUsd: undefined }, usage)).toMatchObject({ kind: 'unusable', reason: 'Haiku response did not contain text' });
    expect(scoreAnswer({ text: '{"score": 5}', stop_reason: undefined, costUsd: undefined }, usage)).toMatchObject({ kind: 'unusable', reason: 'Unexpected Haiku stop reason' });
  });

  it('sums billed input tokens and ignores fields that are not numbers', () => {
    expect(usageTokens(usage)).toEqual({ inputTokens: 612, outputTokens: 8 });
    expect(usageTokens(null)).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(usageTokens({ input_tokens: '600', output_tokens: 3 })).toEqual({ inputTokens: 0, outputTokens: 3 });
  });
});

describe('request', () => {
  const prompt = { system: 'Score the Story.', user: 'Item about a release' };

  it('sends the production options, and only the two experiment options change them', () => {
    expect(relevanceRequest(prompt, {})).toEqual({ ...prompt, model: RELEVANCE_REQUEST_OPTIONS.model, schema: RELEVANCE_ANSWER_SCHEMA, maxTokens: 80,
      thinking: { type: 'disabled' }, effort: 'low', cacheSystemPrompt: false });
    expect(relevanceRequest(prompt, { thinking: 'adaptive', maxTokens: 1024 })).toEqual({ ...prompt, model: RELEVANCE_REQUEST_OPTIONS.model, schema: RELEVANCE_ANSWER_SCHEMA,
      maxTokens: 1024, thinking: { type: 'adaptive' }, effort: 'low', cacheSystemPrompt: false });
  });

  it('builds one prompt per Item as a founding Item, and skips an Item that gives none', () => {
    const live = item('a');
    expect(toJudgeRow(live, label('a'), {})).toMatchObject({ half: splitHalf('a'), sourceName: 'Hacker News', title: 'Title of a',
      request: { user: buildRelevancePrompt([{ ...live, isFounding: true }])!.user } });
    // Removed at its Source, blank, or missing from the database.
    expect(toJudgeRow({ ...live, removedAt: START }, label('a'), {}).request).toBeUndefined();
    expect(toJudgeRow(item('b', { title: ' ', excerpt: null }), label('b'), {}).request).toBeUndefined();
    expect(toJudgeRow(undefined, label('c'), {})).toMatchObject({ half: splitHalf('c'), title: '' });
    expect('request' in toJudgeRow(undefined, label('c'), {})).toBe(false);
  });

  it('reads an Item with its Source name, falling back to the url for the link', () => {
    const { db } = new DumpFixture().item({ id: 'a', at: START, url: 'https://x.test/1' }).item({ id: 'b', at: START, url: 'https://x.test/2', removedAt: START + 1 });
    db.exec("UPDATE items SET canonical_url = NULL, url = 'https://x.test/raw' WHERE id = 'a'");
    expect({ ...readItem(db, 'a')! }).toEqual({ id: 'a', title: 'title', excerpt: null, canonicalUrl: 'https://x.test/raw', firstSeenAt: START, sourceName: 'hn', removedAt: null });
    expect(readItem(db, 'b')?.removedAt).toBe(START + 1);
    expect(readItem(db, 'missing')).toBeUndefined();
  });
});

describe('spend stop', () => {
  const estimate = estimateRelevanceCost(sameLengthRows(1)[0]!.request!);
  /** What one call holds back until it finishes: its first attempt and every retry. */
  const reserved = (1 + MAX_RETRIES) * estimate;

  it('counts a call with an unknown price at its estimate, and stops once confirmed spend would pass the budget', async () => {
    const fake = fakeCall(() => ({ kind: 'score', score: 80, inputTokens: 700, outputTokens: 8 }));
    const judged = await judgeRows(sameLengthRows(12), fake.call, { maxUsd: 2.5 * reserved, concurrency: 8 });
    expect(fake.seen).toHaveLength(5);
    expect(fake.peak()).toBe(2);
    expect(judgeMetrics(judged)).toMatchObject({ scored: 5, notCalled: 7, atEstimate: 5 });
    expect(judgeMetrics(judged).usd).toBeCloseTo(5 * estimate, 15);
  });

  it('lets a call start exactly at the budget, with every call in flight at its estimate', async () => {
    const fake = fakeCall(() => ({ kind: 'score', score: 80, inputTokens: 700, outputTokens: 8 }));
    const judged = await judgeRows(sameLengthRows(12), fake.call, { maxUsd: 3 * reserved, concurrency: 8 });
    expect(fake.peak()).toBe(3);
    expect(judgeMetrics(judged).notCalled).toBe(5);
  });

  it('keeps calling under the budget while confirmed prices stay below the estimates', async () => {
    const fake = fakeCall(() => scored(80, 0));
    const judged = await judgeRows(sameLengthRows(12), fake.call, { maxUsd: 2.5 * reserved, concurrency: 8 });
    expect(fake.seen).toHaveLength(12);
    expect(fake.peak()).toBe(2);
    expect(judgeMetrics(judged)).toMatchObject({ scored: 12, notCalled: 0, usd: 0, atEstimate: 0 });
  });

  it.each([['with a free last attempt', 0], ['with unknown billing', undefined]])('never passes the budget when every call retries twice, %s', async (_name, costUsd) => {
    const fake = fakeCall(() => ({ kind: 'failed', reason: 'Haiku request failed with HTTP 503', ...(costUsd === undefined ? {} : { costUsd }), inputTokens: 0, outputTokens: 0, retries: 2 }));
    const judged = await judgeRows(sameLengthRows(12), fake.call, { maxUsd: 3 * reserved, concurrency: 8 });
    const { usd } = judgeMetrics(judged);
    expect(usd).toBeCloseTo(fake.seen.length * (costUsd === undefined ? 3 : 2) * estimate, 15);
    expect(usd).toBeLessThanOrEqual(3 * reserved + 1e-15);
    expect(fake.seen.length).toBeGreaterThanOrEqual(3);
  });
});

describe('call', () => {
  const credentials = { account: 'account', gatewayId: 'gateway', apiKey: 'test-anthropic-key', gatewayToken: 'test-gateway-token' };
  const request = relevanceRequest({ system: 'Score the Story.', user: 'Item about a release' }, {});
  const reply = { content: [{ type: 'text', text: '{"kind":"find","score":92,"unsafe":false}' }], stop_reason: 'end_turn',
    usage: { input_tokens: 619, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 8 } };

  /** A gateway that answers with these statuses in turn; the last one stands. */
  function gateway(statuses: number[]) {
    const bodies: { url: string; body: Record<string, unknown> }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      bodies.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
      return status === 200 ? Response.json(reply) : new Response(null, { status });
    };
    return { fetch, bodies };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Runs one call to the end, through every pause between retries. */
  async function settle(call: ReturnType<typeof haikuCall>) {
    const pending = call(request);
    await vi.runAllTimersAsync();
    return pending;
  }

  it('sends the request through the gateway and retries a 429 or 5xx at most twice', async () => {
    const { fetch, bodies } = gateway([503, 429, 200]);
    expect(await settle(haikuCall({ ...credentials, fetch }))).toMatchObject({ kind: 'score', score: 92, retries: 2, inputTokens: 619, outputTokens: 8 });
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({ url: 'https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic/v1/messages', body: { model: RELEVANCE_REQUEST_OPTIONS.model, max_tokens: 80 } });
  });

  it('prices a score from the usage of the final response', async () => {
    const { fetch } = gateway([200]);
    expect((await settle(haikuCall({ ...credentials, fetch }))).costUsd).toBeCloseTo(0.0000659, 12);
  });

  it('gives up after two retries and reports the failure with its billing unknown', async () => {
    const { fetch, bodies } = gateway([500, 500, 500]);
    const answer = await settle(haikuCall({ ...credentials, fetch }));
    expect(answer).toMatchObject({ kind: 'failed', reason: 'Haiku request failed with HTTP 500', retries: 2 });
    expect('costUsd' in answer).toBe(false);
    expect(bodies).toHaveLength(3);
  });

  it('does not retry a rejection that is free', async () => {
    const { fetch, bodies } = gateway([401]);
    expect(await settle(haikuCall({ ...credentials, fetch }))).toMatchObject({ kind: 'failed', reason: 'Haiku request failed with HTTP 401', retries: 0, costUsd: 0 });
    expect(bodies).toHaveLength(1);
  });
});
