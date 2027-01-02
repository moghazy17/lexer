import { mkdir, readFile, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { periodFor } from '../../../apps/pipeline/src/domain/budget.js';
import { linksOnly, validateSummary, type SummaryInput, type SummaryKind } from '../../../apps/pipeline/src/domain/summary.js';
import type { SourceKind, Topic } from '../../../apps/pipeline/src/domain/types.js';
import type { AiBinding } from '../../../apps/pipeline/src/ports/embedder.js';
import { estimateFallbackNeurons, GemmaSummarizer, ModelError } from '../../../apps/pipeline/src/ports/summarizer.js';
import { buildSummaryInput, type SummaryInputItem } from '../../../apps/pipeline/src/run/summaryInput.js';
import { Http } from '../../../apps/pipeline/src/sources/http.js';
import { openDump } from './dump.js';
import { readWranglerConfig } from './wranglerConfig.js';

const RESULT_DIR = fileURLToPath(new URL('../data/', import.meta.url));
const TIMEOUT_MS = 75_000;
const KNOWN_FLAGS = ['stories', 'latest', 'max-neurons', 'dump', 'db', 'out'] as const;
type Flags = Partial<Record<typeof KNOWN_FLAGS[number], string>>;
type Selection = { stories: readonly string[] } | { latest: number };
type TrialItem = SummaryInputItem & { sourceKind: SourceKind };
type StoryRow = { kind: SummaryKind; headline: string | null; summary: string | null; topic: Topic | null; keyNames: string | null; mode: string };
type HaikuVersion = { headline: string | null; summary: string; topic: Topic | null; key_names: string[] | null };
type TrialStory = { id: string; kind: SummaryKind; haiku: HaikuVersion; items: TrialItem[] };
type SkippedStory = { id: string; reason: 'unknown_story' | 'no_haiku_summary' };
type TrialStories = { stories: TrialStory[]; skipped: SkippedStory[] };
type CalledFallback = { status: string; raw: unknown; neurons: number; estimated: boolean; period: string };
type Fallback = { status: 'spend_stop'; raw: null } | CalledFallback;
type ComparedStory = Omit<TrialStory, 'items'> & { fallback: Fallback; linksOnly: { headline: string | null } };
type TrialOptions = { ai: AiBinding; http: Http; maxNeurons: number; clock?: () => number };

class TrialError extends Error {}

function positiveInteger(value: string | undefined, flag: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new TrialError(`${flag} is required as a positive integer`);
  return number;
}

export function parseTrialFlags(argv: readonly string[]) {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 2) {
    const argument = argv[index]!;
    const key = argument.slice(2) as keyof Flags;
    if (!argument.startsWith('--') || !KNOWN_FLAGS.includes(key)) throw new TrialError('Unexpected argument');
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new TrialError(`${argument} needs a value`);
    flags[key] = value;
  }
  if (flags.db && flags.dump) throw new TrialError('Give either --db or --dump');
  if (Boolean(flags.stories) === Boolean(flags.latest)) throw new TrialError('Give either --stories or --latest');
  const stories = flags.stories?.split(',').map(id => id.trim());
  if (stories?.includes('')) throw new TrialError('--stories needs a comma-separated list of Story ids');
  const selection: Selection = stories ? { stories } : { latest: positiveInteger(flags.latest, '--latest') };
  return { selection, maxNeurons: positiveInteger(flags['max-neurons'], '--max-neurons'), db: flags.db, dump: flags.dump, out: flags.out };
}

function selectedIds(db: DatabaseSync, selection: Selection): Iterable<string> {
  if ('stories' in selection) return new Set(selection.stories);
  return (db.prepare(`SELECT id FROM stories WHERE summary_mode = 'haiku' AND summary IS NOT NULL
    ORDER BY created_at DESC, id LIMIT ?`).all(selection.latest) as { id: string }[]).map(({ id }) => id);
}

