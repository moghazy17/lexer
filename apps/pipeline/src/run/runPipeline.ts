import type { Config } from '../domain/types.js';
import type { Env } from '../index.js';
import { acquireRun, checkpointRun, finishRun, RUN_STAGES, type RunStage, type RunStats } from '../store/runs.js';
import { loadConfig } from '../store/settings.js';

export type { RunStage } from '../store/runs.js';

export interface RunContext {
  readonly runId: string;
  readonly now: number;
  readonly env: Env;
  readonly db: D1Database;
  readonly cfg: Config;
  readonly stats: RunStats;
}

type Stage = (ctx: RunContext) => Promise<void>;
interface RunOptions {
  clock?: () => number;
  stages?: Partial<Record<RunStage, Stage>>;
}

// Replaced by the concrete stages as their adapters and domain modules land.
const emptyStage: Stage = async () => {};

export async function runPipeline(event: Pick<ScheduledController, 'scheduledTime'>, env: Env, options: RunOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const now = clock();
  const cfg = await loadConfig(env.DB);
  const lease = await acquireRun(env.DB, event.scheduledTime, now, cfg.version);
  if (!lease) return;
  const ctx: RunContext = { runId: lease.runId, now, env, db: env.DB, cfg, stats: lease.stats };
  try {
    const remaining = RUN_STAGES.slice(lease.stage === null ? 0 : RUN_STAGES.indexOf(lease.stage) + 1);
    for (const stage of remaining) {
      await (options.stages?.[stage] ?? emptyStage)(ctx);
      await checkpointRun(env.DB, lease, stage, clock());
    }
    await finishRun(env.DB, lease, 'completed', clock());
  } catch (error) {
    await finishRun(env.DB, lease, 'failed', clock());
    throw error;
  }
}
