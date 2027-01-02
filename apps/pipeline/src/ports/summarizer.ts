import schema from '../../../../specs/001-pipeline-core/contracts/summary.schema.json';
import { buildPrompt } from '../domain/summaryPrompt.js';
import type { SummaryInput, SummaryKind } from '../domain/summary.js';
import { haikuStopReasonError, modelCall, requestHaiku, type HaikuOptions, type HaikuRequest } from './haiku.js';
import type { AiBinding } from './embedder.js';

export { ModelError, type HaikuOptions } from './haiku.js';

export const SUMMARY_MAX_TOKENS = 1024;
/** Cloudflare pricing rounds 9,091 and 27,273 Neurons per million tokens upward for budget safety. */
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS = 10_000;
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS = 30_000;
export const GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL = 150;

export interface SummarizeResult {
  readonly raw: unknown;
  readonly text?: string;
  readonly invalidJson?: boolean;
  readonly unusable?: string;
  readonly costUsd?: number;
  readonly neurons?: number;
  readonly neuronsEstimated?: boolean;
}

export type SummaryCorrection = NonNullable<HaikuRequest['correction']>;

export interface SummaryRequest {
  input: SummaryInput;
  kind: SummaryKind;
  correction?: SummaryCorrection;
}

export function estimateSummaryPromptTokens({ input, kind, correction }: SummaryRequest): number {
  const prompt = buildPrompt(input, kind);
  const turns = correction ? correction.previousText + correction.instruction : '';
  // UTF-8 bytes bound input tokens, with room for message framing.
  return new TextEncoder().encode(prompt.system + prompt.user + turns).length + (correction ? 512 : 256);
}

export function estimateFallbackNeurons(request: SummaryRequest): number {
  return Math.max(GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, Math.ceil((estimateSummaryPromptTokens(request) * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS
    + SUMMARY_MAX_TOKENS * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS) / 1_000_000));
}

export interface Summarizer {
  readonly mode: 'haiku' | 'fallback';
  summarize(input: SummaryInput, kind: SummaryKind, correction?: SummaryCorrection): Promise<SummarizeResult>;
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

function parseModelText(text: string): Pick<SummarizeResult, 'raw' | 'invalidJson'> {
  try { return { raw: JSON.parse(text) }; }
  catch (error) { if (error instanceof SyntaxError) return { raw: text, invalidJson: true }; throw error; }
}

function gemmaAnswer(response: unknown): SummarizeResult {
  if (typeof response === 'string' && !response.trim()) return { raw: undefined, unusable: 'empty_text' };
  if (typeof response === 'string') return parseModelText(response);
  const payload = response as { response?: unknown; finish_reason?: string;
    choices?: readonly { finish_reason?: string; message?: { content?: unknown } }[] } | null;
  const choice = payload?.choices?.[0];
  if (payload?.finish_reason === 'length' || choice?.finish_reason === 'length') return { raw: undefined, unusable: 'length' };
  const content = payload?.response ?? choice?.message?.content;
  if (content == null || (typeof content === 'string' && !content.trim())) return { raw: undefined, unusable: 'empty_text' };
  return typeof content === 'string' ? parseModelText(content) : { raw: content };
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

  async summarize(input: SummaryInput, kind: SummaryKind, correction?: SummaryCorrection): Promise<SummarizeResult> {
    const prompt = buildPrompt(input, kind);
    const { text, stop_reason, costUsd } = await requestHaiku(this.#options, {
      ...prompt, model: 'claude-haiku-5-5', schema: schemaForModel(schema), maxTokens: SUMMARY_MAX_TOKENS,
      thinking: { type: 'disabled' }, effort: 'low', cacheSystemPrompt: true, correction,
    });
    const empty = !text?.trim();
    const unusable = empty && !stop_reason ? 'empty_text' : haikuStopReasonError(stop_reason) ?? (empty ? 'empty_text' : undefined);
    if (unusable) return { raw: undefined, unusable, costUsd };
    return { ...parseModelText(text!), text, costUsd };
  }
}

export class GemmaSummarizer implements Summarizer {
  readonly mode = 'fallback' as const;
  readonly #ai: AiBinding;

  constructor(ai: AiBinding) {
    this.#ai = ai;
  }

  async summarize(input: SummaryInput, kind: SummaryKind): Promise<SummarizeResult> {
    const prompt = buildPrompt(input, kind);
    const response = await modelCall('Workers AI fallback', () => this.#ai.run('@cf/google/gemma-4-26b-a4b-it', { messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], response_format: { type: 'json_schema', json_schema: schemaForModel(schema) } }));
    const usage = neurons(response);
    return { ...gemmaAnswer(response), costUsd: 0, neurons: usage.neurons, neuronsEstimated: usage.estimated };
  }
}
