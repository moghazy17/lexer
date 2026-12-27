import { periodFor } from '../../domain/budget.js';
import { decidePublication } from '../../domain/publication.js';
import { buildRelevancePrompt, RELEVANCE_PROMPT_VERSION } from '../../domain/relevancePrompt.js';
import { decideFromReply, decideFromStored, type RelevanceDecision, type Reply } from '../../domain/relevanceVerdict.js';
import { ModelError } from '../../ports/haiku.js';
import { estimateRelevanceCost, HaikuRelevanceJudge, type RelevanceJudge } from '../../ports/relevanceJudge.js';
import { checkpointRelevanceProgress, finishRelevance, loadRelevanceCandidates, saveRelevanceVerdict,
  type RelevanceCandidate, type RelevanceProgress, type RelevancePublication, type RelevanceStats } from '../../store/relevance.js';
import { readMatchCheckpoint, RUN_STAGES } from '../../store/runs.js';
import { queueHaikuCapAlert } from '../budgetAlerts.js';
import { withHaikuBudget } from '../haikuBudget.js';
import { productionHaikuOptions } from '../productionHaiku.js';
import type { RunContext } from '../runPipeline.js';

export interface ScoreOptions { judge?: RelevanceJudge; clock?: () => number }

const CALL_TIMEOUT_MS = 20_000;
const STAGE_BUDGET_MS = 120_000;
const PARALLEL_CHECKS = 4;
type Prompt = Parameters<RelevanceJudge['judge']>[0];
type JudgeAttempt = { reply: Reply | undefined; costUsd?: number };
interface CheckRun {
  judge: RelevanceJudge | undefined;
  clock: () => number;
  deadline: number;
  startedAt: number;
  period: string;
  progress: RelevanceProgress;
  savedVerdictCount: number;
  capCheckpoint?: Promise<void>;
}
interface PendingCheck { candidate: RelevanceCandidate; prompt: Prompt }

async function callJudge(judge: RelevanceJudge, prompt: Prompt, { clock, deadline: stageDeadline }: CheckRun): Promise<JudgeAttempt> {
  const started = clock();
  const deadline = Math.min(started + CALL_TIMEOUT_MS, stageDeadline);
  if (started >= deadline) return { reply: undefined, costUsd: 0 };
  const noAnswer = { reply: { kind: 'no_answer' } } as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      new Promise<typeof noAnswer>(resolve => { timer = setTimeout(() => resolve(noAnswer), deadline - started); }),
      judge.judge(prompt),
    ]);
    if (clock() < deadline && result !== noAnswer) return result;
    console.error('Relevance check', { kind: 'no_answer', reason: 'Haiku missed the deadline' });
    return noAnswer;
  } catch (error) {
    // A model failure holds the Story; anything else is a bug and must fail the run.
    if (!(error instanceof ModelError)) throw error;
    return { ...noAnswer, costUsd: error.costUsd };
  } finally {
    clearTimeout(timer);
  }
}

function recordCap(ctx: RunContext, run: CheckRun): Promise<void> {
  run.progress.capPeriod = run.period;
  ctx.stats.relevanceProgress = run.progress;
  return run.capCheckpoint ??= checkpointRelevanceProgress(ctx.db, ctx.runId, run.progress)
    .then(() => queueHaikuCapAlert(ctx));
}

async function ask(ctx: RunContext, { candidate, prompt }: PendingCheck, run: CheckRun): Promise<RelevanceDecision | undefined> {
  const { judge, progress } = run;
  const { storyId, verdict, relevant } = candidate;
  let response: JudgeAttempt | undefined = judge ? undefined : { reply: { kind: 'no_answer' } };
  let decision: RelevanceDecision | undefined;
  try {
    if (judge) {
      await withHaikuBudget(ctx, estimateRelevanceCost(prompt), async () => {
        response = await callJudge(judge, prompt, run);
        return response;
      }, () => recordCap(ctx, run));
    }
  } finally {
    // A reply survives a failed cost correction. The ledger still holds its reservation.
    const reply = response?.reply;
    if (reply) {
      const result = decideFromReply(reply, verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg);
      decision = result.decision;
      if (reply.kind === 'no_answer') {
        progress.noAnswerStoryIds.push(storyId);
      } else if (reply.kind !== 'cap') {
        progress.repliesWithoutVerdicts++;
        await saveRelevanceVerdict(ctx.db, storyId, run.startedAt, result.next);
        progress.repliesWithoutVerdicts--;
        run.savedVerdictCount++;
      }
    }
  }
  return decision;
}

