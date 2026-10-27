import { pruneClosedStories } from '../../store/stories.js';
import type { RunContext } from '../runPipeline.js';

export async function maintainStage(ctx: RunContext): Promise<void> {
  await pruneClosedStories(ctx.db, typeof ctx.stats.engineNow === 'number' ? ctx.stats.engineNow : ctx.now);
}
