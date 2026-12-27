import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ModelError, requestHaiku, type HaikuOptions } from '../../../apps/pipeline/src/ports/haiku.js';
import { parseLabels } from './calibrate.js';
import { openDump } from './dump.js';
import { HALVES, judgeReport, judgeRows, scoreAnswer, toJudgeRow, usageTokens, wrongAnswers, type JudgeAnswer, type JudgeCall, type JudgeExperiment, type JudgeItemRow, type JudgeMetrics, type JudgeReport } from './judgeMetrics.js';

const CONCURRENCY = 8;
const TIMEOUT_MS = 20_000;
const MAX_RETRIES = 2;
const RETRY_PAUSE_MS = 1_000;
const DEFAULT_DUMP = 'tools/calibrate/data/dump.sql';
const RESULT_DIR = 'tools/calibrate/data';
const WRANGLER_CONFIG = new URL('../../../apps/pipeline/wrangler.jsonc', import.meta.url);
const seedSettings = createRequire(import.meta.url)('../../../apps/pipeline/seed/settings.json') as typeof import('../../../apps/pipeline/seed/settings.json');

const KNOWN_FLAGS = ['db', 'dump', 'labels', 'max-usd', 'thinking', 'max-tokens', 'out'] as const;
type Flags = Partial<Record<typeof KNOWN_FLAGS[number], string>>;

function parseFlags(argv: readonly string[]): Flags {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 2) {
    const argument = argv[index]!;
    const key = argument.slice(2) as keyof Flags;
    if (!argument.startsWith('--') || !KNOWN_FLAGS.includes(key)) throw new Error(`unexpected argument: ${argument}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${argument} needs a value`);
    flags[key] = value;
  }
  return flags;
}

function parseExperiment(flags: Flags): JudgeExperiment {
  const thinking = flags.thinking;
  if (thinking !== undefined && thinking !== 'disabled' && thinking !== 'adaptive') throw new Error('--thinking must be disabled or adaptive');
  const maxTokens = flags['max-tokens'] === undefined ? undefined : Number(flags['max-tokens']);
  if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens > 0)) throw new Error('--max-tokens must be a positive integer');
  return { thinking, maxTokens };
}

/** The pass mark production uses now; a dump from before the Haiku check has no such setting. */
function passMark(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'relevance.pass_mark'").get() as { value: string } | undefined;
  return row ? JSON.parse(row.value) : seedSettings['relevance.pass_mark'];
}

/** The link falls back to the url, as in the Relevance check's own query. */
export function readItem(db: DatabaseSync, itemId: string): JudgeItemRow | undefined {
  return db.prepare(`SELECT i.id, i.title, i.excerpt, COALESCE(i.canonical_url, i.url) AS canonicalUrl, i.first_seen_at AS firstSeenAt,
    s.name AS sourceName, i.removed_at AS removedAt FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ?`).get(itemId) as JudgeItemRow | undefined;
}

/** The gateway route comes from the Worker's own config, so the two cannot drift apart. */
async function gatewayRoute(): Promise<{ readonly account: string; readonly gatewayId: string }> {
  // Only whole-line comments are dropped: a value can hold a URL, which has slashes too.
  const text = (await readFile(WRANGLER_CONFIG, 'utf8')).replace(/^\s*\/\/.*$/gm, '');
  const vars = (JSON.parse(text) as { vars?: Record<string, unknown> }).vars;
  if (typeof vars?.AI_GATEWAY_ACCOUNT !== 'string' || typeof vars.AI_GATEWAY_ID !== 'string') {
    throw new Error('apps/pipeline/wrangler.jsonc must set AI_GATEWAY_ACCOUNT and AI_GATEWAY_ID in vars');
  }
  return { account: vars.AI_GATEWAY_ACCOUNT, gatewayId: vars.AI_GATEWAY_ID };
}

interface WireLog { retries: number; usage?: unknown }

async function usageOf(response: Response): Promise<unknown> {
  try { return (await response.clone().json() as { usage?: unknown }).usage; }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
}

/** The `fetch` of one call: it retries a 429 or 5xx at most twice and keeps the usage of the final response. */
function wireFetch(fetchImpl: HaikuOptions['fetch'], signal: AbortSignal, log: WireLog): HaikuOptions['fetch'] {
  return async (input, init) => {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetchImpl(input, { ...init, signal });
      if (response.ok) { log.usage = await usageOf(response); return response; }
      if (attempt >= MAX_RETRIES || (response.status !== 429 && response.status < 500)) return response;
      // Free the body before the retry: an unread one stays in memory until it is collected.
      await response.body?.cancel().catch(() => undefined);
      log.retries += 1;
      await new Promise(pause => setTimeout(pause, RETRY_PAUSE_MS));
    }
  };
}

