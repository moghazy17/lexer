import { decide, periodFor } from '../../domain/budget.js';
import { buildRelevancePrompt, RELEVANCE_PROMPT_VERSION } from '../../domain/relevancePrompt.js';
import { decideFromReply, decideFromStored, type Reply } from '../../domain/relevanceVerdict.js';
import { unpublishedSafetyDue, passesSafety } from '../../domain/safety.js';
import { runsLeftToday, selectStories } from '../../domain/selection.js';
import { linksOnlyHeadline } from '../../domain/summary.js';
import { ModelError } from '../../ports/haiku.js';
import { estimateRelevanceCost, HaikuRelevanceJudge, type RelevanceJudge } from '../../ports/relevanceJudge.js';
import { readRepoFacts } from '../../ports/repoFacts.js';
import {
  checkpointRelevanceProgress, finishRelevance, loadCheckItems, loadHeadlineItems, loadScoreCheckpoint,
  loadSelectionSources, saveSafetyWave, saveVerdictWave,
  type CheckItem, type RelevanceCandidate, type RelevanceProgress, type SafetySave, type VerdictSave,
} from '../../store/relevance.js';
import { RUN_STAGES } from '../../store/runs.js';
import { readLedger } from '../../store/spend.js';
import { queueHaikuCapAlert } from '../budgetAlerts.js';
import { withHaikuBudget } from '../haikuBudget.js';
import { productionHaikuOptions } from '../productionHaiku.js';
import type { RunContext } from '../runPipeline.js';
import { readStorySafety, withinDeadline } from '../storySafety.js';
import { isOptionalInputFailure, modelCardHead, readmeHead } from '../summaryInput.js';

export interface ScoreOptions {
  judge?: RelevanceJudge;
  clock?: () => number;
  readRepoFacts?: typeof readRepoFacts;
}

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
  capCheckpoint?: Promise<void>;
}

async function callJudge(judge: RelevanceJudge, prompt: Prompt, run: CheckRun): Promise<JudgeAttempt> {
  try {
    return await withinDeadline(run, () => judge.judge(prompt)) ?? { reply: { kind: 'no_answer' } };
  } catch (error) {
    // External model failures hold the Story. Other errors fail the run.
    if (!(error instanceof ModelError)) throw error;
    return { reply: { kind: 'no_answer' }, costUsd: error.costUsd };
  }
}

function recordCap(ctx: RunContext, run: CheckRun): Promise<void> {
  run.progress.capPeriod = run.period;
  return run.capCheckpoint ??= checkpointRelevanceProgress(ctx.db, ctx.runId, run.progress)
    .then(() => queueHaikuCapAlert(ctx));
}

async function ask(ctx: RunContext, prompt: Prompt, run: CheckRun, record: (reply: Reply) => void): Promise<void> {
  const { judge } = run;
  if (!judge) {
    record({ kind: 'no_answer' });
    return;
  }
  let response: JudgeAttempt | undefined;
  try {
    await withHaikuBudget(ctx, estimateRelevanceCost(prompt), async () => {
      if (run.clock() >= run.deadline) return { reply: undefined, costUsd: 0 };
      response = await callJudge(judge, prompt, run);
      return response;
    }, () => recordCap(ctx, run));
  } finally {
    // The paid answer survives a failed cost correction.
    if (response?.reply) record(response.reply);
  }
}

function repoPassed(candidate: RelevanceCandidate): boolean {
  return !candidate.repoKeys.length || (candidate.signs !== null && candidate.safetyAt !== null &&
    passesSafety({ signs: candidate.signs, unsafe: false }));
}

function safetyDue(candidate: RelevanceCandidate, now: number): boolean {
  const lastCheck = candidate.safetyAt === null || candidate.signs === null
    ? undefined : { at: candidate.safetyAt, signs: candidate.signs };
  return candidate.repoKeys.length > 0 && unpublishedSafetyDue(candidate.createdAt, lastCheck, now);
}

