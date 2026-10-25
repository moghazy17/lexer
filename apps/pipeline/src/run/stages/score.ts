import type { RunContext } from '../runPipeline.js';

export async function scoreStage(ctx: RunContext): Promise<void> {
  // Scores, publication and baselines share the matched transaction so arrivals are consumed once.
  const counts = await ctx.db.prepare("SELECT json_extract(stats, '$.storiesPublished') AS published FROM runs WHERE id = ?")
    .bind(ctx.runId).first<{ published: number | null }>();
  ctx.stats.storiesPublished = counts?.published ?? 0;
}
