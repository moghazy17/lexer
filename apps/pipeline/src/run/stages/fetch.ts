import { redactSecrets } from '../../domain/redact.js';
import { decide, periodFor } from '../../domain/budget.js';
import { addActualCost, readLedger } from '../../store/spend.js';
import { queueCapAlert, recordSpendStats } from '../budgetAlerts.js';
import { canonicalize } from '../../domain/canonicalUrl.js';
import { GithubSource } from '../../sources/github.js';
import { HfModelsSource } from '../../sources/hfModels.js';
import { HfPapersSource } from '../../sources/hfPapers.js';
import { HnSource } from '../../sources/hn.js';
import { RssSource } from '../../sources/rss.js';
import { XPartialFetchError, XSource } from '../../sources/x.js';
import type { FetchResult, Source } from '../../sources/source.js';
import { knownKeys, listRecheck, persistFetchResult } from '../../store/items.js';
import { Db } from '../../store/db.js';
import { readWatchlistState, writeRssState, writeWatchlistState, type RssState, type WatchlistState } from '../../store/sourcesState.js';
import type { RunContext } from '../runPipeline.js';

export const SOURCE_DEADLINE_MS = 3 * 60_000;
interface FetchOptions { allowRead?: (estimateUsd: number) => boolean }
interface SourceRow {
  id: string; kind: string; url: string | null; publisher: string | null;
  etag: string | null; last_modified: string | null;
}

function buildSource(row: SourceRow, ctx: RunContext, watchlist: readonly WatchlistState[], options: FetchOptions): Source {
  switch (row.kind) {
    case 'hn': return new HnSource(ctx.cfg.hn.minPoints);
    case 'hf_models': return new HfModelsSource(ctx.env.HF_TOKEN ?? '');
    case 'hf_papers': return new HfPapersSource(ctx.env.HF_TOKEN ?? '');
    case 'x': return new XSource(ctx.env.X_BEARER ?? '', watchlist, options.allowRead);
    case 'github': return new GithubSource(ctx.env.GITHUB_TOKEN ?? '');
    case 'rss': {
      if (!row.url) throw new Error(`RSS Source has no URL: ${row.id}`);
      return new RssSource({ id: row.id, url: row.url, publisher: row.publisher ?? undefined,
        state: { etag: row.etag ?? undefined, lastModified: row.last_modified ?? undefined } });
    }
    default: throw new Error(`unknown Source kind: ${row.kind}`);
  }
}

async function deadline<T>(operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Source deadline exceeded after 3 minutes')), SOURCE_DEADLINE_MS);
  });
  try { return await Promise.race([operation(), timeout]); }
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
interface FetchInput { row: SourceRow; watchlist: readonly WatchlistState[]; recheck: readonly string[]; repos: readonly string[]; options: FetchOptions }

async function fetchSource(ctx: RunContext, input: FetchInput): Promise<{ outcome: Outcome; repos: string[] }> {
  const { row } = input;
  // Only X needs read-once filtering; other Sources rely on the Item upsert.
  const known = row.kind === 'x' ? await knownKeys(ctx.db, row.id, ctx.now) : new Set<string>();
  let result: FetchResult;
  try {
    result = await deadline(() => buildSource(row, ctx, input.watchlist, input.options).fetch({
      now: ctx.now, known: key => known.has(key), recheck: input.recheck, trackedRepos: input.repos, http: ctx.http,
    }));
  } catch (error) {
    // A Source failure is isolated; persistence failures must fail the run so it can resume.
    const message = redactSecrets(error instanceof Error ? error.message : String(error), Object.values(ctx.env).filter((value): value is string => typeof value === 'string'));
    if (error instanceof XPartialFetchError) {
      const partial = await persistSource(ctx, row, error.result);
      return { ...partial, outcome: { ...partial.outcome, status: 'failed', error: message } };
    }
    return { outcome: { sourceId: row.id, status: 'failed', fetched: 0, newItems: 0, error: message, costUsd: 0, malformed: 0 }, repos: [] };
  }
  return persistSource(ctx, row, result);
}

