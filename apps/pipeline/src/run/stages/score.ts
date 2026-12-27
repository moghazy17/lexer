import { decidePublication } from '../../domain/publication.js';
import { buildRelevancePrompt, RELEVANCE_PROMPT_VERSION } from '../../domain/relevancePrompt.js';
import { decideFromReply, decideFromStored, type RelevanceDecision, type Reply } from '../../domain/relevanceVerdict.js';
import { ModelError } from '../../ports/haiku.js';
import { estimateRelevanceCost, HaikuRelevanceJudge, type RelevanceJudge } from '../../ports/relevanceJudge.js';
import { checkpointRelevanceProgress, finishRelevance, loadRelevanceCandidates, saveRelevanceVerdict,
  type RelevanceCandidate, type RelevancePublication } from '../../store/relevance.js';
import { readMatchCheckpoint, RUN_STAGES, type RunStats } from '../../store/runs.js';
import { withHaikuBudget } from '../haikuBudget.js';
import { productionHaikuOptions } from '../productionHaiku.js';
import type { RunContext } from '../runPipeline.js';

export interface ScoreOptions { judge?: RelevanceJudge; clock?: () => number }

const CALL_TIMEOUT_MS = 20_000;
const STAGE_BUDGET_MS = 120_000;
const PARALLEL_CHECKS = 4;
const hold = { kind: 'hold' } as const;
type Prompt = Parameters<RelevanceJudge['judge']>[0];
type JudgeAttempt = { reply: Reply | undefined; costUsd?: number };
type Unanswered = 'no_answer' | 'cap';
type Progress = {
  unanswered: { storyId: string; kind: Unanswered }[];
  unsavedAnswers: number;
};
interface CheckRun {
  judge: RelevanceJudge | undefined;
  clock: () => number;
  deadline: number;
  progress: Progress;
  savedAnswers: number;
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

async function ask(ctx: RunContext, { candidate, prompt }: PendingCheck, run: CheckRun): Promise<RelevanceDecision> {
  const { judge, progress } = run;
  const { storyId, verdict, relevant } = candidate;
  let reply: Reply | undefined = judge ? undefined : { kind: 'no_answer' };
  let decision: RelevanceDecision = hold;
  try {
    if (judge) {
      const attempt = await withHaikuBudget(ctx, estimateRelevanceCost(prompt), async () => {
        const response = await callJudge(judge, prompt, run);
        reply = response.reply;
        return response;
      });
      if (attempt.status === 'capped') reply = { kind: 'cap' };
    }
  } finally {
    // A reply survives a failed cost correction. The ledger still holds its reservation.
    if (reply) {
      const result = decideFromReply(reply, verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg);
      decision = result.decision;
      if (reply.kind === 'no_answer' || reply.kind === 'cap') {
        progress.unanswered.push({ storyId, kind: reply.kind });
      } else {
        progress.unsavedAnswers++;
        await saveRelevanceVerdict(ctx.db, storyId, ctx.now, result.next);
        progress.unsavedAnswers--;
        run.savedAnswers++;
      }
    }
  }
  return decision;
}

async function checkPending(ctx: RunContext, pending: PendingCheck[], run: CheckRun, decisions: Map<string, RelevanceDecision>): Promise<void> {
  for (let index = 0; index < pending.length && run.clock() < run.deadline; index += PARALLEL_CHECKS) {
    const wave = pending.slice(index, index + PARALLEL_CHECKS);
    const before = run.progress.unanswered.length;
    const settled = await Promise.allSettled(wave.map(async check => {
      decisions.set(check.candidate.storyId, await ask(ctx, check, run));
    }));
    const failure = settled.find(result => result.status === 'rejected');
    if (failure || before !== run.progress.unanswered.length) {
      ctx.stats.relevanceProgress = { ...run.progress };
      if (run.judge) await checkpointRelevanceProgress(ctx.db, ctx.runId, ctx.stats.relevanceProgress);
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

export async function scoreStage(context: RunContext, options: ScoreOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + STAGE_BUDGET_MS;
  const checkpoint = await readMatchCheckpoint(context.db, context.runId);
  const saved = checkpoint ? JSON.parse(checkpoint.stats) as RunStats : {};
  if (checkpoint?.stage && RUN_STAGES.slice(RUN_STAGES.indexOf('scored')).some(stage => stage === checkpoint.stage)) {
    Object.assign(context.stats, saved);
    return;
  }
  const start = checkpoint?.started_at ?? context.now;
  const ctx = { ...context, now: start };
  const { candidates, savedAnswers } = await loadRelevanceCandidates(ctx.db, ctx.stats.candidates ?? saved.candidates ?? [], start);
  const progress = (saved.relevanceProgress as Progress | undefined) ?? { unanswered: [], unsavedAnswers: 0 };
  const haiku = productionHaikuOptions(ctx);
  const run: CheckRun = { clock, deadline, progress, savedAnswers, judge: options.judge ?? (haiku && new HaikuRelevanceJudge(haiku)) };
  const unanswered = new Map(progress.unanswered.map(({ storyId, kind }) => [storyId, kind]));
  const decisions = new Map<string, RelevanceDecision>();
  const pending: PendingCheck[] = [];
  for (const candidate of candidates) {
    const { storyId, verdict, relevant, items, answered } = candidate;
    const decision = decideFromStored(verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg);
    const prompt = buildRelevancePrompt(items);
    if (!prompt) continue;
    if (decision.kind !== 'ask') decisions.set(storyId, decision);
    else if (!answered) {
      const kind = unanswered.get(storyId);
      if (kind) decisions.set(storyId, decideFromReply({ kind }, verdict, RELEVANCE_PROMPT_VERSION, relevant, ctx.cfg).decision);
      else pending.push({ candidate, prompt });
    }
  }
  const remaining = Math.max(0, ctx.cfg.relevance.maxChecksPerRun - run.savedAnswers - progress.unsavedAnswers - progress.unanswered.length);
  await checkPending(ctx, pending.slice(0, remaining), run, decisions);
  const answered = run.savedAnswers + progress.unsavedAnswers;
  const asked = answered + progress.unanswered.filter(({ kind }) => kind === 'no_answer').length;
  await finishRelevance(ctx, reportDecisions(ctx, candidates, decisions, asked, answered));
}
