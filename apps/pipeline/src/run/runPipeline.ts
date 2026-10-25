import type { Config } from '../domain/types.js';
import type { Env } from '../index.js';
import { acquireRun, checkpointRun, finishRun, RUN_STAGES, type RunStage, type RunStats } from '../store/runs.js';
import { loadConfig } from '../store/settings.js';
import { Http, type FetchImplementation } from '../sources/http.js';
import { fetchStage } from './stages/fetch.js';
import { alertStage } from './stages/alert.js';

export type { RunStage } from '../store/runs.js';

export interface RunContext {
  readonly runId: string;
  readonly now: number;
  readonly env: Env;
  readonly db: D1Database;
  readonly cfg: Config;
  readonly stats: RunStats;
  readonly http: Http;
}

type Stage = (ctx: RunContext) => Promise<void>;
interface RunOptions {
  fetchImpl?: FetchImplementation;
  clock?: () => number;
  stages?: Partial<Record<RunStage, Stage>>;
}

const emptyStage: Stage = async () => {};
const defaultStages: Partial<Record<RunStage, Stage>> = { fetched: fetchStage, alerted: alertStage };

export async function runPipeline(event: Pick<ScheduledController, 'scheduledTime'>, env: Env, options: RunOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  const now = clock();
  const cfg = await loadConfig(env.DB);
  const lease = await acquireRun(env.DB, event.scheduledTime, now, cfg.version);
  if (!lease) return;
  const http = new Http(options.fetchImpl ?? globalThis.fetch, {
    knownSecrets: Object.values(env).filter((value): value is string => typeof value === 'string'),
  });
  const ctx: RunContext = { runId: lease.runId, now, env, db: env.DB, cfg, stats: lease.stats, http };
  try {
    const remaining = RUN_STAGES.slice(lease.stage === null ? 0 : RUN_STAGES.indexOf(lease.stage) + 1);
    for (const stage of remaining) {
      await (options.stages?.[stage] ?? defaultStages[stage] ?? emptyStage)(ctx);
      await checkpointRun(env.DB, lease, stage, clock());
    }
    await finishRun(env.DB, lease, 'completed', clock());
  } catch (error) {
    await finishRun(env.DB, lease, 'failed', clock());
    throw error;
  }
}
