import { budgetCap, decide, periodFor, type Ledger, type BudgetService } from '../../domain/budget.js';
import { linksOnly, validateSummary, type SummaryInput, type Summary } from '../../domain/summary.js';
import { chooseSummaryAttempt, nextSummaryAttemptState, type SummaryAttemptContext } from '../../domain/summaryAttempts.js';
import { buildPrompt, buildSummaryCorrection, SUMMARY_REQUEST_VERSION } from '../../domain/summaryPrompt.js';
import { haikuCacheWriteMultiplier, haikuInputUsdPerToken, haikuOutputUsdPerToken, ModelError, noAnswerReason } from '../../ports/haiku.js';
import { GemmaSummarizer, HaikuSummarizer, GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS,
  GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS, SUMMARY_MAX_TOKENS, type Summarizer, type SummarizeResult,
  type SummaryCorrection } from '../../ports/summarizer.js';
import { loadHeadlineItems } from '../../store/relevance.js';
import { listSummaryItems, listSummaryNeeds, saveSummaryResult,
  type StoryNeed, type SummaryCounts, type SummaryProgress } from '../../store/summary.js';
import { addActualCost, readLedger } from '../../store/spend.js';
import { queueHaikuCapAlert, recordSpendStats } from '../budgetAlerts.js';
import { withHaikuBudget } from '../haikuBudget.js';
import { productionHaikuOptions } from '../productionHaiku.js';
import { withinDeadline } from '../storySafety.js';
import { buildSummaryInput, isOptionalInputFailure } from '../summaryInput.js';
import type { RunContext } from '../runPipeline.js';

export interface SummarizeOptions { haiku?: Summarizer; fallback?: Summarizer; clock?: () => number }
type Model = 'haiku' | 'fallback';
type Mode = Model | 'links_only';
type Write = NonNullable<Parameters<typeof saveSummaryResult>[1]['write']>;
type SummaryItems = Awaited<ReturnType<typeof listSummaryItems>>['results'];
interface SummaryRequest {
  input: SummaryInput;
  kind: StoryNeed['kind'];
  correction?: SummaryCorrection;
}
interface SummaryRun {
  ctx: RunContext;
  ports: Record<Model, Summarizer | undefined>;
  progress: SummaryProgress;
  ledger: Ledger;
  haikuCapNoted: boolean;
  missingHeadlines: () => ReturnType<typeof loadHeadlineItems>;
  clock: () => number;
  deadline: number;
}
type Answer = { kind: 'written'; summary: Summary } | { kind: 'unusable'; reason: string };
type Outcome = Answer | { kind: 'unavailable'; called: boolean };
type ModelReply = { kind: 'answer'; result: SummarizeResult } | { kind: 'unavailable'; reason: string; costUsd?: number };
type StoryWork = { story: StoryNeed; policy: SummaryAttemptContext; request: SummaryRequest; called: boolean; counts: SummaryCounts };

export const SUMMARY_TIMEOUT_MS = 20_000;
/** Gemma on Workers AI took ~60 s in local measurement. */
export const FALLBACK_SUMMARY_TIMEOUT_MS = 75_000;
export const SUMMARY_STAGE_BUDGET_MS = 6 * 60_000;
const consecutiveNoAnswerLimit = 3;

export function isSummarizerUnavailable(error: unknown): boolean {
  return error instanceof ModelError || isOptionalInputFailure(error) || (error instanceof Error
    && (error.name === 'AiError' || error.name.startsWith('AiError_') || error.message === 'Summary deadline exceeded'));
}

function promptTokens({ input, kind, correction }: SummaryRequest): number {
  const prompt = buildPrompt(input, kind);
  const turns = correction ? correction.previousText + correction.instruction : '';
  // UTF-8 bytes bound input tokens, with room for message framing.
  return new TextEncoder().encode(prompt.system + prompt.user + turns).length + (correction ? 512 : 256);
}

function estimateHaikuCost(request: SummaryRequest): number {
  return promptTokens(request) * haikuInputUsdPerToken * haikuCacheWriteMultiplier + SUMMARY_MAX_TOKENS * haikuOutputUsdPerToken;
}