async function checkPending(ctx: RunContext, pending: PendingCheck[], run: CheckRun, decisions: Map<string, RelevanceDecision>): Promise<void> {
  for (let index = 0; index < pending.length && run.clock() < run.deadline && run.progress.capPeriod !== run.period; index += PARALLEL_CHECKS) {
    const wave = pending.slice(index, index + PARALLEL_CHECKS);
    const before = run.progress.noAnswerStoryIds.length;
    const settled = await Promise.allSettled(wave.map(async check => {
      const decision = await ask(ctx, check, run);
      if (decision) decisions.set(check.candidate.storyId, decision);
    }));
    const failure = settled.find(result => result.status === 'rejected');
    if (failure || before !== run.progress.noAnswerStoryIds.length) {
      ctx.stats.relevanceProgress = { ...run.progress };
      if (run.judge) await checkpointRelevanceProgress(ctx.db, ctx.runId, run.progress);
    }
    if (failure) throw failure.reason;
  }
}

function reportDecisions(ctx: RunContext, candidates: readonly RelevanceCandidate[], decisions: ReadonlyMap<string, RelevanceDecision>,
  asked: number, answered: number): RelevancePublication[] {
  const counts = { asked, answered, passed: 0, failed: 0, held: 0, free: 0 };
  const publications: RelevancePublication[] = [];
  for (const candidate of candidates) {
    const decision = decisions.get(candidate.storyId);
    if (decision?.kind !== 'decided') {
      counts.held++;
      continue;
    }
    if (decision.by === 'free') counts.free++;
    else if (decision.pass) counts.passed++;
    else counts.failed++;
    const publication = decidePublication({ ...candidate, relevant: decision.pass, published: false, hidden: false, pinned: false,
      active: true, summaryMode: 'none', sourcesAtSummary: [], sourcesNow: [] }, ctx.cfg);
    if (publication.publishNow) publications.push({ storyId: candidate.storyId, by: decision.by });
  }
  ctx.stats.relevance = counts;
  return publications;
}

export async function scoreStage(ctx: RunContext, options: ScoreOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + STAGE_BUDGET_MS;
  const checkpoint = await readMatchCheckpoint(ctx.db, ctx.runId);
  const saved: RelevanceStats = checkpoint ? JSON.parse(checkpoint.stats) : {};
  if (checkpoint?.stage && RUN_STAGES.slice(RUN_STAGES.indexOf('scored')).some(stage => stage === checkpoint.stage)) {
    Object.assign(ctx.stats, saved);
    return;
  }
  const startedAt = checkpoint?.started_at ?? ctx.now;
  const { candidates, savedVerdictCount } = await loadRelevanceCandidates(ctx.db, saved.candidates ?? [], startedAt);
  const progress = saved.relevanceProgress ?? { noAnswerStoryIds: [], repliesWithoutVerdicts: 0 };
  const haiku = productionHaikuOptions(ctx);
  const run: CheckRun = { clock, deadline, startedAt, period: periodFor('haiku', ctx.now), progress, savedVerdictCount,
    judge: options.judge ?? (haiku && new HaikuRelevanceJudge(haiku)) };
  const alreadyAskedWithoutAnswer = new Set(progress.noAnswerStoryIds);
  const decisions = new Map<string, RelevanceDecision>();
  const pending: PendingCheck[] = [];
  for (const candidate of candidates) {
    const { storyId, verdict, relevant, items, savedThisRun } = candidate;
    const decision = decideFromStored(verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg);
    const prompt = buildRelevancePrompt(items);
    if (!prompt) continue;
    if (decision.kind !== 'ask') decisions.set(storyId, decision);
    else if (!savedThisRun && !alreadyAskedWithoutAnswer.has(storyId)) pending.push({ candidate, prompt });
  }
  const limit = ctx.cfg.relevance.maxChecksPerRun;
  const previousAsks = savedVerdictCount + progress.repliesWithoutVerdicts + alreadyAskedWithoutAnswer.size;
  const remaining = Math.max(0, limit - previousAsks);
  if (limit > 0 && progress.capPeriod === run.period) await queueHaikuCapAlert(ctx);
  await checkPending(ctx, pending.slice(0, remaining), run, decisions);
  if (limit > 0 && progress.capPeriod === run.period) {
    for (const { candidate: { storyId, verdict, relevant } } of pending) {
      if (!decisions.has(storyId)) {
        decisions.set(storyId, decideFromReply({ kind: 'cap' }, verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg).decision);
      }
    }
  }
  const answered = run.savedVerdictCount + progress.repliesWithoutVerdicts;
  const asked = answered + progress.noAnswerStoryIds.length;
  await finishRelevance({ ...ctx, now: startedAt }, reportDecisions(ctx, candidates, decisions, asked, answered));
}
