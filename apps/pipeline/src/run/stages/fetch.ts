import { SourceDeadlineError } from '../errors.js';
import { knownSecrets } from '../secrets.js';
import { redactSecrets } from '../../domain/redact.js';
import { decide, periodFor } from '../../domain/budget.js';
import { readLedger, reconcilePaidCost, reservePaidCost } from '../../store/spend.js';
import { queueCapAlert, recordSpendStats } from '../budgetAlerts.js';
import { canonicalize } from '../../domain/canonicalUrl.js';
import { GithubSource } from '../../sources/github.js';
import { HfModelsSource } from '../../sources/hfModels.js';
import { HfPapersSource } from '../../sources/hfPapers.js';
import { HnSource } from '../../sources/hn.js';
import { RssSource } from '../../sources/rss.js';
import { XPartialFetchError, XSource, type ReserveXAccount } from '../../sources/x.js';
import type { FetchResult, Source } from '../../sources/source.js';
import { knownKeys, listRecheck, listTrackedRepos, persistFetchResult } from '../../store/items.js';
import { Db } from '../../store/db.js';
import { readWatchlistState, writeRssState, writeWatchlistState, type RssState, type WatchlistState, listEnabledSources, type SourceRow } from '../../store/sourcesState.js';
import type { RunContext } from '../runPipeline.js';

export const SOURCE_DEADLINE_MS = 3 * 60_000;
interface FetchOptions { allowRead?: (estimateUsd: number) => boolean }
interface SourceOptions extends FetchOptions { reserve?: ReserveXAccount }

function buildSource(row: SourceRow, ctx: RunContext, watchlist: readonly WatchlistState[], options: SourceOptions): Source {
  switch (row.kind) {
    case 'hn': return new HnSource(ctx.cfg.hn.minPoints);
    case 'hf_models': return new HfModelsSource(ctx.env.HF_TOKEN ?? '');
    case 'hf_papers': return new HfPapersSource(ctx.env.HF_TOKEN ?? '');
    case 'x': return new XSource(ctx.env.X_BEARER ?? '', watchlist, options.allowRead, options.reserve);
    case 'github': return new GithubSource(ctx.env.GITHUB_TOKEN ?? '');
    case 'rss': {
      if (!row.url) throw new Error(`RSS Source has no URL: ${row.id}`);
      return new RssSource({ id: row.id, url: row.url, publisher: row.publisher ?? undefined,
        state: { etag: row.etag ?? undefined, lastModified: row.last_modified ?? undefined } });
    }
    default: throw new Error(`unknown Source kind: ${row.kind}`);
  }
}

async function deadline<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const controller = new AbortController();
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SourceDeadlineError('Source deadline exceeded after 3 minutes'));
    }, SOURCE_DEADLINE_MS);
  });
  try { return await Promise.race([operation(controller.signal), timeout]); }
  finally { clearTimeout(timer!); }
}

async function saveState(ctx: RunContext, row: SourceRow, result: FetchResult): Promise<void> {
  if (result.state === undefined) return;
  if (row.kind === 'rss') await writeRssState(ctx.db, row.id, result.state as RssState);
  if (row.kind === 'x') {
    for (const state of result.state as WatchlistState[]) await writeWatchlistState(ctx.db, state);
  }
}

type Outcome = { sourceId: string; status: 'ok' | 'failed' | 'skipped_cap'; fetched: number; newItems: number; error: string | null; costUsd: number; malformed: number };
interface FetchInput { row: SourceRow; watchlist: readonly WatchlistState[]; recheck: readonly string[]; repos: readonly string[]; options: SourceOptions }

async function fetchSource(ctx: RunContext, input: FetchInput): Promise<Outcome> {
  const { row } = input;
  // Only X needs read-once filtering; other Sources rely on the Item upsert.
  const known = row.kind === 'x' ? await knownKeys(ctx.db, row.id, ctx.now) : new Set<string>();
  let result: FetchResult;
  try {
    result = await deadline(signal => buildSource(row, ctx, input.watchlist, input.options).fetch({
      now: ctx.now, signal, known: key => known.has(key), recheck: input.recheck, trackedRepos: input.repos, http: ctx.http,
    }));
  } catch (error) {
    // A Source failure is isolated; persistence failures must fail the run so it can resume.
    const message = redactSecrets(error instanceof Error ? error.message : String(error), knownSecrets(ctx.env));
    if (error instanceof XPartialFetchError) {
      const partial = await persistSource(ctx, row, error.result);
      return { ...partial, status: 'failed', error: message };
    }
    return { sourceId: row.id, status: 'failed', fetched: 0, newItems: 0, error: message, costUsd: 0, malformed: 0 };
  }
  return persistSource(ctx, row, result);
}

/** Names failed requests by their first distinct cause, so an alert says why (e.g. HTTP 403 client-not-enrolled). */
function sourceError(malformed: number, requestErrors: readonly string[], report: boolean): string | null {
  if (!report) return null;
  const parts = requestErrors.length ? [`${requestErrors.length} requests failed: ${[...new Set(requestErrors)].slice(0, 2).join('; ')}`] : [];
  if (malformed) parts.push(`${malformed} malformed records`);
  return parts.join('; ') || null;
}