const minimumHaikuCosts = {
  find: estimateHaikuCost({ input: { items: [] }, kind: 'find' }),
  other: estimateHaikuCost({ input: { items: [] }, kind: 'other' }),
};

function estimateFallbackNeurons(request: SummaryRequest): number {
  return Math.max(GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, Math.ceil((promptTokens(request) * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS
    + SUMMARY_MAX_TOKENS * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS) / 1_000_000));
}

function emptyCounts(): SummaryCounts {
  const modes = () => ({ haiku: 0, fallback: 0, links_only: 0 });
  return { written: modes(), rejected: modes(), deferred: modes(), private: { written: 0, rejected: 0, deferred: 0 },
    corrections: { asked: 0, succeeded: 0 }, unusable: {}, stopped: 0 };
}

function count(counts: SummaryCounts, story: StoryNeed, outcome: 'written' | 'rejected' | 'deferred', mode: Mode): void {
  if (story.need === 'private') counts.private[outcome]++;
  else counts[outcome][mode]++;
}

function addCounts(total: SummaryCounts, counts: SummaryCounts): void {
  for (const outcome of ['written', 'rejected', 'deferred'] as const) {
    for (const mode of ['haiku', 'fallback', 'links_only'] as const) total[outcome][mode] += counts[outcome][mode];
    total.private[outcome] += counts.private[outcome];
  }
  for (const [reason, n] of Object.entries(counts.unusable)) total.unusable[reason] = (total.unusable[reason] ?? 0) + n;
  total.corrections.asked += counts.corrections.asked;
  total.corrections.succeeded += counts.corrections.succeeded;
  total.stopped += counts.stopped;
}

async function modelReply(run: SummaryRun, port: Summarizer, work: StoryWork, request: SummaryRequest): Promise<ModelReply> {
  const { input, kind, correction } = request;
  const limit = port.mode === 'haiku' ? SUMMARY_TIMEOUT_MS : FALLBACK_SUMMARY_TIMEOUT_MS;
  let timer: number | undefined;
  try {
    if (!work.called) run.progress.requested++;
    work.called = true;
    if (correction) work.counts.corrections.asked++;
    const result = await Promise.race([
      new Promise<undefined>(resolve => { timer = setTimeout(resolve, Math.min(limit, run.deadline - run.clock())); }),
      port.summarize(input, kind, correction),
    ]);
    return result ? { kind: 'answer', result } : { kind: 'unavailable', reason: 'Summary request timed out' };
  } catch (error) {
    if (!isSummarizerUnavailable(error)) throw error;
    const modelError = error instanceof ModelError ? error : undefined;
    const cause: unknown = modelError?.cause ?? error;
    const reason = modelError?.safeReason ?? noAnswerReason(error, port.mode === 'haiku' ? 'Haiku' : 'Workers AI')
      ?? (cause instanceof Error ? cause.constructor.name : 'Unknown error');
    return { kind: 'unavailable', reason, costUsd: modelError?.costUsd };
  } finally {
    clearTimeout(timer);
  }
}

function recordAvailability(run: SummaryRun, mode: Model, reply: ModelReply): void {
  if (reply.kind === 'answer') run.progress.noAnswers[mode] = 0;
  else {
    run.progress.noAnswers[mode]++;
    console.error('Summarizer unavailable', { runId: run.ctx.runId, mode, reason: reply.reason });
  }
}

async function requestHaiku(run: SummaryRun, port: Summarizer, work: StoryWork, request: SummaryRequest) {
  const attempt = await withHaikuBudget(run.ctx, estimateHaikuCost(request), async () => {
    if (run.clock() >= run.deadline) return { costUsd: 0 };
    const reply = await modelReply(run, port, work, request);
    recordAvailability(run, 'haiku', reply);
    return { reply, costUsd: reply.kind === 'answer' ? reply.result.costUsd : reply.costUsd };
  }, () => noteHaikuCap(run));
  if (attempt.status === 'capped') return undefined;
  recordUsage(run, 'haiku', attempt.accountedUsd);
  return attempt.response.reply;
}

async function noteHaikuCap(run: SummaryRun): Promise<void> {
  if (run.haikuCapNoted) return;
  await queueHaikuCapAlert(run.ctx);
  run.haikuCapNoted = true;
}

