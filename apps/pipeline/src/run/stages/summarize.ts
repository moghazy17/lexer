import { SummaryDeadlineError } from '../errors.js';
import { knownSecrets } from '../secrets.js';
import { budgetCap, chooseSummarizer, decide, periodFor, type Ledger, type BudgetService } from '../../domain/budget.js';
import { linksOnly, validateSummary, type SummaryInput, type Summary } from '../../domain/summary.js';
import { buildPrompt } from '../../domain/summaryPrompt.js';
import { redactSecrets } from '../../domain/redact.js';
import { GemmaSummarizer, HaikuSummarizer, ModelError, GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS,
  GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS, type Summarizer, type SummarizeResult } from '../../ports/summarizer.js';
import { listSummaryItems, listSummaryNeeds, saveSummary, recordSummaryFailure, type StoryNeed } from '../../store/summary.js';
import { addActualCost, readLedger, reconcilePaidCost, reservePaidCost } from '../../store/spend.js';
import { queueCapAlert, recordSpendStats } from '../budgetAlerts.js';
import { buildSummaryInput } from '../summaryInput.js';
import { isOptionalInputFailure } from '../summaryInput.js';
import type { RunContext } from '../runPipeline.js';

export interface SummarizeOptions { haiku?: Summarizer; fallback?: Summarizer; clock?: () => number }
type Mode = 'haiku' | 'fallback' | 'links_only';
interface PreparedStory extends StoryNeed { input: SummaryInput; sources: string[] }
type Counts = Record<'written' | 'rejected' | 'deferred', Record<Mode, number>>;
export const SUMMARY_TIMEOUT_MS = 20_000;
export const SUMMARY_FAILURES_BEFORE_FALLBACK = 2;
/** Gemma on Workers AI took ~60 s for one summary in local measurement, so it gets a longer deadline than Haiku. */
export const FALLBACK_SUMMARY_TIMEOUT_MS = 75_000;
/** Wall-clock share of the 15-minute run the summarize stage may use; the rest of the needs wait for the next run. */
export const SUMMARY_STAGE_BUDGET_MS = 6 * 60_000;
const maxOutputTokens = 1024;
const haikuInputUsdPerMillion = 0.10;
const haikuOutputUsdPerMillion = 0.50;
const haikuCacheWriteMultiplier = 1.25;

export function isSummarizerUnavailable(error: unknown): boolean {
  return error instanceof ModelError || isOptionalInputFailure(error) || (error instanceof Error
    && !(error instanceof TypeError) && !(error instanceof RangeError)
    && (error.name === 'AiError' || error.name.startsWith('AiError_') || error instanceof SummaryDeadlineError || error.message === 'Summary deadline exceeded'));
}

function promptTokens(input: SummaryInput): number {
  const prompt = buildPrompt(input);
  // UTF-8 bytes bound token count even for non-English input; include framing overhead.
  return new TextEncoder().encode(prompt.system + prompt.user).length + 256;
}

export function estimateHaikuCost(input: SummaryInput): number {
  return promptTokens(input) * (haikuInputUsdPerMillion / 1_000_000) * haikuCacheWriteMultiplier + maxOutputTokens * (haikuOutputUsdPerMillion / 1_000_000);
}

function estimateFallbackNeurons(input: SummaryInput): number {
  return Math.max(GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_CALL, Math.ceil((promptTokens(input) * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_INPUT_TOKENS
    + maxOutputTokens * GEMMA_4_26B_A4B_ESTIMATED_NEURONS_PER_MILLION_OUTPUT_TOKENS) / 1_000_000));
}

function productionHaiku(ctx: RunContext): Summarizer | undefined {
  if (ctx.env.ANTHROPIC_VIA_GATEWAY !== '1' || !ctx.env.ANTHROPIC_API_KEY) return undefined;
  return new HaikuSummarizer({ account: ctx.env.AI_GATEWAY_ACCOUNT, gatewayId: ctx.env.AI_GATEWAY_ID,
    apiKey: ctx.env.ANTHROPIC_API_KEY, gatewayToken: ctx.env.AI_GATEWAY_TOKEN,
    fetch: (input, init) => ctx.http.fetchOnce(input instanceof Request ? input.url : String(input), init) });
}

