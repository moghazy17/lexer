import haikuResponse from '../fixtures/haiku/summary-response.json';
import fallbackResponse from '../fixtures/workers-ai/summary-response.json';
import { describe, expect, it } from 'vitest';
import {
  GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL,
  GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS,
  GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS,
  GemmaSummarizer,
  HaikuSummarizer,
  ModelError,
} from '../../src/ports/summarizer.js';

const input = { items: [{ title: 'Acme shares code review model', excerpt: 'A new model for code review.' }] };

describe('summarizers', () => {
  it('sends Haiku a cacheable structured prompt and prices recorded usage', async () => {
    let request: Request | undefined;
    const summarizer = new HaikuSummarizer({
      account: 'account', gatewayId: 'gateway', apiKey: 'key', gatewayToken: 'token',
      fetch: async (url, init) => {
        request = new Request(url, init);
        return new Response(JSON.stringify(haikuResponse));
      },
    });

    const summarized = await summarizer.summarize(input, 'other');

    expect(summarizer.mode).toBe('haiku');
    expect(summarized.raw).toEqual(JSON.parse(haikuResponse.content[0]!.text));
    // 787 input + 1,530 cache-write (x1.25) at $0.10/MTok, 223 output at $0.50/MTok.
    expect(summarized.costUsd).toBeCloseTo(0.00038145, 10);
    expect(request?.url).toBe('https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic/v1/messages');
    expect(request?.headers.get('x-api-key')).toBe('key');
    expect(request?.headers.get('cf-aig-authorization')).toBe('Bearer token');
    const body = await request?.json() as {
      model: string; max_tokens: number; thinking: { type: string }; system: readonly { cache_control: { type: string } }[];
      output_config: { effort: string; format: { schema: { required: readonly string[]; properties: { headline: Record<string, unknown>; summary: Record<string, unknown>; key_names: { items: Record<string, unknown> }; topic: { enum: readonly string[] } } } } };
    };
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.output_config.format.schema).not.toHaveProperty('description');
    expect(body.output_config.format.schema.properties.headline).not.toHaveProperty('minLength');
    expect(body.output_config.format.schema.properties.summary).not.toHaveProperty('maxLength');
    expect(body.output_config.format.schema.properties.key_names).not.toHaveProperty('maxItems');
    // Workers AI's grammar rejects uniqueItems (error 8007); validateSummary enforces uniqueness instead.
    expect(body.output_config.format.schema.properties.key_names).not.toHaveProperty('uniqueItems');
    expect(body.output_config.format.schema.properties.key_names.items).not.toHaveProperty('maxLength');
    expect(body.output_config.format.schema.properties.topic.enum).toEqual(['Models', 'Tools', 'Repos', 'Security', 'Industry']);
    expect(body.output_config.format.schema.required).toEqual(['headline', 'summary', 'topic', 'key_names']);
    expect(body.output_config.effort).toBe('low');
    expect(body).not.toHaveProperty('effort');
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.max_tokens).toBe(1024);
  });

  it('throws for rejected Haiku requests and returns missing text as unusable', async () => {
    const rejected = new HaikuSummarizer({ account: 'account', gatewayId: 'gateway', apiKey: 'key', fetch: async () => new Response('', { status: 429 }) });
    const missingText = new HaikuSummarizer({ account: 'account', gatewayId: 'gateway', apiKey: 'key', fetch: async () => Response.json({ content: [{ type: 'tool_use' }] }) });

    await expect(rejected.summarize(input, 'other')).rejects.toThrow('HTTP 429');
    await expect(missingText.summarize(input, 'other')).resolves.toMatchObject({ unusable: 'empty_text' });
  });

  it('returns Gemma JSON and reported Neurons without deciding Story availability', async () => {
    const ai = {
      async run() {
        return { response: JSON.stringify({ headline: 'invalid' }), neurons: 4 };
      },
    };
    const summarizer = new GemmaSummarizer(ai);

    const summarized = await summarizer.summarize(input, 'other');

    expect(summarizer.mode).toBe('fallback');
    expect(summarized).toEqual({ raw: { headline: 'invalid' }, costUsd: 0, neurons: 4, neuronsEstimated: false });
  });

  it('reads a recorded Gemma chat completion with the Neurons it reports', async () => {
    const summarizer = new GemmaSummarizer({ async run() { return fallbackResponse; } });

    expect(await summarizer.summarize(input, 'find')).toEqual({
      raw: JSON.parse(fallbackResponse.choices[0]!.message.content), costUsd: 0,
      neurons: fallbackResponse.usage.neurons, neuronsEstimated: false,
    });
  });

  it('estimates Gemma Neurons from token usage or the conservative per-call fallback', async () => {
    const tokenUsage = new GemmaSummarizer({ async run() { return { response: { headline: 'object' }, usage: { prompt_tokens: 1_000, completion_tokens: 100 } }; } });
    const noUsage = new GemmaSummarizer({ async run() { return { response: JSON.stringify({ headline: 'string' }) }; } });

    expect(await tokenUsage.summarize(input, 'other')).toMatchObject({ raw: { headline: 'object' }, neurons: Math.ceil((1_000 * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS + 100 * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS) / 1_000_000), neuronsEstimated: true });
    expect(await noUsage.summarize(input, 'other')).toMatchObject({ raw: { headline: 'string' }, neurons: GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, neuronsEstimated: true });
  });

  it('sends Gemma structured response formatting', async () => {
    let request: Record<string, unknown> | undefined;
    const summarizer = new GemmaSummarizer({ async run(_model: string, body: Record<string, unknown>) { request = body; return { response: '{}' }; } });

    await summarizer.summarize(input, 'other');

    expect(request).toMatchObject({ response_format: { type: 'json_schema' }, messages: [{ role: 'system' }, { role: 'user' }] });
    const sent = request?.response_format as { json_schema: { properties: { key_names: Record<string, unknown> } } };
    expect(sent.json_schema.properties.key_names).not.toHaveProperty('uniqueItems');
  });
});