async function safetyChecks(ctx: RunContext, candidates: readonly RelevanceCandidate[], run: CheckRun, readFacts: typeof readRepoFacts) {
  const readmes = new Map<string, string | undefined>();
  let progress = run.progress.safety ?? { first: 0, rechecks: 0, checked: 0, failed: 0, noAnswerIds: [], recoveredIds: [] };
  const noAnswer = new Set(progress.noAnswerIds);
  const recovered = new Set(progress.recoveredIds);
  const due = candidates.filter(candidate => !noAnswer.has(candidate.storyId) && safetyDue(candidate, run.startedAt));
  const first = due.filter(candidate => candidate.safetyAt === null || candidate.signs === null);
  const rechecks = due.filter(candidate => candidate.safetyAt !== null && candidate.signs !== null);
  const limit = ctx.cfg.relevance.maxChecksPerRun;
  let checkpointPending = false;
  for (const group of ['first', 'rechecks'] as const) {
    const pending = (group === 'first' ? first : rechecks).slice(0, Math.max(0, limit - progress[group]));
    for (let index = 0; index < pending.length && run.clock() < run.deadline; index += PARALLEL_CHECKS) {
      const wave = pending.slice(index, index + PARALLEL_CHECKS);
      const answers = await Promise.all(wave.map(candidate => readStorySafety(ctx, candidate.repoKeys, run, readFacts, run.startedAt)));
      const saves: SafetySave[] = [];
      let failed = 0;
      wave.forEach((candidate, position) => {
        const answer = answers[position];
        if (!answer) {
          noAnswer.add(candidate.storyId);
          return;
        }
        if (group === 'rechecks' && passesSafety({ signs: answer.signs, unsafe: false })) recovered.add(candidate.storyId);
        candidate.signs = answer.signs;
        candidate.safetyAt = run.startedAt;
        readmes.set(candidate.storyId, answer.readme);
        saves.push({ storyId: candidate.storyId, signs: answer.signs });
        if (!passesSafety({ signs: answer.signs, unsafe: false })) failed++;
      });
      const next = { ...progress, [group]: progress[group] + wave.length, checked: progress.checked + saves.length,
        failed: progress.failed + failed, noAnswerIds: [...noAnswer], recoveredIds: [...recovered] };
      if (saves.length) await saveSafetyWave(ctx.db, ctx.runId, run.startedAt, saves, { ...run.progress, safety: next });
      checkpointPending = saves.length === 0;
      run.progress.safety = progress = next;
    }
  }
  if (checkpointPending) await checkpointRelevanceProgress(ctx.db, ctx.runId, run.progress);
  ctx.stats.safety = { checked: progress.checked, failed: progress.failed, noAnswer: noAnswer.size };
  return { readmes, noAnswer, recovered };
}

type SafetyResults = Awaited<ReturnType<typeof safetyChecks>>;

async function documentHead(ctx: RunContext, candidate: RelevanceCandidate, items: readonly CheckItem[], readmes: SafetyResults['readmes'], run: CheckRun) {
  const checkedReadme = readmes.get(candidate.storyId);
  if (checkedReadme !== undefined) return checkedReadme;
  const repo = candidate.repoKeys[0];
  const model = items.find(item => item.hfModel)?.hfModel;
  try {
    if (repo && !readmes.has(candidate.storyId)) return await withinDeadline(run, () => readmeHead(repo, ctx.http, ctx.env.GITHUB_TOKEN));
    if (model) return await withinDeadline(run, () => modelCardHead(model, ctx.http, ctx.env.HF_TOKEN));
    return undefined;
  } catch (error) {
    if (isOptionalInputFailure(error)) return undefined;
    throw error;
  }
}

