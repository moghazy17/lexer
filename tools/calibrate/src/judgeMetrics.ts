import { buildRelevancePrompt, parseRelevanceAnswer, RELEVANCE_ANSWER_SCHEMA, RELEVANCE_PROMPT_VERSION, RELEVANCE_REQUEST_OPTIONS } from '../../../apps/pipeline/src/domain/relevancePrompt.js';
import { haikuInputUsdPerToken, haikuOutputUsdPerToken, type HaikuRequest } from '../../../apps/pipeline/src/ports/haiku.js';
import type { Label } from './metrics.js';

export type Half = 'tune' | 'check';
export const HALVES: readonly Half[] = ['tune', 'check'];
/** Pass marks 10 to 90 in steps of 5. */
export const PASS_MARKS: readonly number[] = Array.from({ length: 17 }, (_, index) => 10 + 5 * index);
/** Room for message framing on top of the prompt text, as in the pipeline's own estimate of a check. */
const FRAMING_TOKENS = 256;

/** The two options an experiment may change; without them the check runs exactly as in production. */
export interface JudgeExperiment { readonly thinking?: 'disabled' | 'adaptive'; readonly maxTokens?: number }

/** Tune or check from the label alone: Items of one Story share it, so they never straddle the halves, and adding labels moves none. */
export function splitHalf(storyLabel: string): Half {
  let value = 0x811c9dc5;
  for (let index = 0; index < storyLabel.length; index += 1) {
    value ^= storyLabel.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  // A final mix, as in MurmurHash3, spreads labels more evenly over the two halves than the FNV-1a value alone.
  value ^= value >>> 16;
  value = Math.imul(value, 0x85ebca6b);
  value ^= value >>> 13;
  value = Math.imul(value, 0xc2b2ae35);
  value ^= value >>> 16;
  return (value >>> 0) % 2 === 0 ? 'tune' : 'check';
}

/** The request the Relevance check sends in production, with the experiment's two options applied. */
export function relevanceRequest(prompt: { readonly system: string; readonly user: string }, experiment: JudgeExperiment): HaikuRequest {
  const { model, max_tokens, thinking, output_config } = RELEVANCE_REQUEST_OPTIONS;
  return { ...prompt, model, schema: RELEVANCE_ANSWER_SCHEMA, maxTokens: experiment.maxTokens ?? max_tokens,
    thinking: experiment.thinking === undefined ? thinking : { type: experiment.thinking }, effort: output_config.effort, cacheSystemPrompt: false };
}

/** An upper bound on one call's price: UTF-8 bytes bound the input tokens, with room for framing, and every output token is billed. */
export function estimateCallUsd(request: HaikuRequest): number {
  const encoder = new TextEncoder();
  const inputTokens = encoder.encode(request.system).length + encoder.encode(request.user).length + FRAMING_TOKENS;
  return inputTokens * haikuInputUsdPerToken + request.maxTokens * haikuOutputUsdPerToken;
}

/** An Item as the judge reads it from the database. */
export interface JudgeItemRow {
  readonly id: string;
  readonly title: string;
  readonly excerpt: string | null;
  readonly canonicalUrl: string | null;
  readonly firstSeenAt: number;
  readonly sourceName: string;
  readonly removedAt: number | null;
}

/** What one call came back with. `costUsd` is missing when billing is unknown; `retries` counts the attempts before the final response, whose billing is unknown too. */
export type JudgeAnswer =
  | { readonly kind: 'score'; readonly score: number; readonly costUsd?: number; readonly inputTokens: number; readonly outputTokens: number; readonly retries?: number }
  | { readonly kind: 'refusal' | 'unusable' | 'failed'; readonly reason: string; readonly costUsd?: number; readonly inputTokens: number; readonly outputTokens: number; readonly retries?: number };

export type JudgeCall = (request: HaikuRequest) => Promise<JudgeAnswer>;

/** One labelled Item. Without `request` it gave no prompt and was skipped; without `answer` the spend stop kept it from being called. */
export interface JudgeRow { readonly label: Label; readonly half: Half; readonly sourceName: string; readonly title: string; readonly request?: HaikuRequest; readonly answer?: JudgeAnswer }

/** One call per Item, as a founding Item on its own: the measure is of single Items, not of Stories. An Item without a prompt is skipped. */
export function toJudgeRow(row: JudgeItemRow | undefined, label: Label, experiment: JudgeExperiment): JudgeRow {
  const prompt = row === undefined ? undefined : buildRelevancePrompt([{ ...row, isFounding: true, removed: row.removedAt !== null }]);
  return { label, half: splitHalf(label.storyLabel), sourceName: row?.sourceName ?? '', title: row?.title ?? '',
    ...(prompt === undefined ? {} : { request: relevanceRequest(prompt, experiment) }) };
}

export function usageTokens(usage: unknown): { readonly inputTokens: number; readonly outputTokens: number } {
  const counts = usage !== null && typeof usage === 'object' && !Array.isArray(usage) ? usage as Record<string, unknown> : {};
  const count = (key: string) => { const value = counts[key]; return typeof value === 'number' ? value : 0; };
  return { inputTokens: count('input_tokens') + count('cache_read_input_tokens') + count('cache_creation_input_tokens'), outputTokens: count('output_tokens') };
}

/** Sorts one final response: only `end_turn` with a valid score counts, as in production. A refusal is kept apart from other unusable answers. */
export function scoreAnswer({ text, stop_reason: stopReason, costUsd }: { readonly text: string | undefined; readonly stop_reason: string | undefined; readonly costUsd: number | undefined }, usage: unknown, retries = 0): JudgeAnswer {
  const billed = { ...usageTokens(usage), ...(costUsd === undefined ? {} : { costUsd }), retries };
  if (stopReason === 'refusal') return { kind: 'refusal', reason: 'refusal', ...billed };
  if (stopReason !== 'end_turn') return { kind: 'unusable', reason: `stop reason ${stopReason ?? 'missing'}`, ...billed };
  if (text === undefined) return { kind: 'unusable', reason: 'no text block', ...billed };
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; return { kind: 'unusable', reason: 'answer was not JSON', ...billed }; }
  const score = parseRelevanceAnswer(raw);
  return score === undefined ? { kind: 'unusable', reason: 'answer held no valid score', ...billed } : { kind: 'score', score, ...billed };
}