function recordUsage(run: SummaryRun, service: BudgetService, adjustment: number): void {
  const { ctx } = run;
  const period = periodFor(service, ctx.now);
  const cap = budgetCap(service, ctx.cfg);
  const previous = run.ledger.find(row => row.service === service && row.period === period);
  run.ledger = [...run.ledger.filter(row => row !== previous), { period, service, cap,
    spent: Number(((previous?.spent ?? 0) + adjustment).toFixed(12)), capAlerted: previous?.capAlerted ?? false }];
}

async function recordFallbackUsage(run: SummaryRun, adjustment: number): Promise<void> {
  const { ctx } = run;
  const service = 'workers_ai';
  await addActualCost(ctx.db, { period: periodFor(service, ctx.now), cap: budgetCap(service, ctx.cfg), service, cost: adjustment });
  recordUsage(run, service, adjustment);
}

async function requestFallback(run: SummaryRun, port: Summarizer, work: StoryWork): Promise<ModelReply | undefined> {
  const estimate = estimateFallbackNeurons(work.request);
  const { ctx } = run;
  if (!decide(run.ledger, { service: 'workers_ai', estimate, purpose: 'summary' }, ctx.cfg, ctx.now).allow) return undefined;
  await recordFallbackUsage(run, estimate);
  if (run.clock() >= run.deadline) {
    await recordFallbackUsage(run, -estimate);
    return undefined;
  }
  const reply = await modelReply(run, port, work, work.request);
  recordAvailability(run, 'fallback', reply);
  const actual = reply.kind === 'answer' ? reply.result.neurons ?? estimate : estimate;
  if (actual !== estimate) await recordFallbackUsage(run, actual - estimate);
  return reply;
}

function modelAvailable(run: SummaryRun, mode: Model): boolean {
  return !!run.ports[mode] && run.progress.noAnswers[mode] < consecutiveNoAnswerLimit && run.clock() < run.deadline;
}

function hasModelBudget(run: SummaryRun, mode: Model, kind: StoryNeed['kind']): boolean {
  const { ctx, ledger } = run;
  return mode === 'haiku'
    ? decide(ledger, { service: 'haiku', estimate: minimumHaikuCosts[kind] }, ctx.cfg, ctx.now).allow
    : decide(ledger, { service: 'workers_ai', estimate: GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, purpose: 'summary' }, ctx.cfg, ctx.now).allow;
}

async function requestModel(run: SummaryRun, work: StoryWork, mode: Model, request = work.request): Promise<ModelReply | undefined> {
  if (!modelAvailable(run, mode)) return undefined;
  if (mode === 'haiku' && !hasModelBudget(run, mode, request.kind)) {
    await noteHaikuCap(run);
    return undefined;
  }
  const port = run.ports[mode]!;
  return mode === 'haiku' ? requestHaiku(run, port, work, request) : requestFallback(run, port, work);
}

async function correctHaiku(run: SummaryRun, work: StoryWork, correction: SummaryCorrection, reason: string): Promise<Answer> {
  const { request } = work;
  const reply = await requestModel(run, work, 'haiku', { ...request, correction });
  if (reply?.kind !== 'answer') return { kind: 'unusable', reason };
  const { result } = reply;
  if (result.unusable) return { kind: 'unusable', reason: result.unusable };
  const checked = validateSummary(result.raw, request.input, request.kind);
  if (!checked.ok) return { kind: 'unusable', reason: result.invalidJson ? 'invalid_json' : checked.code };
  work.counts.corrections.succeeded++;
  return { kind: 'written', summary: checked.summary };
}

async function attemptSummary(run: SummaryRun, work: StoryWork, mode: Model): Promise<Outcome> {
  const reply = await requestModel(run, work, mode);
  if (reply?.kind !== 'answer') return { kind: 'unavailable', called: reply !== undefined };
  const { result } = reply;
  if (result.unusable) return { kind: 'unusable', reason: result.unusable };
  const checked = validateSummary(result.raw, work.request.input, work.story.kind);
  if (checked.ok) return { kind: 'written', summary: checked.summary };
  const reason = result.invalidJson ? 'invalid_json' : checked.code;
  const previousText = result.text ?? (typeof result.raw === 'string' ? result.raw : JSON.stringify(result.raw));
  if (mode !== 'haiku' || previousText === undefined) return { kind: 'unusable', reason };
  return correctHaiku(run, work, { previousText, instruction: buildSummaryCorrection(checked) }, reason);
}