async function checkWave(ctx: RunContext, wave: readonly RelevanceCandidate[], run: CheckRun,
  items: ReadonlyMap<string, CheckItem[]>, readmes: SafetyResults['readmes']): Promise<number> {
  const saves: VerdictSave[] = [];
  const noAnswer = run.progress.noAnswerStoryIds;
  const before = noAnswer.length;
  const prompts = await Promise.all(wave.map(async candidate => {
    const checkItems = items.get(candidate.storyId)!;
    const head = run.judge ? await documentHead(ctx, candidate, checkItems, readmes, run) : undefined;
    return buildRelevancePrompt(checkItems, head);
  }));
  const attempts = await Promise.allSettled(wave.map(async (candidate, index) => {
    const prompt = prompts[index];
    if (!prompt || run.clock() >= run.deadline) return;
    await ask(ctx, prompt, run, reply => {
      if (reply.kind === 'no_answer') noAnswer.push(candidate.storyId);
      else if (reply.kind !== 'cap') {
        const next = decideFromReply(reply, candidate.verdict, RELEVANCE_PROMPT_VERSION);
        saves.push({ storyId: candidate.storyId, verdict: next });
        candidate.verdict = next;
        candidate.savedThisRun = 1;
      }
    });
  }));
  if (saves.length || noAnswer.length !== before) {
    run.progress.pendingVerdicts = saves;
    ctx.stats.relevanceProgress = run.progress;
    await saveVerdictWave(ctx.db, ctx.runId, run.startedAt, run.progress);
  }
  const failure = attempts.find(attempt => attempt.status === 'rejected');
  if (failure) throw failure.reason;
  return saves.length;
}

async function relevanceChecks(ctx: RunContext, candidates: readonly RelevanceCandidate[], run: CheckRun,
  safety: SafetyResults, savedVerdictCount: number) {
  const { progress, period } = run;
  const remaining = Math.max(0, ctx.cfg.relevance.maxChecksPerRun - savedVerdictCount - progress.noAnswerStoryIds.length);
  if (progress.capPeriod === period) {
    await queueHaikuCapAlert(ctx);
    return savedVerdictCount;
  }
  const noAnswer = new Set(progress.noAnswerStoryIds);
  const pending = candidates.filter(candidate => !candidate.pinned && !candidate.savedThisRun && !noAnswer.has(candidate.storyId) &&
    !safety.noAnswer.has(candidate.storyId) && repoPassed(candidate) && (safety.recovered.has(candidate.storyId) || decideFromStored(candidate.verdict, RELEVANCE_PROMPT_VERSION).kind === 'ask'));
  const items = await loadCheckItems(ctx.db, pending.map(candidate => candidate.storyId), remaining);
  const checks = pending.filter(candidate => items.has(candidate.storyId));
  if (!run.judge) {
    if (!checks.length || run.clock() >= run.deadline) return savedVerdictCount;
    // No request needs a checkpoint here. The final transaction records all missing-key counts.
    for (const candidate of checks) {
      if (buildRelevancePrompt(items.get(candidate.storyId)!)) progress.noAnswerStoryIds.push(candidate.storyId);
    }
    return savedVerdictCount;
  }
  let answered = savedVerdictCount;
  for (let index = 0; index < checks.length && run.clock() < run.deadline && progress.capPeriod !== period; index += PARALLEL_CHECKS) {
    answered += await checkWave(ctx, checks.slice(index, index + PARALLEL_CHECKS), run, items, safety.readmes);
  }
  return answered;
}

// A run that had nothing to ask never sees a refusal, so the ledger decides as well.
async function haikuCapReached(ctx: RunContext, run: CheckRun): Promise<boolean> {
  if (run.progress.capPeriod === run.period) return true;
  const estimate = estimateRelevanceCost({ system: '', user: '' });
  return !decide(await readLedger(ctx.db, run.period), { service: 'haiku', estimate }, ctx.cfg, ctx.now).allow;
}