export function readTrialStories(db: DatabaseSync, selection: Selection): TrialStories {
  const storyQuery = db.prepare(`SELECT CASE WHEN verdict_kind = 'find' THEN 'find' ELSE 'other' END AS kind,
    headline, summary, topic, key_names AS keyNames, summary_mode AS mode FROM stories WHERE id = ?`);
  const itemQuery = db.prepare(`SELECT i.title, i.excerpt, i.repo, i.hf_model AS hfModel, s.kind AS sourceKind, i.source_key AS sourceKey
    FROM items i JOIN sources s ON s.id = i.source_id
    WHERE i.story_id = ? AND i.removed_at IS NULL AND i.text_cleared_at IS NULL ORDER BY i.first_seen_at, i.id`);
  const stories: TrialStory[] = [];
  const skipped: SkippedStory[] = [];
  for (const id of selectedIds(db, selection)) {
    const story = storyQuery.get(id) as StoryRow | undefined;
    if (story?.mode !== 'haiku' || story.summary === null) {
      skipped.push({ id, reason: story ? 'no_haiku_summary' : 'unknown_story' });
      continue;
    }
    const items = itemQuery.all(id) as unknown as TrialItem[];
    const haiku: HaikuVersion = { headline: story.headline, summary: story.summary, topic: story.topic,
      key_names: story.keyNames === null ? null : JSON.parse(story.keyNames) as string[] };
    stories.push({ id, kind: story.kind, haiku, items });
  }
  return { stories, skipped };
}