async function persistSource(ctx: RunContext, row: SourceRow, result: FetchResult): Promise<Outcome> {
  const { newItems } = await persistFetchResult(ctx.db, { sourceId: row.id, sourceKind: row.kind, runId: ctx.runId, now: ctx.now, result });
  // Save cursors after Items are durable, so a retry cannot skip an unpersisted Item.
  await saveState(ctx, row, result);
  const malformed = result.malformed;
  const requestErrors = result.requestErrors ?? [];
  const valid = result.validRecords ?? result.items.length;
  const failed = malformed + requestErrors.length > 0 && valid === 0;
  const error = sourceError(malformed, requestErrors, failed || malformed > valid || requestErrors.length > valid);
  return { sourceId: row.id, status: failed ? 'failed' : result.skippedCap ? 'skipped_cap' : 'ok', fetched: result.items.length, newItems, error, costUsd: result.costUsd ?? 0, malformed };
}

async function trackedRepos(db: D1Database, runId: string): Promise<string[]> {
  const linked = await listTrackedRepos(db, runId);
  return [...new Set(linked.results.map(row => row.repo)
    .map(repo => canonicalize(repo.startsWith('http') ? repo : `https://github.com/${repo}`).repo)
    .filter((repo): repo is string => repo !== undefined))];
}

function paidSpend(stats: RunContext['stats']): Record<string, number> {
  const value = stats.paidSpend;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, number> : {};
}

function priorNewItems(stats: RunContext['stats'], sourceId: string): number {
  if (typeof stats.xNewItems === 'number') return stats.xNewItems;
  const sources = stats.sources;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return 0;
  const row = sources[sourceId];
  if (!row || typeof row !== 'object' || Array.isArray(row)) return 0;
  return typeof row.newItems === 'number' ? row.newItems : 0;
}

async function saveOutcomes(ctx: RunContext, outcomes: readonly Outcome[]): Promise<void> {
  ctx.stats.sources = Object.fromEntries(outcomes.map(outcome => [outcome.sourceId, { ...outcome }]));
  await new Db(ctx.db).insertMany('run_sources', ['run_id', 'source_id', 'status', 'fetched', 'new_items', 'error'],
    outcomes.map(outcome => [ctx.runId, outcome.sourceId, outcome.status, outcome.fetched, outcome.newItems, outcome.error]),
    '(run_id, source_id) DO UPDATE SET status = excluded.status, fetched = excluded.fetched, new_items = excluded.new_items, error = excluded.error');
}

function xAccountBudget(ctx: RunContext, sourceId: string, onRefused: () => void): ReserveXAccount {
  const call = { period: periodFor('x', ctx.now), service: 'x' as const, cap: ctx.cfg.budget.xUsd };
  return async estimate => {
    if (!await reservePaidCost(ctx.db, { ...call, estimate })) {
      onRefused();
      return undefined;
    }
    return async (adjustment, costUsd) => {
      await reconcilePaidCost(ctx.db, { ...call, adjustment }, { runId: ctx.runId, sourceId, costUsd });
      if (costUsd === 0) return;
      const spent = paidSpend(ctx.stats);
      spent[sourceId] = (spent[sourceId] ?? 0) + costUsd;
      ctx.stats.paidSpend = spent;
    };
  };
}

export async function fetchStage(ctx: RunContext, options: FetchOptions = {}): Promise<void> {
  const ledger = await readLedger(ctx.db, periodFor('x', ctx.now));
  const stopped = !decide(ledger, { service: 'x', estimate: 0 }, ctx.cfg, ctx.now).allow;
  let capReachedNow = stopped && !ledger.find(row => row.service === 'x')?.capAlerted;
  const [sources, watchlist, recheck] = await Promise.all([
    listEnabledSources(ctx.db),
    readWatchlistState(ctx.db), listRecheck(ctx.db),
  ]);
  const outcomes = await Promise.all(sources.results.filter(row => row.kind !== 'github').map(async row => {
    const sourceOptions: SourceOptions = row.kind === 'x' ? { ...options,
      reserve: stopped ? async () => undefined : xAccountBudget(ctx, row.id, () => { capReachedNow = true; }),
    } : options;
    const outcome = await fetchSource(ctx, { row, watchlist, recheck: row.kind === 'hn' ? recheck.hnIds
      : row.kind === 'hf_models' ? recheck.hfModelIds : row.kind === 'hf_papers' ? recheck.hfPaperIds : [], repos: [], options: sourceOptions });
    if (row.kind !== 'x') return outcome;
    const merged = { ...outcome, newItems: outcome.newItems + priorNewItems(ctx.stats, row.id) };
    ctx.stats.xNewItems = merged.newItems;
    return merged;
  }));
  if (capReachedNow) await queueCapAlert(ctx, 'x');
  // GitHub needs repository identities discovered by every other Source in this run.
  const repos = await trackedRepos(ctx.db, ctx.runId);
  outcomes.push(...await Promise.all(sources.results.filter(row => row.kind === 'github').map(row =>
    fetchSource(ctx, { row, watchlist, recheck: [], repos, options }))));
  await saveOutcomes(ctx, outcomes);
  await recordSpendStats(ctx);
}