/** What a finished call adds to the spend: its confirmed price, else its estimate, plus every retried attempt at the estimate. */
function answerUsd(answer: JudgeAnswer, request: HaikuRequest): number {
  const estimate = estimateCallUsd(request);
  return (answer.costUsd ?? estimate) + (answer.retries ?? 0) * estimate;
}

/** A call may start only while confirmed spend, every in-flight call at its estimate and the new call at its own stay within the budget. */
class SpendStop {
  #spent = 0;
  #inFlight = 0;

  constructor(readonly maxUsd: number) {}

  canStart(estimateUsd: number): boolean { return this.#spent + this.#inFlight + estimateUsd <= this.maxUsd; }
  start(estimateUsd: number): void { this.#inFlight += estimateUsd; }
  finish(estimateUsd: number, spentUsd: number): void { this.#inFlight -= estimateUsd; this.#spent += spentUsd; }
}

/** Calls every Item that has a prompt, `concurrency` at a time, until the spend stop holds the rest back. */
export async function judgeRows(rows: readonly JudgeRow[], call: JudgeCall, budget: { readonly maxUsd: number; readonly concurrency: number }): Promise<JudgeRow[]> {
  const judged = rows.map(row => ({ ...row }));
  const spend = new SpendStop(budget.maxUsd);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < judged.length) {
      const row = judged[next]!;
      const { request } = row;
      if (request === undefined) { next += 1; continue; }
      const estimate = estimateCallUsd(request);
      // The check comes before the claim and nothing waits in between, so a worker that stops strands no Item.
      if (!spend.canStart(estimate)) return;
      const index = next++;
      spend.start(estimate);
      const answer = await call(request);
      spend.finish(estimate, answerUsd(answer, request));
      judged[index] = { ...row, answer };
    }
  };
  await Promise.all(Array.from({ length: Math.min(budget.concurrency, rows.length) }, worker));
  return judged;
}

export interface CurvePoint { readonly passMark: number; readonly offTopicRejected: number | undefined; readonly onTopicLost: number | undefined }

export interface JudgeMetrics {
  readonly items: number;
  /** Items with a usable score; only these enter the shares. */
  readonly scored: number;
  readonly curve: readonly CurvePoint[];
  readonly refusals: number;
  readonly unusable: number;
  readonly failed: number;
  /** Items without a prompt. */
  readonly skipped: number;
  /** Items with a prompt that the spend stop kept from being called. */
  readonly notCalled: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Confirmed prices plus the estimate for every call whose billing is unknown. */
  readonly usd: number;
  /** Calls counted at their estimate. */
  readonly atEstimate: number;
}

function share<T>(rows: readonly T[], test: (row: T) => boolean): number | undefined {
  return rows.length ? rows.filter(test).length / rows.length : undefined;
}

/** Rejected means a score under the pass mark. */
export function judgeMetrics(rows: readonly JudgeRow[]): JudgeMetrics {
  const answered = rows.flatMap(row => row.answer === undefined ? [] : [{ row, answer: row.answer }]);
  const scored = answered.filter((entry): entry is { row: JudgeRow; answer: Extract<JudgeAnswer, { kind: 'score' }> } => entry.answer.kind === 'score');
  const offTopic = scored.filter(({ row }) => !row.label.onTopic);
  const onTopic = scored.filter(({ row }) => row.label.onTopic);
  const count = (kind: JudgeAnswer['kind']) => answered.filter(({ answer }) => answer.kind === kind).length;
  return {
    items: rows.length,
    scored: scored.length,
    curve: PASS_MARKS.map(passMark => ({ passMark,
      offTopicRejected: share(offTopic, ({ answer }) => answer.score < passMark),
      onTopicLost: share(onTopic, ({ answer }) => answer.score < passMark) })),
    refusals: count('refusal'), unusable: count('unusable'), failed: count('failed'),
    skipped: rows.filter(row => row.request === undefined).length,
    notCalled: rows.filter(row => row.request !== undefined && row.answer === undefined).length,
    inputTokens: answered.reduce((sum, { answer }) => sum + answer.inputTokens, 0),
    outputTokens: answered.reduce((sum, { answer }) => sum + answer.outputTokens, 0),
    usd: answered.reduce((sum, { row, answer }) => sum + (row.request === undefined ? 0 : answerUsd(answer, row.request)), 0),
    atEstimate: answered.filter(({ answer }) => answer.costUsd === undefined).length,
  };
}

export interface WrongAnswer { readonly score: number; readonly sourceName: string; readonly title: string; /** An on-topic Item rejected; otherwise an off-topic Item kept. */ readonly lost: boolean }

/** Scored Items of one half that the pass mark gets wrong. */
export function wrongAnswers(rows: readonly JudgeRow[], half: Half, passMark: number): WrongAnswer[] {
  return rows.flatMap(row => {
    const { answer } = row;
    if (row.half !== half || answer?.kind !== 'score') return [];
    const lost = row.label.onTopic;
    return (answer.score < passMark) === !lost ? [] : [{ score: answer.score, sourceName: row.sourceName, title: row.title, lost }];
  });
}

export interface JudgeReport {
  readonly model: string;
  readonly promptVersion: string;
  readonly experiment: Required<JudgeExperiment>;
  readonly passMark: number;
  readonly maxUsd: number;
  readonly halves: Record<Half, JudgeMetrics>;
  readonly total: JudgeMetrics;
  /** Every labelled Item with its answer, so a later analysis needs no new calls. Prompts are left out: they follow from the prompt version. */
  readonly items: readonly Omit<JudgeRow, 'request'>[];
}

export function judgeReport(rows: readonly JudgeRow[], settings: { readonly experiment: JudgeExperiment; readonly passMark: number; readonly maxUsd: number }): JudgeReport {
  return {
    model: RELEVANCE_REQUEST_OPTIONS.model,
    promptVersion: RELEVANCE_PROMPT_VERSION,
    experiment: { thinking: settings.experiment.thinking ?? RELEVANCE_REQUEST_OPTIONS.thinking.type, maxTokens: settings.experiment.maxTokens ?? RELEVANCE_REQUEST_OPTIONS.max_tokens },
    passMark: settings.passMark,
    maxUsd: settings.maxUsd,
    halves: { tune: judgeMetrics(rows.filter(row => row.half === 'tune')), check: judgeMetrics(rows.filter(row => row.half === 'check')) },
    total: judgeMetrics(rows),
    items: rows.map(({ request: _request, ...row }) => row),
  };
}
