import { HttpError, HttpRequestError, HttpTimeoutError, isFreeRejection } from '../sources/http.js';

export const haikuInputUsdPerToken = 0.10 / 1_000_000;
export const haikuOutputUsdPerToken = 0.50 / 1_000_000;
// Prompt-cache multipliers on the input rate.
const haikuCacheReadMultiplier = 0.1;
export const haikuCacheWriteMultiplier = 1.25;

export interface HaikuOptions {
  readonly account: string;
  readonly gatewayId: string;
  readonly apiKey?: string;
  readonly gatewayToken?: string;
  readonly fetch: typeof globalThis.fetch;
}

type JsonRecord = Record<string, unknown>;

/** An external model failure with a confirmed cost when billing is known. */
export class ModelError extends Error {
  readonly costUsd: number | undefined;
  readonly safeReason: 'Missing Haiku API key' | `Haiku returned HTTP ${number}` | undefined;
  constructor(message: string, options?: ErrorOptions & { costUsd?: number; safeReason?: ModelError['safeReason'] }) {
    super(message, options);
    this.name = 'ModelError';
    this.costUsd = options?.costUsd;
    this.safeReason = options?.safeReason;
  }
}

export function noAnswerReason(error: unknown, model = 'Haiku'): string | undefined {
  const cause: unknown = error instanceof ModelError ? error.cause : error;
  if (cause instanceof HttpError) return `${model} returned HTTP ${cause.status}`;
  if (cause instanceof HttpTimeoutError || (cause instanceof HttpRequestError && cause.cause instanceof HttpTimeoutError)) {
    return `${model} request timed out`;
  }
  if (cause instanceof SyntaxError) return `${model} response was invalid JSON`;
  return undefined;
}

export async function modelCall<T>(label: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError(`${label} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error, ...(error instanceof HttpError && isFreeRejection(error.status) ? { costUsd: 0 } : {}) });
  }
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

export interface HaikuRequest {
  readonly model: string;
  readonly system: string;
  readonly user: string;
  readonly correction?: { readonly previousText: string; readonly instruction: string };
  readonly schema: unknown;
  readonly maxTokens: number;
  readonly thinking: { readonly type: 'disabled' | 'adaptive' };
  readonly effort?: 'low' | 'medium' | 'high';
  readonly cacheSystemPrompt: boolean;
}

interface HaikuResponse {
  readonly text: string | undefined;
  readonly stop_reason: string | undefined;
  readonly costUsd: number | undefined;
}

export function haikuStopReasonError(stopReason: string | undefined): string | undefined {
  switch (stopReason) {
    case 'end_turn': return undefined;
    case 'refusal':
    case 'max_tokens':
    case 'schema_enforcement_failed': return stopReason;
    default: return 'Unexpected Haiku stop reason';
  }
}

function requestBody(request: HaikuRequest): string {
  return JSON.stringify({
    model: request.model,
    max_tokens: request.maxTokens,
    thinking: request.thinking,
    system: [{
      type: 'text', text: request.system,
      ...(request.cacheSystemPrompt ? { cache_control: { type: 'ephemeral' } } : {}),
    }],
    messages: [{ role: 'user', content: request.user }, ...(request.correction ? [
      { role: 'assistant', content: request.correction.previousText },
      { role: 'user', content: request.correction.instruction },
    ] : [])],
    output_config: { effort: request.effort, format: { type: 'json_schema', schema: request.schema } },
  });
}

function readResponse(payload: unknown): HaikuResponse {
  const costUsd = haikuCost(payload);
  const message = payload as { content?: unknown; stop_reason?: unknown } | null | undefined;
  if (!Array.isArray(message?.content)) {
    throw new ModelError('Haiku response did not contain content', { costUsd });
  }
  const blocks: unknown[] = message.content;
  const block = blocks.find(candidate => candidate && typeof candidate === 'object' && (candidate as { type?: unknown }).type === 'text') as { text?: unknown } | undefined;
  return {
    text: typeof block?.text === 'string' ? block.text : undefined,
    stop_reason: typeof message?.stop_reason === 'string' ? message.stop_reason : undefined,
    costUsd,
  };
}

export async function requestHaiku(options: HaikuOptions, request: HaikuRequest): Promise<HaikuResponse> {
  if (!options.apiKey) throw new ModelError('ANTHROPIC_API_KEY is required for Haiku', { costUsd: 0, safeReason: 'Missing Haiku API key' });
  const headers = new Headers({ 'content-type': 'application/json', 'x-api-key': options.apiKey, 'anthropic-version': '2023-06-01' });
  if (options.gatewayToken) headers.set('cf-aig-authorization', `Bearer ${options.gatewayToken}`);
  const body = requestBody(request);
  const response = await modelCall('Haiku request', () => options.fetch(`https://gateway.ai.cloudflare.com/v1/${options.account}/${options.gatewayId}/anthropic/v1/messages`, {
    method: 'POST', headers, body,
  }));
  if (!response.ok) throw new ModelError(`Haiku request failed with HTTP ${response.status}`,
    { costUsd: isFreeRejection(response.status) ? 0 : undefined, safeReason: `Haiku returned HTTP ${response.status}` });
  return readResponse(await modelCall('Haiku response', () => response.json()));
}
