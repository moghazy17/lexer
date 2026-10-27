import { readPublishedCount } from '../../store/runs.js';
import type { RunContext } from '../runPipeline.js';

export async function scoreStage(ctx: RunContext): Promise<void> {
  // Scores, publication and baselines share the matched transaction so arrivals are consumed once.
  const counts = await readPublishedCount(ctx.db, ctx.runId);
  ctx.stats.storiesPublished = counts?.published ?? 0;
}