async function callSummarizer(ctx: RunContext, summarizer: Summarizer, input: SummaryInput): Promise<SummarizeResult | ModelError | 'invalid_json' | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([summarizer.summarize(input), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new SummaryDeadlineError('Summary deadline exceeded')), summarizer.mode === 'haiku' ? SUMMARY_TIMEOUT_MS : FALLBACK_SUMMARY_TIMEOUT_MS);
    })]);
  } catch (error) {
    if (error instanceof SyntaxError) return 'invalid_json';
    if (!isSummarizerUnavailable(error)) throw error;
    // Model failures degrade this Story; storage failures outside this boundary still fail the run.
    const reason = redactSecrets(error instanceof Error ? `${error.name}: ${error.message}` : String(error), knownSecrets(ctx.env));
    console.error('Summarizer unavailable', { runId: ctx.runId, mode: summarizer.mode, error: reason });
    return error instanceof ModelError ? error : undefined;
  } finally { clearTimeout(timer); }
}

// summarized_at is the time of the last summary attempt, so a resumed run can skip Stories it already handled.
async function writeSummary(ctx: RunContext, story: PreparedStory, mode: Mode, summary: Summary): Promise<void> {
  await saveSummary(ctx.db, { storyId: story.storyId, sources: story.sources, now: ctx.now, mode, summary });
}

async function prepareStory(ctx: RunContext, story: StoryNeed): Promise<PreparedStory> {
  const items = await listSummaryItems(ctx.db, story.storyId);
  const { input } = await buildSummaryInput({ items: items.results }, ctx.http, { githubToken: ctx.env.GITHUB_TOKEN, hfToken: ctx.env.HF_TOKEN });
  return { ...story, input, sources: [...new Set(items.results.flatMap(item => item.sourceIdentity ? [item.sourceIdentity] : []))].sort() };
}

interface SummaryRun { options: SummarizeOptions; counts: Counts; ledger: Ledger; clock: () => number; deadline: number }

function updateUsage(run: SummaryRun, call: { period: string; service: BudgetService; cap: number }, adjustment: number): void {
  const { period, service, cap } = call;
  const previous = run.ledger.find(row => row.service === service && row.period === period);
  run.ledger = [...run.ledger.filter(row => row !== previous), { period, service, cap,
    spent: Number(((previous?.spent ?? 0) + adjustment).toFixed(12)), capAlerted: previous?.capAlerted ?? false }];
}

async function recordFallbackUsage(ctx: RunContext, run: SummaryRun, cost: number): Promise<void> {
  const service = 'workers_ai';
  const period = periodFor(service, ctx.now);
  const cap = budgetCap(service, ctx.cfg);
  await addActualCost(ctx.db, { period, cap, service, cost });
  updateUsage(run, { period, service, cap }, cost);
}

async function noteHaikuCap(ctx: RunContext, run: SummaryRun): Promise<void> {
  const service = 'haiku';
  const previous = run.ledger.find(row => row.service === service);
  if (previous?.capAlerted) return;
  await queueCapAlert(ctx, service);
  run.ledger = [...run.ledger.filter(row => row !== previous), { period: periodFor(service, ctx.now), service,
    spent: previous?.spent ?? 0, cap: ctx.cfg.budget.haikuUsd, capAlerted: true }];
}

async function callHaiku(ctx: RunContext, run: SummaryRun, input: SummaryInput): ReturnType<typeof callSummarizer> {
  const service = 'haiku';
  const period = periodFor(service, ctx.now);
  const cap = ctx.cfg.budget.haikuUsd;
  const estimate = estimateHaikuCost(input);
  if (!await reservePaidCost(ctx.db, { period, service, cap, estimate })) {
    await noteHaikuCap(ctx, run);
    return undefined;
  }
  updateUsage(run, { period, service, cap }, estimate);
  const response = await callSummarizer(ctx, run.options.haiku!, input);
  const actual = response === 'invalid_json' ? undefined : response?.costUsd;
  if (actual !== undefined) {
    const adjustment = actual - estimate;
    await reconcilePaidCost(ctx.db, { period, service, cap, adjustment });
    updateUsage(run, { period, service, cap }, adjustment);
  }
  return response;
}

async function summaryMode(ctx: RunContext, run: SummaryRun, input: SummaryInput): Promise<Mode> {
  const { ledger, options } = run;
  const estimate = estimateHaikuCost(input);
  const haikuDecision = decide(ledger, { service: 'haiku', estimate }, ctx.cfg, ctx.now);
  if (haikuDecision.capReachedNow) await noteHaikuCap(ctx, run);
  const fallbackAllowed = decide(ledger, { service: 'workers_ai', estimate: estimateFallbackNeurons(input), purpose: 'summary' }, ctx.cfg, ctx.now).allow;
  // An unavailable Haiku uses the same policy decision as an unaffordable call, without a cap alert.
  return chooseSummarizer(run.ledger, options.haiku ? estimate : Infinity, fallbackAllowed, ctx.cfg, ctx.now);
}