async function selectAndFinish(ctx: RunContext, candidates: readonly RelevanceCandidate[], run: CheckRun, safety: SafetyResults, answered: number) {
  const { startedAt, progress } = run;
  const capped = await haikuCapReached(ctx, run);
  const counts = { asked: answered + progress.noAnswerStoryIds.length, answered, find: 0, news: 0, neither: 0, held: 0, unsafe: 0 };
  const ready = candidates.flatMap(candidate => {
    const decision = decideFromStored(candidate.verdict, RELEVANCE_PROMPT_VERSION);
    const hasAnswer = decision.kind !== 'ask' && decision.kind !== 'hold';
    const unsafe = candidate.verdict.unsafe;
    if (unsafe) counts.unsafe++;
    if (!candidate.pinned) {
      if (hasAnswer) counts[decision.kind]++;
      else counts.held++;
    }
    const safe = !unsafe && repoPassed(candidate) && !safety.noAnswer.has(candidate.storyId);
    if (!candidate.pinned && (!hasAnswer || capped || (safety.recovered.has(candidate.storyId) && !candidate.savedThisRun))) return [];
    return [{ ...candidate, kind: hasAnswer ? decision.kind : 'neither' as const, score: hasAnswer ? decision.score : 0,
      pinned: !!candidate.pinned, safe, safetyRecovered: safety.recovered.has(candidate.storyId) }];
  });
  ctx.stats.relevance = counts;
  const finish = { ...ctx, now: startedAt };
  if (!ready.length) {
    await finishRelevance(finish, [], ctx.cfg.publish.live);
    return;
  }
  const { byStory, selectedToday } = await loadSelectionSources(ctx.db, ready.map(candidate => candidate.storyId), startedAt);
  const eligible = ready.flatMap(candidate => {
    const source = byStory.get(candidate.storyId);
    return source ? [{ ...candidate, sourceId: source.sourceId, sourceKind: source.sourceKind }] : [];
  });
  const limits = { ...ctx.cfg.publish, newsMark: ctx.cfg.relevance.newsMark };
  const selection = { candidates: eligible, selectedToday, now: startedAt, runsLeftToday: runsLeftToday(startedAt) };
  const choices = selectStories(selection, limits);
  if (!ctx.cfg.publish.live || !choices.length) {
    await finishRelevance(finish, choices, ctx.cfg.publish.live);
    return;
  }

  const headlineItems = await loadHeadlineItems(ctx.db, eligible.filter(({ safe, storyId }) => safe && !byStory.get(storyId)?.headline?.trim())
    .map(candidate => candidate.storyId));
  const headlines = new Map(eligible.map(({ storyId }) => [storyId,
    byStory.get(storyId)?.headline?.trim() || linksOnlyHeadline(headlineItems.get(storyId) ?? []),
  ]));
  const held = choices.filter(choice => !headlines.get(choice.storyId)).map(choice => ({ ...choice, heldForHeadline: true }));
  const publishable = held.length
    ? selectStories({ ...selection, candidates: eligible.filter(candidate => headlines.get(candidate.storyId)) }, limits)
    : choices;
  await finishRelevance(finish, [...publishable.map(choice => ({ ...choice, headline: headlines.get(choice.storyId) })), ...held], true);
}

export async function scoreStage(ctx: RunContext, options: ScoreOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const deadline = clock() + STAGE_BUDGET_MS;
  let checkpoint = await loadScoreCheckpoint(ctx.db, ctx.runId, ctx.cfg.publish.live);
  if (checkpoint.stage && RUN_STAGES.slice(RUN_STAGES.indexOf('scored')).some(stage => stage === checkpoint.stage)) {
    Object.assign(ctx.stats, checkpoint.stats);
    return;
  }
  const startedAt = checkpoint.startedAt ?? ctx.now;
  const progress = checkpoint.stats.relevanceProgress ?? { noAnswerStoryIds: [] };
  ctx.stats.relevanceProgress = progress;
  if (progress.pendingVerdicts) {
    await saveVerdictWave(ctx.db, ctx.runId, startedAt, progress);
    checkpoint = await loadScoreCheckpoint(ctx.db, ctx.runId, ctx.cfg.publish.live);
  }
  const { candidates, savedVerdictCount } = checkpoint;
  const haiku = productionHaikuOptions(ctx);
  const run: CheckRun = { clock, deadline, startedAt, period: periodFor('haiku', ctx.now), progress,
    judge: options.judge ?? (haiku && new HaikuRelevanceJudge(haiku)) };
  const safety = await safetyChecks(ctx, candidates, run, options.readRepoFacts ?? readRepoFacts);
  const answered = await relevanceChecks(ctx, candidates, run, safety, savedVerdictCount);
  await selectAndFinish(ctx, candidates, run, safety, answered);
}
