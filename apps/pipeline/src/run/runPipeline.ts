import { knownSecrets } from './secrets.js';
import { redactSecrets } from '../domain/redact.js';
import type { Config } from '../domain/types.js';
import type { Env } from '../env.js';
import { acquireRun, checkpointRun, failRun, finishRun, readRunRequest, RUN_STAGES, type RunStage, type RunStats, type RunTrigger } from '../store/runs.js';
import { canStartManualRun } from '../domain/runTiming.js';
import { runFailedAlert } from '../domain/health.js';
import { DiscordAlerter, type Alerter } from '../ports/alerter.js';
import { flushAlerts } from './stages/alert.js';
import { loadConfig } from '../store/settings.js';
import { Http, type FetchImplementation } from '../sources/http.js';
import { fetchStage } from './stages/fetch.js';
import { alertStage } from './stages/alert.js';
import { embedStage } from './stages/embed.js';
import type { Embedder } from '../ports/embedder.js';
import { matchStage } from './stages/match.js';
import { scoreStage, type ScoreOptions } from './stages/score.js';
import { maintainStage, type MaintainOptions } from './stages/maintain.js';
import { summarizeStage, type SummarizeOptions } from './stages/summarize.js';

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
export interface RunOptions {
  summarizers?: SummarizeOptions;
  relevance?: ScoreOptions;
  maintenance?: MaintainOptions;
  embedder?: Embedder;
  fetchImpl?: FetchImplementation;
  clock?: () => number;
  stages?: Partial<Record<RunStage, Stage>>;
  alerter?: Alerter;
  sleep?: (milliseconds: number) => Promise<void>;
}

const HEARTBEAT_TIMEOUT_MS = 5_000;
/** An overloaded D1 refuses every query, including this one, for a 10-second window. */
const SAVE_RETRY_MS = 11_000;
const pause = (milliseconds: number) => new Promise<void>(resolve => { setTimeout(resolve, milliseconds); });

async function pingHeartbeat(env: Env, fetchImpl: FetchImplementation): Promise<void> {
  const url = env.HEARTBEAT_URL;
  if (!url) return;
  try {
    const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.error('Heartbeat failed:', redactSecrets(`${url} ${String(error)}`, knownSecrets(env, true)));
  }
}

const emptyStage: Stage = async () => {};
const defaultStages: Partial<Record<RunStage, Stage>> = {
  fetched: fetchStage, embedded: embedStage, matched: matchStage, scored: scoreStage,
  maintained: maintainStage, summarized: summarizeStage, alerted: alertStage,
};

export async function runPipeline(event: RunTrigger, env: Env, options: RunOptions = {}): Promise<void> {
  const clock = options.clock ?? Date.now;
  let now = clock();
  const request = event.kind === 'manual' ? await readRunRequest(env.DB) : null;
  if (event.kind === 'manual' && (!request || !canStartManualRun(now, request.last_started_at))) return;
  const cfg = await loadConfig(env.DB);
  if (request) {
    now = clock();
    if (!canStartManualRun(now, request.last_started_at)) return;
  }
  const lease = await acquireRun(env.DB, event, now, cfg.version);
  if (!lease) return;
  const http = new Http(options.fetchImpl ?? globalThis.fetch, {
    knownSecrets: knownSecrets(env),
  });
  const ctx: RunContext = { runId: lease.runId, now, env, db: env.DB, cfg, stats: lease.stats, http };
  let current: RunStage | undefined;
  delete ctx.stats.error;
  try {
    const remaining = RUN_STAGES.slice(lease.stage === null ? 0 : RUN_STAGES.indexOf(lease.stage) + 1);
    for (const stage of remaining) {
      const execute = options.stages?.[stage] ?? (stage === 'summarized' && options.summarizers
        ? (ctx: RunContext) => summarizeStage(ctx, options.summarizers) : stage === 'embedded' && options.embedder
        ? (ctx: RunContext) => embedStage(ctx, { embedder: options.embedder }) : stage === 'maintained' && options.maintenance
        ? (ctx: RunContext) => maintainStage(ctx, options.maintenance) : stage === 'scored' && options.relevance
        ? (ctx: RunContext) => scoreStage(ctx, options.relevance) : defaultStages[stage]) ?? emptyStage;
      current = stage;
      const startedAt = clock();
      await execute(ctx);
      const finishedAt = clock();
      const stageMs = ctx.stats.stageMs as Partial<Record<RunStage, number>> | undefined;
      ctx.stats.stageMs = { ...stageMs, [stage]: finishedAt - startedAt };
      await checkpointRun(env.DB, lease, stage, finishedAt);
    }
    await finishRun(env.DB, lease, clock());
    await pingHeartbeat(env, options.fetchImpl ?? globalThis.fetch);
  } catch (error) {
    // The thrown error never reaches D1 otherwise; keep it so a failing run can be read from the runs table.
    ctx.stats.error = redactSecrets(`${current ?? 'start'}: ${String(error)}`, knownSecrets(env, true)).slice(0, 1000);
    const failedAt = clock();
    // Nothing here may replace the original error. If the save fails, the watchdog expires the run and alerts.
    try {
      const alert = runFailedAlert(lease.runId, current ?? 'start', String(ctx.stats.error), failedAt, knownSecrets(env, true));
      const failed = await failRun(env.DB, lease, failedAt, alert).catch(async () => {
        await (options.sleep ?? pause)(SAVE_RETRY_MS);
        return failRun(env.DB, lease, failedAt, alert);
      });
      if (failed) await flushAlerts(env, failedAt, options.alerter ?? new DiscordAlerter(env.ADMIN_ALERT_WEBHOOK, ctx.http.fetch.bind(ctx.http)));
    } catch (alertError) {
      console.error('Recording the failed run failed:', redactSecrets(String(alertError), knownSecrets(env, true)));
    }
    throw error;
  }
}
