import { advance } from '../../domain/storyEngine.js';
import { loadEngineInput, persistGrouping } from '../../store/stories.js';
import type { RunContext } from '../runPipeline.js';

export async function matchStage(ctx: RunContext): Promise<void> {
  // Commit the entire engine decision and checkpoint atomically: replaying after grouping
  // would hide the arrivals from advance and lose new_item Bumps and summary needs.
  const checkpoint = await ctx.db.prepare('SELECT stage, stats, started_at FROM runs WHERE id = ?')
    .bind(ctx.runId).first<{ stage: string | null; stats: string; started_at: number }>();
  if (checkpoint?.stage && ['matched', 'scored', 'maintained', 'summarized', 'alerted'].includes(checkpoint.stage)) {
    Object.assign(ctx.stats, JSON.parse(checkpoint.stats));
    return;
  }
  const run = { ...ctx, now: checkpoint?.started_at ?? ctx.now };
  const input = await loadEngineInput(ctx.db, run);
  await persistGrouping(ctx.db, advance(input, ctx.cfg, run.now), { ...run, input });
}