export function workersAiRest(options: { account: string; token: string; fetch: typeof fetch }): AiBinding {
  return {
    async run(modelName, input) {
      const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.account)}/ai/run/${modelName}`;
      const reply = await options.fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      if (!reply.ok) throw new ModelError('Workers AI HTTP error');
      const envelope = await reply.json() as { success?: unknown; result?: unknown } | null;
      if (envelope?.success !== true || envelope.result === undefined) throw new ModelError('Workers AI response unsuccessful');
      return envelope.result;
    },
  };
}

async function fallbackVersion(summarizer: GemmaSummarizer, request: { input: SummaryInput; kind: SummaryKind },
  estimate: number, period: string): Promise<CalledFallback> {
  const reply = await summarizer.summarize(request.input, request.kind).catch((error: unknown) => {
    if (!(error instanceof ModelError)) throw error;
    return undefined;
  });
  if (!reply) return { status: 'call_failed', raw: null, neurons: estimate, estimated: true, period };
  const usage = reply.neurons ?? NaN;
  const estimated = reply.neuronsEstimated !== false || !Number.isFinite(usage) || usage < 0;
  const checked = validateSummary(reply.raw, request.input, request.kind);
  const status = reply.unusable ?? (reply.invalidJson ? 'invalid_json' : checked.ok ? 'valid' : checked.code);
  return { status, raw: reply.raw ?? null, neurons: estimated ? estimate : usage, estimated, period };
}

function spendSql(period: string, neurons: number): string {
  return `INSERT INTO spend (period, service, spent, cap)
SELECT '${period}', 'workers_ai', ${neurons}, CAST(value AS REAL) FROM settings WHERE key = 'budget.workers_ai_neurons_day'
ON CONFLICT (period, service) DO UPDATE SET spent = spend.spent + excluded.spent;`;
}

function trialReport(stories: ComparedStory[], skipped: SkippedStory[], maxNeurons: number) {
  const spend = new Map<string, number>();
  const counts = { stories: stories.length, skipped: skipped.length, valid: 0, invalid: 0, failed: 0, stopped: 0,
    linksOnly: 0, noHeadline: 0, atEstimate: 0, neurons: 0 };
  for (const { fallback, linksOnly } of stories) {
    counts[linksOnly.headline === null ? 'noHeadline' : 'linksOnly']++;
    if (!('neurons' in fallback)) { counts.stopped++; continue; }
    counts[fallback.status === 'valid' ? 'valid' : fallback.status === 'call_failed' ? 'failed' : 'invalid']++;
    if (fallback.estimated) counts.atEstimate++;
    counts.neurons += fallback.neurons;
    spend.set(fallback.period, (spend.get(fallback.period) ?? 0) + fallback.neurons);
  }
  return { stories, skipped, maxNeurons, counts,
    spendSql: [...spend].filter(([, neurons]) => neurons > 0).map(([period, neurons]) => spendSql(period, neurons)) };
}

export async function runSummaryTrial(selection: TrialStories, { ai, http, maxNeurons, clock = Date.now }: TrialOptions) {
  if (!selection.stories.length) throw new TrialError('No Stories with a Haiku summary');
  const summarizer = new GemmaSummarizer(ai);
  const comparisons: ComparedStory[] = [];
  let used = 0;
  for (const { id, kind, haiku, items } of selection.stories) {
    const { input } = await buildSummaryInput({ items }, http);
    const request = { input, kind };
    const estimate = estimateFallbackNeurons(request);
    const fallback: Fallback = used + estimate <= maxNeurons
      ? await fallbackVersion(summarizer, request, estimate, periodFor('workers_ai', clock()))
      : { status: 'spend_stop', raw: null };
    if ('neurons' in fallback) used += fallback.neurons;
    comparisons.push({ id, kind, haiku, fallback, linksOnly: { headline: linksOnly(input, items)?.headline ?? null } });
  }
  return trialReport(comparisons, selection.skipped, maxNeurons);
}

function print(report: ReturnType<typeof trialReport>): void {
  console.table(report.stories.map(({ id, haiku, fallback, linksOnly }) => ({
    'Story id': id, 'Haiku Headline': haiku.headline ?? '(none)', Fallback: fallback.status,
    'Links-only Headline': linksOnly.headline ?? '(none)',
  })));
  console.table([report.counts]);
  console.log(`Neurons used: ${report.counts.neurons} (${report.counts.atEstimate} calls counted at their estimate).`);
  console.log('Nothing was written to production.');
  if (report.spendSql.length) console.log('SQL for the Admin to add this usage to spend:\n' + report.spendSql.join('\n'));
}

async function loadTrialStories(flags: ReturnType<typeof parseTrialFlags>): Promise<TrialStories> {
  const db = flags.db ? new DatabaseSync(resolve(flags.db), { readOnly: true })
    : openDump(await readFile(resolve(flags.dump ?? join(RESULT_DIR, 'dump.sql')), 'utf8'));
  try { return readTrialStories(db, flags.selection); }
  finally { db.close(); }
}

async function main(argv: readonly string[]): Promise<void> {
  const flags = parseTrialFlags(argv);
  const selection = await loadTrialStories(flags);
  for (const { id, reason } of selection.skipped) console.log(`Skipped ${id} (${reason})`);
  if (!selection.stories.length) throw new TrialError('No Stories with a Haiku summary');
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new TrialError('CLOUDFLARE_API_TOKEN is required');
  const { account_id: account } = await readWranglerConfig();
  if (typeof account !== 'string' || !account) throw new TrialError('apps/pipeline/wrangler.jsonc must set account_id');
  const ai = workersAiRest({ account, token, fetch: (input, init) => fetch(input, init) });
  const http = new Http((input, init) => fetch(input, init));
  const generatedAt = new Date().toISOString();
  const out = flags.out ?? join(RESULT_DIR, `summary-trial-${generatedAt.slice(0, 19).replaceAll(':', '-')}.json`);
  await mkdir(dirname(out), { recursive: true });
  const output = await open(out, 'wx').catch(() => { throw new TrialError('Cannot create a new summary trial output file'); });
  try {
    const report = await runSummaryTrial(selection, { ai, http, maxNeurons: flags.maxNeurons });
    print(report);
    await output.writeFile(JSON.stringify({ generatedAt, ...report }, null, 2));
    console.log(`Full result: ${out}`);
  } finally {
    await output.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof TrialError ? error.message : 'Summary trial failed while preparing or writing the comparison');
    process.exitCode = 1;
  });
}