function mayWriteLinksOnly(story: StoryNeed): boolean {
  return story.need === 'first' || story.need === 'rewrite' || story.need === 'upgrade';
}

function linksOnlyWrite(story: StoryNeed, items: Parameters<typeof linksOnly>[1], counts: SummaryCounts,
  options: { attempt?: StoryNeed['attempt']; input?: SummaryInput } = {}): Write | undefined {
  if (story.hasSummary || !mayWriteLinksOnly(story)) return undefined;
  const summary = linksOnly(options.input ?? { items: [] }, items);
  if (!summary) {
    counts.deferred.links_only++;
    return undefined;
  }
  counts.written.links_only++;
  return { attempt: options.attempt ?? story.attempt, output: { mode: 'links_only',
    summary: { ...summary, headline: story.headline?.trim() || summary.headline } } };
}

function answered(run: SummaryRun, work: StoryWork, reply: { mode: Model; outcome: Answer }, items: SummaryItems): Write {
  const { story, policy, counts } = work;
  const { mode, outcome } = reply;
  if (outcome.kind === 'written') {
    count(counts, story, 'written', mode);
    return { attempt: nextSummaryAttemptState(story.attempt, policy, `${mode}_written`), output: { mode, summary: outcome.summary } };
  }
  const { reason } = outcome;
  count(counts, story, 'rejected', mode);
  counts.unusable[reason] = (counts.unusable[reason] ?? 0) + 1;
  console.error('Unusable summary', { runId: run.ctx.runId, mode, reason });
  const attempt = nextSummaryAttemptState(story.attempt, policy, `${mode}_unusable`);
  if (story.headline?.trim()) return { attempt };
  return linksOnlyWrite(story, items, counts, { attempt, input: work.request.input }) ?? { attempt };
}

async function summarizeStory(run: SummaryRun, work: StoryWork, mode: Model, items: SummaryItems): Promise<Write | undefined> {
  const outcome = await attemptSummary(run, work, mode);
  if (outcome.kind !== 'unavailable') return answered(run, work, { mode, outcome }, items);
  if (mode === 'haiku' && chooseSummaryAttempt(work.story.attempt, work.policy, 'unavailable') === 'fallback') {
    if (outcome.called) count(work.counts, work.story, 'deferred', mode);
    return summarizeStory(run, work, 'fallback', items);
  }
  const { story, counts } = work;
  count(counts, story, 'deferred', mode);
  if (story.headline?.trim() && (story.hasSummary || story.summaryMode === 'links_only' || story.need === 'upgrade')) return undefined;
  return linksOnlyWrite(story, items, counts, { input: work.request.input });
}

function attemptPolicy(story: StoryNeed): SummaryAttemptContext {
  const need = story.need === 'private' || story.need === 'upgrade' ? story.need : 'summary';
  return { need, sources: story.sources, version: SUMMARY_REQUEST_VERSION };
}

async function save(run: SummaryRun, story: StoryNeed, write?: Write): Promise<void> {
  const { ctx, progress } = run;
  progress.handled.push(story.storyId);
  await saveSummaryResult(ctx, { story, write, progress, limits: { ...ctx.cfg.publish, newsMark: ctx.cfg.relevance.newsMark } });
}

async function finishWithoutModel(run: SummaryRun, story: StoryNeed, mode: Model | 'stop', counts: SummaryCounts): Promise<Write | undefined> {
  if (mode === 'stop') counts.stopped++;
  else count(counts, story, 'deferred', mode);
  if (story.headline?.trim() || !mayWriteLinksOnly(story)) return undefined;
  const items = await run.missingHeadlines();
  return linksOnlyWrite(story, items.get(story.storyId) ?? [], counts);
}

async function prepareRequest(run: SummaryRun, story: StoryNeed, items: SummaryItems): Promise<SummaryRequest> {
  const { ctx } = run;
  const built = await withinDeadline(run, () => buildSummaryInput({ items }, ctx.http,
    { githubToken: ctx.env.GITHUB_TOKEN, hfToken: ctx.env.HF_TOKEN }), Infinity);
  return { input: built?.input ?? { items: [] }, kind: story.kind };
}

