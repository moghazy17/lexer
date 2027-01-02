import { publishedSafetyDue, passesSafety } from '../../domain/safety.js';
import { readRepoFacts } from '../../ports/repoFacts.js';
import { loadPublishedSafetyChecks, savePublishedSafetyWave, type PublishedSafetyStory } from '../../store/relevance.js';
import { CLOSED_RETENTION_MS, pruneClosedStories } from '../../store/stories.js';
import { readStorySafety } from '../storySafety.js';
import type { RunContext } from '../runPipeline.js';

export interface MaintainOptions { readRepoFacts?: typeof readRepoFacts; clock?: () => number }

const MAX_CHECKS = 20;
const PARALLEL_CHECKS = 4;
const CHECK_BUDGET_MS = 60_000;

function isDue(story: PublishedSafetyStory, now: number): boolean {
  const lastCheck = story.safetyAt === null || story.signs === null ? undefined : {
    at: story.safetyAt, failed: !passesSafety({ signs: story.signs, unsafe: story.unsafe }),
  };
  return publishedSafetyDue(story.publishedAt, lastCheck, now);
}

export async function maintainStage(ctx: RunContext, { readRepoFacts: reader = readRepoFacts, clock = Date.now }: MaintainOptions = {}): Promise<void> {
  const deadline = clock() + CHECK_BUDGET_MS;
  const timeLeft = () => deadline - clock();
  const retentionNow = typeof ctx.stats.engineNow === 'number' ? ctx.stats.engineNow : ctx.now;
  const { stories, progress: savedProgress, pruningDue } = await loadPublishedSafetyChecks(ctx.db, ctx.runId, ctx.now, retentionNow - CLOSED_RETENTION_MS);
  let progress = savedProgress;
  const attempted = new Set(progress.attemptedIds);
  const due = stories.filter(story => !attempted.has(story.storyId) && isDue(story, ctx.now))
    .slice(0, Math.max(0, MAX_CHECKS - attempted.size));
  for (let index = 0; index < due.length && timeLeft() > 0; index += PARALLEL_CHECKS) {
    const wave = due.slice(index, index + PARALLEL_CHECKS);
    const signs = await Promise.all(wave.map(story => readStorySafety(ctx, story.repos, { clock, deadline }, reader, ctx.now)));
    const checks = wave.flatMap((story, index) => {
      const count = signs[index]?.signs;
      if (count === undefined) return [];
      return [{ ...story, signs: count, failed: !passesSafety({ signs: count, unsafe: story.unsafe }) }];
    });
    const next = {
      attemptedIds: [...progress.attemptedIds, ...wave.map(story => story.storyId)],
      checked: progress.checked + checks.length,
      failed: progress.failed + checks.filter(check => check.failed).length,
    };
    await savePublishedSafetyWave(ctx.db, ctx.runId, ctx.now, next, checks);
    ctx.stats.laterSafetyProgress = progress = next;
  }
  ctx.stats.laterSafety = { checked: progress.checked, failed: progress.failed, noAnswer: progress.attemptedIds.length - progress.checked };
  if (pruningDue) await pruneClosedStories(ctx.db, retentionNow);
  delete ctx.stats.laterSafetyProgress;
}
