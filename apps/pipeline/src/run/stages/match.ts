import { advance } from '../../domain/storyEngine.js';
import { readMatchCheckpoint, RUN_STAGES } from '../../store/runs.js';
import { loadEngineInput, persistGrouping, skipStaleArrivals } from '../../store/stories.js';
import type { RunContext } from '../runPipeline.js';

export async function matchStage(ctx: RunContext): Promise<void> {
  // Commit the entire engine decision and checkpoint atomically: replaying after grouping
  // would hide the arrivals from advance and lose new_item Bumps and summary needs.
  const checkpoint = await readMatchCheckpoint(ctx.db, ctx.runId);
  if (checkpoint?.stage && RUN_STAGES.slice(RUN_STAGES.indexOf('matched')).some(stage => stage === checkpoint.stage)) {
    Object.assign(ctx.stats, JSON.parse(checkpoint.stats));
    return;
  }
  const engineContext = { ...ctx, now: checkpoint?.started_at ?? ctx.now };
  ctx.stats.itemsSkipped = await skipStaleArrivals(ctx.db, engineContext.now);
  const input = await loadEngineInput(ctx.db, engineContext);
  await persistGrouping(ctx.db, advance(input, ctx.cfg, engineContext.now), { ...engineContext, input });
}