it('retains usage when model text is invalid JSON', async () => {
  const haiku = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'key', fetch: async () => Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'invalid' }], usage: { output_tokens: 100 } }) });
  const gemma = new GemmaSummarizer({ async run() { return { response: 'invalid', neurons: 42 }; } });
  expect(await haiku.summarize(input, 'other')).toMatchObject({ raw: 'invalid', invalidJson: true, costUsd: expect.closeTo(0.00005, 10) });
  expect(await gemma.summarize(input, 'other')).toMatchObject({ raw: 'invalid', neurons: 42 });
});

describe('model call failures', () => {
  it('reports a failing Workers AI binding as a ModelError so the stage treats the fallback as unavailable', async () => {
    const summarizer = new GemmaSummarizer({ async run() { throw new Error('Network connection lost'); } });

    await expect(summarizer.summarize(input, 'other')).rejects.toBeInstanceOf(ModelError);
  });

  it('reports a failing Haiku request as a ModelError', async () => {
    const summarizer = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'k', fetch: async () => { throw new Error('request failed'); } });

    await expect(summarizer.summarize(input, 'other')).rejects.toBeInstanceOf(ModelError);
  });
});

describe('Haiku response bodies', () => {
  it('reports a body that is not JSON as a ModelError, so the Story falls back instead of failing the run', async () => {
    const summarizer = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'k', fetch: async () => new Response('<html>gateway error</html>') });

    await expect(summarizer.summarize(input, 'other')).rejects.toBeInstanceOf(ModelError);
  });
});
it('sends a Find correction as a continuation ending in a user turn', async () => {
  const bodies: { system: unknown; messages: unknown[] }[] = [];
  const summarizer = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'k', fetch: async (url, init) => {
    bodies.push(await new Request(url, init).json() as typeof bodies[number]);
    return Response.json(haikuResponse);
  } });
  await summarizer.summarize(input, 'find');
  await summarizer.summarize(input, 'find', { previousText: '{}', instruction: 'Correct the Topic.' });
  expect(bodies[1]?.system).toEqual(bodies[0]?.system);
  expect(bodies[1]?.messages).toEqual([
    ...bodies[0]!.messages, { role: 'assistant', content: '{}' }, { role: 'user', content: 'Correct the Topic.' },
  ]);
});

it.each(['refusal', 'max_tokens', 'empty_text'])('returns unusable Haiku answer %s with its cost', async reason => {
  const summarizer = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'k', fetch: async () => Response.json({
    ...haikuResponse, ...(reason === 'empty_text' ? { content: [] } : { stop_reason: reason }),
  }) });
  expect(await summarizer.summarize(input, 'other')).toMatchObject({ unusable: reason, costUsd: expect.closeTo(0.00038145, 10) });
});

it('reports a missing Haiku content array as a ModelError with its cost', async () => {
  const summarizer = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'k',
    fetch: async () => Response.json({ stop_reason: 'end_turn', usage: haikuResponse.usage }) });
  const result = summarizer.summarize(input, 'other');
  await expect(result).rejects.toBeInstanceOf(ModelError);
  await expect(result).rejects.toMatchObject({ costUsd: expect.closeTo(0.00038145, 10) });
});

it.each(['length', 'empty_text'])('returns unusable fallback answer %s with its Neurons', async reason => {
  const summarizer = new GemmaSummarizer({ async run() {
    return { choices: [reason === 'length' ? { finish_reason: 'length', message: { content: '{}' } } : {}], neurons: 42 };
  } });
  expect(await summarizer.summarize(input, 'other')).toMatchObject({ unusable: reason, neurons: 42 });
});