/** One Haiku call through AI Gateway, with a timeout: it answers `failed` instead of throwing. */
export function haikuCall(options: HaikuOptions): JudgeCall {
  return async request => {
    const log: WireLog = { retries: 0 };
    // The signal ends the request itself as well, so nothing keeps running in the background.
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const timeout = new Promise<undefined>(done => signal.addEventListener('abort', () => done(undefined), { once: true }));
    const failed = (reason: string, costUsd: number | undefined): JudgeAnswer =>
      ({ kind: 'failed', reason, ...usageTokens(log.usage), ...(costUsd === undefined ? {} : { costUsd }), retries: log.retries });
    try {
      const response = await Promise.race([requestHaiku({ ...options, fetch: wireFetch(options.fetch, signal, log) }, request), timeout]);
      return response === undefined ? failed(`Haiku request timed out after ${TIMEOUT_MS / 1000} seconds`, undefined) : scoreAnswer(response, log.usage, log.retries);
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      return failed(error.message, error.costUsd);
    }
  };
}

const percent = (value: number | undefined) => value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`;

function printCurve(metrics: JudgeMetrics): void {
  console.table(metrics.curve.map(({ passMark, offTopicRejected, onTopicLost }) => ({ 'pass mark': passMark, 'off-topic rejected': percent(offTopicRejected), 'on-topic lost': percent(onTopicLost) })));
}

function counts(half: string, metrics: JudgeMetrics): Record<string, number | string> {
  return { half, items: metrics.items, scored: metrics.scored, refusals: metrics.refusals, unusable: metrics.unusable, failed: metrics.failed,
    skipped: metrics.skipped, 'not called': metrics.notCalled, 'tokens in': metrics.inputTokens, 'tokens out': metrics.outputTokens,
    dollars: metrics.usd.toFixed(4), 'at estimate': metrics.atEstimate };
}

function print(report: JudgeReport): void {
  const { experiment, passMark, maxUsd, halves, total } = report;
  console.log(`Haiku Relevance check on ${total.items} labelled Items: model ${report.model}, prompt ${report.promptVersion}, thinking ${experiment.thinking}, max_tokens ${experiment.maxTokens}; pass mark ${passMark}; budget $${maxUsd}.`);
  for (const half of HALVES) {
    console.log(`\n${half} half: ${halves[half].scored} of ${halves[half].items} Items scored`);
    printCurve(halves[half]);
  }
  console.log(`\ntotal: ${total.scored} of ${total.items} Items scored`);
  printCurve(total);
  console.log('\ncounts');
  console.table([...HALVES.map(half => counts(half, halves[half])), counts('total', total)]);
  for (const half of HALVES) {
    const wrong = wrongAnswers(report.items, half, passMark);
    const lost = wrong.filter(answer => answer.lost).length;
    const summary = `${wrong.length - lost} off-topic kept, ${lost} on-topic lost`;
    if (half === 'check') { console.log(`\ncheck half at pass mark ${passMark}: ${summary}. Not listed, so that nobody tunes on it.`); continue; }
    console.log(`\ntune half at pass mark ${passMark}: ${summary}`);
    for (const { score, sourceName, title, lost: isLost } of wrong) console.log(`  ${String(score).padStart(3)}  ${sourceName}  ${title}${isLost ? ' (on-topic, lost)' : ' (off-topic, kept)'}`);
  }
  const reasons = new Map<string, number>();
  for (const { answer } of report.items) if (answer && answer.kind !== 'score') reasons.set(answer.reason, (reasons.get(answer.reason) ?? 0) + 1);
  if (reasons.size) { console.log('\nreasons'); console.table([...reasons].map(([reason, count]) => ({ reason, count }))); }
  if (total.notCalled) console.log(`\n${total.notCalled} Items were not called: the spend stop held them back.`);
}

async function main(argv: readonly string[]): Promise<void> {
  const flags = parseFlags(argv);
  if (flags.db && flags.dump) throw new Error('give either --db or --dump');
  if (!flags.labels) throw new Error('--labels is required');
  const maxUsd = Number(flags['max-usd']);
  if (flags['max-usd'] === undefined || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error('--max-usd is required, as a positive number of dollars');
  const experiment = parseExperiment(flags);
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required');
  const gatewayToken = process.env.AI_GATEWAY_TOKEN;
  const call = haikuCall({ ...await gatewayRoute(), apiKey, ...(gatewayToken ? { gatewayToken } : {}), fetch: (input, init) => fetch(input, init) });
  const labels = parseLabels(await readFile(resolve(flags.labels), 'utf8'));
  const db = flags.db ? new DatabaseSync(resolve(flags.db), { readOnly: true }) : openDump(await readFile(resolve(flags.dump ?? DEFAULT_DUMP), 'utf8'));
  const mark = passMark(db);
  const rows = labels.map(label => toJudgeRow(readItem(db, label.itemId), label, experiment));
  db.close();

  const report = judgeReport(await judgeRows(rows, call, { maxUsd, concurrency: CONCURRENCY }), { experiment, passMark: mark, maxUsd });
  print(report);
  const out = flags.out ?? join(RESULT_DIR, `judge-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2));
  console.log(`\nFull result: ${out}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