function canRequest(run: SummaryRun, story: StoryNeed, policy: SummaryAttemptContext, mode: Model): boolean {
  if (run.progress.requested >= run.ctx.cfg.summary.maxPerRun) return false;
  if (modelAvailable(run, mode) && hasModelBudget(run, mode, story.kind)) return true;
  return mode === 'haiku' && modelAvailable(run, 'fallback') && hasModelBudget(run, 'fallback', story.kind) &&
    chooseSummaryAttempt(story.attempt, policy, 'unavailable') === 'fallback';
}

async function processNeed(run: SummaryRun, story: StoryNeed, deferred: SummaryCounts): Promise<void> {
  const policy = attemptPolicy(story);
  const mode = chooseSummaryAttempt(story.attempt, policy);
  if (mode === 'haiku' && !hasModelBudget(run, mode, story.kind)) await noteHaikuCap(run);
  const counts = emptyCounts();
  if (mode === 'stop' || !canRequest(run, story, policy, mode)) {
    const write = await finishWithoutModel(run, story, mode, counts);
    addCounts(write ? run.progress.counts : deferred, counts);
    if (write) await save(run, story, write);
    return;
  }
  const { results } = await listSummaryItems(run.ctx.db, story.storyId);
  const request = await prepareRequest(run, story, results);
  const work: StoryWork = { story, policy, request, called: false, counts };
  const write = await summarizeStory(run, work, mode, results);
  addCounts(work.called || write ? run.progress.counts : deferred, counts);
  if (work.called || write) await save(run, story, write);
}

function countExisting(run: SummaryRun, stories: readonly StoryNeed[]): Set<string> {
  const handled = new Set(run.progress.handled);
  for (const story of stories) {
    if (handled.has(story.storyId) || !story.alreadySummarized) continue;
    count(run.progress.counts, story, story.summaryMode === 'none' ? 'rejected' : 'written',
      story.summaryMode === 'none' ? 'haiku' : story.summaryMode);
    handled.add(story.storyId);
    run.progress.handled.push(story.storyId);
    run.progress.requested++;
  }
  return handled;
}

export async function summarizeStage(ctx: RunContext, options: SummarizeOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + SUMMARY_STAGE_BUDGET_MS;
  const { results: stories, checkpoint: saved } = await listSummaryNeeds(ctx.db, ctx.runId, ctx.stats.summaryNeeds ?? []);
  if (saved?.selected != null) ctx.stats.selected = saved.selected;
  if (saved?.storiesPublished != null) ctx.stats.storiesPublished = saved.storiesPublished;
  const progress = (saved?.summaryProgress as SummaryProgress | undefined) ??
    { counts: emptyCounts(), handled: [], requested: 0, noAnswers: { haiku: 0, fallback: 0 } };
  const haiku = productionHaikuOptions(ctx);
  const ports = { haiku: options.haiku ?? (haiku && new HaikuSummarizer(haiku)), fallback: options.fallback ?? new GemmaSummarizer(ctx.env.AI) };
  const ledger = await readLedger(ctx.db, periodFor('haiku', ctx.now), periodFor('workers_ai', ctx.now));
  let headlines: ReturnType<typeof loadHeadlineItems> | undefined;
  const missingHeadlines = () => headlines ??= loadHeadlineItems(ctx.db,
    stories.filter(story => !story.headline?.trim() && mayWriteLinksOnly(story)).map(story => story.storyId));
  const haikuCapNoted = ledger.some(row => row.service === 'haiku' && row.capAlerted);
  const run: SummaryRun = { ctx, ports, progress, ledger, clock, deadline, missingHeadlines, haikuCapNoted };
  const handled = countExisting(run, stories);
  const deferred = emptyCounts();
  for (const story of stories) {
    if (handled.has(story.storyId)) continue;
    handled.add(story.storyId);
    await processNeed(run, story, deferred);
  }
  addCounts(progress.counts, deferred);
  await recordSpendStats(ctx);
  ctx.stats.summaries = progress.counts;
}
