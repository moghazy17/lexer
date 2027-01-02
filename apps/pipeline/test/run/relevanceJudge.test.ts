import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import haikuResponse from '../fixtures/haiku/relevance-response.json';
import { RELEVANCE_ANSWER_SCHEMA, RELEVANCE_REQUEST_OPTIONS } from '../../src/domain/relevancePrompt.js';
import { ModelError, type HaikuOptions } from '../../src/ports/haiku.js';
import { estimateRelevanceCost, HaikuRelevanceJudge } from '../../src/ports/relevanceJudge.js';
import { Http, HttpTimeoutError } from '../../src/sources/http.js';

const credentials = { account: 'account', gatewayId: 'gateway', apiKey: 'test-anthropic-key', gatewayToken: 'test-gateway-token' };
const prompt = { system: 'Score the Story.', user: 'Item about a new code review tool' };
const recordedCost = 0.0001668;

function judgeWith(fetch: HaikuOptions['fetch']): HaikuRelevanceJudge {
  return new HaikuRelevanceJudge({ ...credentials, fetch });
}

describe('Haiku Relevance check', () => {
  const logged = vi.fn();
  beforeEach(() => { logged.mockClear(); vi.spyOn(console, 'error').mockImplementation(logged); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('sends an uncached structured request through Http and reads a recorded answer with its charge', async () => {
    let request: Request | undefined;
    const http = new Http(async (url, init) => {
      request = new Request(url, init);
      return Response.json(haikuResponse);
    });
    const judge = judgeWith((url, init) => http.fetchOnce(String(url), init));

    await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'find', score: 62, unsafe: false }, costUsd: expect.closeTo(recordedCost, 12) });
    expect(request?.url).toBe('https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic/v1/messages');
    expect(request?.method).toBe('POST');
    expect(request?.redirect).toBe('manual');
    expect(request?.headers.get('x-api-key')).toBe(credentials.apiKey);
    expect(request?.headers.get('cf-aig-authorization')).toBe(`Bearer ${credentials.gatewayToken}`);
    expect(await request?.json()).toEqual({
      ...RELEVANCE_REQUEST_OPTIONS,
      system: [{ type: 'text', text: prompt.system }],
      messages: [{ role: 'user', content: prompt.user }],
      output_config: {
        ...RELEVANCE_REQUEST_OPTIONS.output_config,
        format: { type: 'json_schema', schema: RELEVANCE_ANSWER_SCHEMA },
      },
    });
  });

  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed', 'stop_sequence', undefined])(
    'counts a %s stop as unusable and retains the charge even with a valid score', async (stop_reason) => {
      const judge = judgeWith(async () => Response.json({ ...haikuResponse, stop_reason }));
      await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'unusable' }, costUsd: expect.closeTo(recordedCost, 12) });
      expect(logged).toHaveBeenCalled();
    },
  );

  it.each([
    ['missing text', [{ type: 'thinking' }]],
    ['malformed JSON', [{ type: 'text', text: '{' }]],
    ['a score below 0', [{ type: 'text', text: '{"kind":"find","score":-1,"unsafe":false}' }]],
    ['a score above 100', [{ type: 'text', text: '{"kind":"find","score":101,"unsafe":false}' }]],
  ])('counts %s as unusable and retains the charge', async (_scenario, content) => {
    const judge = judgeWith(async () => Response.json({ ...haikuResponse, content }));
    await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'unusable' }, costUsd: expect.closeTo(recordedCost, 12) });
  });

  it('reports no answer for a missing content array and retains the charge', async () => {
    const judge = judgeWith(async () => Response.json({ usage: haikuResponse.usage }));
    await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'no_answer' }, costUsd: expect.closeTo(recordedCost, 12) });
  });

  it.each([[429, 0], [503, undefined]])('reports no answer for HTTP %i and keeps only confirmed costs', async (status, costUsd) => {
    const http = new Http(async () => new Response(`${prompt.user} ${credentials.apiKey} ${credentials.gatewayToken}`, { status }));
    const judge = judgeWith((url, init) => http.fetchOnce(String(url), init));

    const outcome = await judge.judge(prompt);
    expect(outcome.reply).toEqual({ kind: 'no_answer' });
    expect(outcome.costUsd).toBe(costUsd);
    expect(logged).toHaveBeenCalled();
    const logs = JSON.stringify(logged.mock.calls);
    expect(logs).not.toContain(prompt.user);
    expect(logs).not.toContain(credentials.apiKey);
    expect(logs).not.toContain(credentials.gatewayToken);
  });

  it('reports no answer with unknown cost when the request times out', async () => {
    const judge = judgeWith(async () => { throw new HttpTimeoutError('request timed out'); });
    const outcome = await judge.judge(prompt);
    expect(outcome.reply).toEqual({ kind: 'no_answer' });
    expect(outcome.costUsd).toBeUndefined();
  });

  it('carries through a ModelError with a known charge', async () => {
    const judge = judgeWith(async () => { throw new ModelError('request failed after billing', { costUsd: recordedCost }); });
    await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'no_answer' }, costUsd: recordedCost });
  });

  it('reports no answer at zero cost without sending a request when the key is missing', async () => {
    const fetch = vi.fn(async () => Response.json(haikuResponse));
    const judge = new HaikuRelevanceJudge({ ...credentials, apiKey: undefined, fetch });
    await expect(judge.judge(prompt)).resolves.toEqual({ reply: { kind: 'no_answer' }, costUsd: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports no answer with unknown cost when the connection drops while the answer is read', async () => {
    const judge = judgeWith(async () => new Response(new ReadableStream({ start: controller => controller.error(new TypeError('Network connection lost')) })));
    const outcome = await judge.judge(prompt);
    expect(outcome.reply).toEqual({ kind: 'no_answer' });
    expect(outcome.costUsd).toBeUndefined();
  });
});

it('reserves for UTF-8 bytes, framing and maximum output at uncached rates', () => {
  const inputTokens = 256 + 2 + 4; // é uses two bytes and 💻 uses four.
  const cost = inputTokens * 0.10 / 1_000_000 + RELEVANCE_REQUEST_OPTIONS.max_tokens * 0.50 / 1_000_000;
  expect(estimateRelevanceCost({ system: 'é', user: '💻' })).toBeCloseTo(cost, 12);
});
