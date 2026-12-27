import { parseRelevanceAnswer, RELEVANCE_ANSWER_SCHEMA, RELEVANCE_REQUEST_OPTIONS } from '../domain/relevancePrompt.js';
import type { Reply } from '../domain/relevanceVerdict.js';
import { HttpError, HttpRequestError, HttpTimeoutError } from '../sources/http.js';
import { haikuInputUsdPerToken, haikuOutputUsdPerToken, ModelError, requestHaiku, type HaikuOptions } from './haiku.js';

export interface RelevanceJudge {
  judge(prompt: { system: string; user: string }): Promise<{ reply: Reply; costUsd?: number }>;
}

type JudgeResult = Awaited<ReturnType<RelevanceJudge['judge']>>;

export function estimateRelevanceCost(prompt: { system: string; user: string }): number {
  const encoder = new TextEncoder();
  // UTF-8 byte counts bound input tokens, with room for message framing.
  const inputTokens = encoder.encode(prompt.system).length + encoder.encode(prompt.user).length + 256;
  return inputTokens * haikuInputUsdPerToken + RELEVANCE_REQUEST_OPTIONS.max_tokens * haikuOutputUsdPerToken;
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

function judgeAnswer({ text, stop_reason, costUsd }: Awaited<ReturnType<typeof requestHaiku>>): JudgeResult {
  switch (stop_reason) {
    case 'end_turn': break;
    case 'refusal':
    case 'max_tokens':
    case 'schema_enforcement_failed': return failedCheck('unusable', stop_reason, costUsd);
    default: return failedCheck('unusable', 'Unexpected Haiku stop reason', costUsd);
  }
  if (text === undefined) return failedCheck('unusable', 'Haiku response did not contain text', costUsd);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return failedCheck('unusable', 'Haiku answer was invalid JSON', costUsd);
  }
  const score = parseRelevanceAnswer(raw);
  if (score === undefined) return failedCheck('unusable', 'Haiku answer did not contain a valid score', costUsd);
  return { reply: { kind: 'score', score }, ...(costUsd === undefined ? {} : { costUsd }) };
}

export class HaikuRelevanceJudge implements RelevanceJudge {
  readonly #options: HaikuOptions;

  constructor(options: HaikuOptions) {
    this.#options = options;
  }

  async judge(prompt: { system: string; user: string }): Promise<JudgeResult> {
    const { model, max_tokens, thinking, output_config } = RELEVANCE_REQUEST_OPTIONS;
    let response: Awaited<ReturnType<typeof requestHaiku>>;
    try {
      response = await requestHaiku(this.#options, {
        ...prompt, model, schema: RELEVANCE_ANSWER_SCHEMA, maxTokens: max_tokens,
        thinking, effort: output_config.effort, cacheSystemPrompt: false,
      });
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      const reason = this.#options.apiKey ? noAnswerReason(error) : 'Missing Haiku API key';
      return failedCheck('no_answer', reason, error.costUsd);
    }
    return judgeAnswer(response);
  }
}