async function attemptSummary(ctx: RunContext, story: PreparedStory, mode: 'haiku' | 'fallback', run: SummaryRun): Promise<'written' | 'rejected' | 'unavailable'> {
  const response = mode === 'haiku' ? await callHaiku(ctx, run, story.input)
    : await callSummarizer(ctx, run.options.fallback!, story.input);
  if (!response || response instanceof ModelError) { run.counts.deferred[mode]++; return 'unavailable'; }
  if (mode === 'fallback' && response !== 'invalid_json') {
    await recordFallbackUsage(ctx, run, response.neurons ?? estimateFallbackNeurons(story.input));
  }
  const validated = validateSummary(response === 'invalid_json' ? null : response.raw, story.input);
  if (!validated.ok) {
    if (mode === 'haiku') await recordSummaryFailure(ctx.db, ctx.now, story.storyId);
    run.counts.rejected[mode]++; return 'rejected';
  }
  await writeSummary(ctx, story, mode, validated.summary); run.counts.written[mode]++; return 'written';
}

async function summarizeStory(ctx: RunContext, story: PreparedStory, run: SummaryRun, mode: Mode): Promise<void> {
  if (mode === 'haiku') {
    const outcome = await attemptSummary(ctx, story, mode, run);
    if (outcome === 'rejected') {
      if (!story.headline) { await writeSummary(ctx, story, 'links_only', linksOnly(story.input)); run.counts.written.links_only++; }
      return;
    }
    if (outcome === 'written' || story.need === 'upgrade') return;
    const fallbackAllowed = decide(run.ledger, { service: 'workers_ai', estimate: estimateFallbackNeurons(story.input), purpose: 'summary' }, ctx.cfg, ctx.now).allow;
    mode = fallbackAllowed ? 'fallback' : 'links_only';
  }
  if (mode === 'fallback' && await attemptSummary(ctx, story, mode, run) === 'written') return;
  if (story.summary !== null) return;
  await writeSummary(ctx, story, 'links_only', linksOnly(story.input)); run.counts.written.links_only++;
}

async function summarizeNeeds(ctx: RunContext, stories: readonly StoryNeed[], run: SummaryRun): Promise<void> {
  let requested = 0;
  for (const story of stories) {
    // Handled before a crash in this run: counts toward the per-run limit, no second model call.
    if (story.alreadySummarized) {
      if (story.summaryMode === 'none') run.counts.rejected.haiku++; else run.counts.written[story.summaryMode]++;
      requested++;
      continue;
    }
    if (requested >= ctx.cfg.summary.maxPerRun || run.clock() >= run.deadline) {
      const mode = story.need === 'upgrade' ? 'haiku' : chooseSummarizer(run.ledger,
        run.options.haiku ? estimateHaikuCost({ items: [] }) : Infinity, true, ctx.cfg, ctx.now);
      run.counts.deferred[mode]++; continue;
    }
    const prepared = await prepareStory(ctx, story);
    let mode = await summaryMode(ctx, run, prepared.input);
    if (story.summaryFailures >= SUMMARY_FAILURES_BEFORE_FALLBACK && mode === 'haiku') {
      mode = decide(run.ledger, { service: 'workers_ai', estimate: estimateFallbackNeurons(prepared.input), purpose: 'summary' }, ctx.cfg, ctx.now).allow ? 'fallback' : 'links_only';
    }
    if (story.need === 'upgrade' && mode !== 'haiku') { run.counts.deferred.haiku++; continue; }
    await summarizeStory(ctx, prepared, run, mode);
    requested++;
  }
}

export async function summarizeStage(ctx: RunContext, options: SummarizeOptions = {}): Promise<void> {
  const stories = await listSummaryNeeds(ctx.db, ctx.runId, ctx.stats.summaryNeeds ?? []);
  const counts: Counts = { written: { haiku: 0, fallback: 0, links_only: 0 }, rejected: { haiku: 0, fallback: 0, links_only: 0 }, deferred: { haiku: 0, fallback: 0, links_only: 0 } };
  const ports = { haiku: options.haiku ?? productionHaiku(ctx), fallback: options.fallback ?? new GemmaSummarizer(ctx.env.AI) };
  const clock = options.clock ?? Date.now;
  const ledger = await readLedger(ctx.db, periodFor('haiku', ctx.now), periodFor('workers_ai', ctx.now));
  const run: SummaryRun = { options: ports, counts, clock, deadline: clock() + SUMMARY_STAGE_BUDGET_MS, ledger };
  await summarizeNeeds(ctx, stories.results, run);
  ctx.stats.summaries = counts;
  await recordSpendStats(ctx);
}