async function persistSource(ctx: RunContext, row: SourceRow, result: FetchResult): Promise<{ outcome: Outcome; repos: string[] }> {
  if (row.kind === 'x' && result.costUsd) await addActualCost(ctx.db, {
    period: periodFor('x', ctx.now), service: 'x', cost: result.costUsd, cap: ctx.cfg.budget.xUsd,
  });
  const { newItems } = await persistFetchResult(ctx.db, { sourceId: row.id, runId: ctx.runId, now: ctx.now, result });
  // Save cursors after Items are durable, so a retry cannot skip an unpersisted Item.
  await saveState(ctx, row, result);
  const malformed = result.malformed;
  const valid = result.validRecords ?? result.items.length;
  const failed = malformed > 0 && valid === 0;
  const error = failed || malformed > valid ? `${malformed} malformed records` : null;
  return { outcome: { sourceId: row.id, status: failed ? 'failed' : result.skippedCap ? 'skipped_cap' : 'ok', fetched: result.items.length, newItems, error, costUsd: result.costUsd ?? 0, malformed },
    repos: [...(result.githubRepos ?? []), ...result.items.flatMap(item => {
      const repo = item.repo ?? (item.url ? canonicalize(item.url).repo : undefined);
      return repo ? [repo] : [];
    })] };
}

async function trackedRepos(db: D1Database, hints: readonly string[]): Promise<string[]> {
  const linked = await db.prepare('SELECT DISTINCT repo FROM items WHERE repo IS NOT NULL AND removed_at IS NULL').all<{ repo: string }>();
  return [...new Set([...hints, ...linked.results.map(row => row.repo)]
    .map(repo => canonicalize(repo.startsWith('http') ? repo : `https://github.com/${repo}`).repo)
    .filter((repo): repo is string => repo !== undefined))];
}

async function saveOutcomes(ctx: RunContext, outcomes: readonly Outcome[]): Promise<void> {
  ctx.stats.sources = Object.fromEntries(outcomes.map(outcome => [outcome.sourceId, { ...outcome }]));
  await new Db(ctx.db).insertMany('run_sources', ['run_id', 'source_id', 'status', 'fetched', 'new_items', 'error'],
    outcomes.map(outcome => [ctx.runId, outcome.sourceId, outcome.status, outcome.fetched, outcome.newItems, outcome.error]),
    '(run_id, source_id) DO UPDATE SET status = excluded.status, fetched = excluded.fetched, new_items = excluded.new_items, error = excluded.error');
}

export async function fetchStage(ctx: RunContext, options: FetchOptions = {}): Promise<void> {
  const ledger = await readLedger(ctx.db, periodFor('x', ctx.now));
  let reserved = 0;
  let capReachedNow = false;
  const guardedOptions: FetchOptions = { allowRead: estimate => {
    const decision = decide(ledger, { service: 'x', estimate: reserved + estimate }, ctx.cfg, ctx.now);
    if (capReachedNow || !decision.allow) { capReachedNow ||= decision.capReachedNow; return false; }
    if (options.allowRead && !options.allowRead(estimate)) return false;
    // X returns actual cost only after the Source completes; reserve each read meanwhile.
    reserved += estimate;
    return true;
  } };
  const [sources, watchlist, recheck] = await Promise.all([
    ctx.db.prepare('SELECT id, kind, url, publisher, etag, last_modified FROM sources WHERE enabled = 1 ORDER BY id').all<SourceRow>(),
    readWatchlistState(ctx.db), listRecheck(ctx.db),
  ]);
  const outcomes = await Promise.all(sources.results.filter(row => row.kind !== 'github').map(row =>
    fetchSource(ctx, { row, watchlist, recheck: row.kind === 'hn' ? recheck.hnIds : [], repos: [], options: guardedOptions })));
  if (capReachedNow) await queueCapAlert(ctx, 'x');
  // GitHub needs repository identities discovered by every other Source in this run.
  const repos = await trackedRepos(ctx.db, [...recheck.repos, ...outcomes.flatMap(result => result.repos)]);
  outcomes.push(...await Promise.all(sources.results.filter(row => row.kind === 'github').map(row =>
    fetchSource(ctx, { row, watchlist, recheck: [], repos, options }))));
  await saveOutcomes(ctx, outcomes.map(result => result.outcome));
  await recordSpendStats(ctx);
}
