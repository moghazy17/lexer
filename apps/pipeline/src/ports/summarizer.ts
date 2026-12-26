import schema from '../../../../specs/001-pipeline-core/contracts/summary.schema.json';
import { buildPrompt } from '../domain/summaryPrompt.js';
import type { SummaryInput } from '../domain/summary.js';
import { HttpError, isFreeRejection } from '../sources/http.js';
import type { AiBinding } from './embedder.js';

const haikuInputUsdPerToken = 0.10 / 1_000_000;
const haikuOutputUsdPerToken = 0.50 / 1_000_000;
// Prompt-cache multipliers on the input rate.
const haikuCacheReadMultiplier = 0.1;
const haikuCacheWriteMultiplier = 1.25;
/** Cloudflare pricing rounds 9,091 and 27,273 Neurons per million tokens upward for budget safety. */
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS = 10_000;
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS = 30_000;
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL = 150;

export interface SummarizeResult {
  readonly raw: unknown;
  readonly costUsd?: number;
  readonly neurons?: number;
  readonly neuronsEstimated?: boolean;
}

export interface Summarizer {
  readonly mode: 'haiku' | 'fallback';
  summarize(input: SummaryInput): Promise<SummarizeResult>;
}

export interface HaikuOptions {
  readonly account: string;
  readonly gatewayId: string;
  readonly apiKey?: string;
  readonly gatewayToken?: string;
  readonly fetch: typeof globalThis.fetch;
}

type JsonRecord = Record<string, unknown>;

/** Any failure of the external model call: the summarize stage treats it as the model being unavailable. */
export class ModelError extends Error {
  readonly costUsd: number | undefined;
  constructor(message: string, options?: ErrorOptions & { costUsd?: number }) {
    super(message, options);
    this.name = 'ModelError';
    this.costUsd = options?.costUsd;
  }
}

async function modelCall<T>(label: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError(`${label} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error, ...(error instanceof HttpError && isFreeRejection(error.status) ? { costUsd: 0 } : {}) });
  }
}

function schemaForModel(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(schemaForModel);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as JsonRecord)
    .filter(([key]) => !['$schema', '$id', 'title', 'description', 'minLength', 'maxLength', 'maxItems', 'uniqueItems'].includes(key))
    .map(([key, child]) => [key, schemaForModel(child)]));
}

function responseText(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { content?: unknown }).content)) throw new ModelError('Haiku response did not contain content');
  const block = (payload as { content: unknown[] }).content.find(candidate => typeof candidate === 'object' && candidate !== null && (candidate as { type?: unknown }).type === 'text') as { text?: unknown } | undefined;
  if (typeof block?.text !== 'string') throw new ModelError('Haiku response did not contain a text block');
  return block.text;
}

function tokenCount(usage: JsonRecord, key: string): number {
  const count = usage[key];
  return typeof count === 'number' ? count : 0;
}

function haikuCost(payload: unknown): number | undefined {
  const usage = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as { usage?: unknown }).usage : undefined;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined;
  const counts = usage as JsonRecord;
  const fields = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];
  if (!fields.some(key => counts[key] !== undefined) || fields.some(key => {
    const count = counts[key];
    return count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0);
  })) return undefined;
  const input = tokenCount(counts, 'input_tokens')
    + tokenCount(counts, 'cache_read_input_tokens') * haikuCacheReadMultiplier
    + tokenCount(counts, 'cache_creation_input_tokens') * haikuCacheWriteMultiplier;
  return input * haikuInputUsdPerToken + tokenCount(counts, 'output_tokens') * haikuOutputUsdPerToken;
}

function parseModelText(text: string): unknown {
  try { return JSON.parse(text); }
  catch (error) { if (error instanceof SyntaxError) return text; throw error; }
}

function gemmaRaw(response: unknown): unknown {
  if (typeof response === 'string') return parseModelText(response);
  if (!response || typeof response !== 'object') throw new ModelError('Gemma response did not contain JSON');
  const payload = response as { response?: unknown; choices?: readonly { message?: { content?: unknown } }[] };
  const content = payload.response ?? payload.choices?.[0]?.message?.content;
  return typeof content === 'string' ? parseModelText(content) : content;
}

function estimatedNeurons(usage: JsonRecord): number {
  return Math.ceil((tokenCount(usage, 'prompt_tokens') * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS
    + tokenCount(usage, 'completion_tokens') * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS) / 1_000_000);
}

function neurons(response: unknown): { neurons: number; estimated: boolean } {
  if (!response || typeof response !== 'object') return { neurons: GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, estimated: true };
  const usage = response as { neurons?: unknown; usage?: { neurons?: unknown } };
  const reported = typeof usage.neurons === 'number' ? usage.neurons : usage.usage?.neurons;
  if (typeof reported === 'number') return { neurons: reported, estimated: false };
  if (usage.usage && typeof usage.usage === 'object') {
    const estimated = estimatedNeurons(usage.usage as JsonRecord);
    if (estimated > 0) return { neurons: estimated, estimated: true };
  }
  return { neurons: GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, estimated: true };
}

export class HaikuSummarizer implements Summarizer {
  readonly mode = 'haiku' as const;
  readonly #options: HaikuOptions;

  constructor(options: HaikuOptions) {
    this.#options = options;
  }

  async summarize(input: SummaryInput): Promise<SummarizeResult> {
    if (!this.#options.apiKey) throw new ModelError('ANTHROPIC_API_KEY is required for Haiku', { costUsd: 0 });
    const prompt = buildPrompt(input);
    const headers = new Headers({ 'content-type': 'application/json', 'x-api-key': this.#options.apiKey, 'anthropic-version': '2023-06-01' });
    if (this.#options.gatewayToken) headers.set('cf-aig-authorization', `Bearer ${this.#options.gatewayToken}`);
    const response = await modelCall('Haiku request', () => this.#options.fetch(`https://gateway.ai.cloudflare.com/v1/${this.#options.account}/${this.#options.gatewayId}/anthropic/v1/messages`, {
      method: 'POST', headers,
      body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1024, thinking: { type: 'disabled' }, system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: prompt.user }], output_config: { effort: 'low', format: { type: 'json_schema', schema: schemaForModel(schema) } } }),
    }));
    if (!response.ok) throw new ModelError(`Haiku request failed with HTTP ${response.status}`,
      isFreeRejection(response.status) ? { costUsd: 0 } : undefined);
    const payload: unknown = await modelCall('Haiku response', () => response.json());
    const costUsd = haikuCost(payload);
    const billing = costUsd === undefined ? {} : { costUsd };
    try {
      return { raw: parseModelText(responseText(payload)), ...billing };
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      throw new ModelError(error.message, { cause: error, ...billing });
    }
  }
}

export class GemmaSummarizer implements Summarizer {
  readonly mode = 'fallback' as const;
  readonly #ai: AiBinding;

  constructor(ai: AiBinding) {
    this.#ai = ai;
  }

  async summarize(input: SummaryInput): Promise<SummarizeResult> {
    const prompt = buildPrompt(input);
    const response = await modelCall('Workers AI fallback', () => this.#ai.run('@cf/google/gemma-4-26b-a4b-it', { messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], response_format: { type: 'json_schema', json_schema: schemaForModel(schema) } }));
    const usage = neurons(response);
    return { raw: gemmaRaw(response), costUsd: 0, neurons: usage.neurons, neuronsEstimated: usage.estimated };
  }
}
