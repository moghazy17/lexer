import { parseRelevanceAnswer, RELEVANCE_ANSWER_SCHEMA, RELEVANCE_REQUEST_OPTIONS } from '../domain/relevancePrompt.js';
import type { Reply } from '../domain/relevanceVerdict.js';
import { HttpError, HttpRequestError, HttpTimeoutError } from '../sources/http.js';
import { haikuInputUsdPerToken, haikuOutputUsdPerToken, ModelError, requestHaiku, type HaikuOptions, type HaikuRequest } from './haiku.js';

export interface RelevanceJudge {
  judge(prompt: { system: string; user: string }): Promise<{ reply: Reply; costUsd?: number }>;
}

type JudgeResult = Awaited<ReturnType<RelevanceJudge['judge']>>;

type RelevancePrompt = Parameters<RelevanceJudge['judge']>[0];
export type RelevanceRequestOverrides = { readonly thinking?: HaikuRequest['thinking']['type']; readonly maxTokens?: number };

export function relevanceRequest(prompt: RelevancePrompt, overrides: RelevanceRequestOverrides = {}): HaikuRequest {
  const { model, max_tokens, thinking, output_config } = RELEVANCE_REQUEST_OPTIONS;
  return { ...prompt, model, schema: RELEVANCE_ANSWER_SCHEMA, maxTokens: overrides.maxTokens ?? max_tokens,
    thinking: overrides.thinking === undefined ? thinking : { type: overrides.thinking },
    effort: output_config.effort, cacheSystemPrompt: false };
}

export function estimateRelevanceCost(prompt: RelevancePrompt & { readonly maxTokens?: number }): number {
  const encoder = new TextEncoder();
  // UTF-8 byte counts bound input tokens, with room for message framing.
  const inputTokens = encoder.encode(prompt.system).length + encoder.encode(prompt.user).length + 256;
  return inputTokens * haikuInputUsdPerToken + (prompt.maxTokens ?? RELEVANCE_REQUEST_OPTIONS.max_tokens) * haikuOutputUsdPerToken;
}

function failedCheck(kind: 'no_answer' | 'unusable', reason: string, costUsd?: number): JudgeResult {
  // Gateway errors and model responses can echo Item text and credentials.
  console.error('Relevance check', { kind, reason });
  return { reply: { kind }, ...(costUsd === undefined ? {} : { costUsd }) };
}

function noAnswerReason(error: ModelError): string {
  const cause: unknown = error.cause;
  if (cause instanceof HttpError) return `Haiku returned HTTP ${cause.status}`;
  if (cause instanceof HttpTimeoutError || (cause instanceof HttpRequestError && cause.cause instanceof HttpTimeoutError)) {
    return 'Haiku request timed out';
  }
  if (cause instanceof SyntaxError) return 'Haiku response was invalid JSON';
  return 'Haiku did not return an answer';
}

export function readRelevanceAnswer({ text, stop_reason }: Awaited<ReturnType<typeof requestHaiku>>):
  { kind: 'score'; score: number } | { kind: 'unusable'; reason: string } {
  switch (stop_reason) {
    case 'end_turn': break;
    case 'refusal':
    case 'max_tokens':
    case 'schema_enforcement_failed': return { kind: 'unusable', reason: stop_reason };
    default: return { kind: 'unusable', reason: 'Unexpected Haiku stop reason' };
  }
  if (text === undefined) return { kind: 'unusable', reason: 'Haiku response did not contain text' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: 'unusable', reason: 'Haiku answer was invalid JSON' };
  }
  const score = parseRelevanceAnswer(raw);
  if (score === undefined) return { kind: 'unusable', reason: 'Haiku answer did not contain a valid score' };
  return { kind: 'score', score };
}

export class HaikuRelevanceJudge implements RelevanceJudge {
  readonly #options: HaikuOptions;

  constructor(options: HaikuOptions) {
    this.#options = options;
  }

  async judge(prompt: { system: string; user: string }): Promise<JudgeResult> {
    let response: Awaited<ReturnType<typeof requestHaiku>>;
    try {
      response = await requestHaiku(this.#options, relevanceRequest(prompt));
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      const reason = this.#options.apiKey ? noAnswerReason(error) : 'Missing Haiku API key';
      return failedCheck('no_answer', reason, error.costUsd);
    }
    const reply = readRelevanceAnswer(response);
    const { costUsd } = response;
    if (reply.kind === 'unusable') return failedCheck(reply.kind, reply.reason, costUsd);
    return { reply, ...(costUsd === undefined ? {} : { costUsd }) };
  }
}
