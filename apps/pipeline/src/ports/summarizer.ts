import schema from '../../../../specs/001-pipeline-core/contracts/summary.schema.json';
import { buildPrompt } from '../domain/summaryPrompt.js';
import type { SummaryInput } from '../domain/summary.js';
import { modelCall, ModelError, requestHaiku, type HaikuOptions } from './haiku.js';
import type { AiBinding } from './embedder.js';

export { ModelError, type HaikuOptions } from './haiku.js';

export const SUMMARY_MAX_TOKENS = 1024;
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

type JsonRecord = Record<string, unknown>;

function schemaForModel(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(schemaForModel);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as JsonRecord)
    .filter(([key]) => !['$schema', '$id', 'title', 'description', 'minLength', 'maxLength', 'maxItems', 'uniqueItems'].includes(key))
    .map(([key, child]) => [key, schemaForModel(child)]));
}

function tokenCount(usage: JsonRecord, key: string): number {
  const count = usage[key];
  return typeof count === 'number' ? count : 0;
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
    const prompt = buildPrompt(input, 'other');
    const { text, costUsd } = await requestHaiku(this.#options, {
      ...prompt, model: 'claude-haiku-5-5', schema: schemaForModel(schema), maxTokens: SUMMARY_MAX_TOKENS,
      thinking: { type: 'disabled' }, effort: 'low', cacheSystemPrompt: true,
    });
    if (text === undefined) throw new ModelError('Haiku response did not contain a text block', { costUsd });
    return { raw: parseModelText(text), ...(costUsd === undefined ? {} : { costUsd }) };
  }
}

export class GemmaSummarizer implements Summarizer {
  readonly mode = 'fallback' as const;
  readonly #ai: AiBinding;

  constructor(ai: AiBinding) {
    this.#ai = ai;
  }

  async summarize(input: SummaryInput): Promise<SummarizeResult> {
    const prompt = buildPrompt(input, 'other');
    const response = await modelCall('Workers AI fallback', () => this.#ai.run('@cf/google/gemma-4-26b-a4b-it', { messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], response_format: { type: 'json_schema', json_schema: schemaForModel(schema) } }));
    const usage = neurons(response);
    return { raw: gemmaRaw(response), costUsd: 0, neurons: usage.neurons, neuronsEstimated: usage.estimated };
  }
}
