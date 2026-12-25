import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareWithProduction } from './check.js';
import { loadDump, openDump, type Dump } from './dump.js';
import { measure, missedTargets, type CalibrationMetrics, type Label } from './metrics.js';
import { replayGrid, type GridPoint } from './replay.js';

const DAY_MS = 86_400_000;
const DEFAULT_REPLAY_DAYS = 14;

const HOT_PRESETS: Readonly<Record<string, GridPoint['mapKnots']>> = {
  baseline: [[0, 0], [2, 0.35], [5, 1.4], [6, 1.5]],
  gentle: [[0, 0], [2, 0.25], [5, 1.1], [6, 1.5]],
  strict: [[0, 0], [2, 0.45], [5, 1.45], [6, 1.5]],
};

const defaults = { tMatch: [0.75, 0.8, 0.85], tAnchor: [0.65, 0.7, 0.75], relevance: [0, 0.05, 0.1, 0.15], publish: [0.8, 1, 1.2], rss: [0.7, 0.9],
  presets: ['baseline', 'gentle', 'strict'] };

interface Report { readonly point: GridPoint; readonly metrics: CalibrationMetrics; readonly missed: readonly string[] }

function numberList(raw: string | undefined, fallback: readonly number[]): readonly number[] {
  if (!raw) return fallback;
  const numbers = raw.split(',').map(Number);
  if (numbers.some(number => !Number.isFinite(number))) throw new Error(`invalid numeric grid: ${raw}`);
  return numbers;
}

export function expandGrid(flags: Readonly<Record<string, string | undefined>>): GridPoint[] {
  const presets = flags['hot-presets']?.split(',').filter(Boolean) ?? defaults.presets;
  let points: Partial<GridPoint>[] = presets.map(mapPreset => {
    const mapKnots = HOT_PRESETS[mapPreset];
    if (!mapKnots) throw new Error(`unknown hot preset: ${mapPreset}`);
    return { mapPreset, mapKnots };
  });
  const axes: readonly (readonly [keyof GridPoint, readonly number[]])[] = [
    ['tMatch', numberList(flags['t-match'], defaults.tMatch)], ['tAnchor', numberList(flags['t-anchor'], defaults.tAnchor)],
    ['relevanceThreshold', numberList(flags.relevance, defaults.relevance)], ['publishBar', numberList(flags['publish-bar'], defaults.publish)],
    ['rssContribution', numberList(flags.rss, defaults.rss)],
  ];
  for (const [name, values] of axes) points = points.flatMap(point => values.map(value => ({ ...point, [name]: value })));
  return points as GridPoint[];
}

export function parseLabels(jsonl: string): Label[] {
  return jsonl.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const row = JSON.parse(line) as Record<string, unknown> | null;
    if (typeof row?.item_id !== 'string' || typeof row.story_label !== 'string' || typeof row.on_topic !== 'boolean') throw new Error(`label ${index + 1} needs item_id, story_label and on_topic`);
    if (row.boundary_pair !== undefined && typeof row.boundary_pair !== 'string') throw new Error(`label ${index + 1} has an invalid boundary_pair`);
    return { itemId: row.item_id, storyLabel: row.story_label, onTopic: row.on_topic, ...(row.boundary_pair === undefined ? {} : { boundaryPair: row.boundary_pair }) };
  });
}

function parseFlags(argv: readonly string[]): Record<string, string | undefined> {
  const flags: Record<string, string | undefined> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith('--')) throw new Error(`unexpected argument: ${argument}`);
    const key = argument.slice(2);
    flags[key] = key === 'json' || key === 'check' ? 'true' : argv[++index];
  }
  return flags;
}

function replayStart(dump: Dump, raw: string | undefined): number {
  const since = raw === undefined ? (dump.runs.at(-1)?.now ?? NaN) - DEFAULT_REPLAY_DAYS * DAY_MS : Date.parse(raw);
  if (!Number.isFinite(since)) throw new Error(raw === undefined ? 'the dump has no replayable runs' : `invalid --since date: ${raw}`);
  return since;
}

const percent = (value: number | undefined) => value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`;

function printReports(reports: readonly Report[]): void {
  console.table(reports.slice(0, 30).map(({ point, metrics, missed }) => ({ preset: point.mapPreset, tMatch: point.tMatch, tAnchor: point.tAnchor, relevance: point.relevanceThreshold,
    bar: point.publishBar, rss: point.rssContribution, matchF1: percent(metrics.matchF1), duplicates: percent(metrics.duplicateRate), offTopicRejected: percent(metrics.offTopicRejected),
    onTopicLost: percent(metrics.onTopicLost), boundary: percent(metrics.boundaryPairAccuracy), perDay: metrics.weekly ? `${metrics.weekly.min.toFixed(1)}-${metrics.weekly.max.toFixed(1)}` : 'n/a',
    missed: missed.join(', ') || 'none' })));
  const best = reports[0]!;
  console.log(`${best.metrics.labelled} labels measured; ${reports.length} points tried, up to 30 shown.`);
  console.log(best.missed.length ? 'No point meets every target. Do not apply any of these settings.' : 'Best point that meets every target:', best.missed.length ? '' : best.point);
}

async function main(argv: readonly string[]): Promise<void> {
  const flags = parseFlags(argv);
  if (!flags.labels && !flags.check) throw new Error('--labels is required, unless you run --check');
  const labels = flags.labels ? parseLabels(await readFile(resolve(flags.labels), 'utf8')) : [];
  const db = openDump(await readFile(resolve(flags.dump ?? 'tools/calibrate/data/dump.sql'), 'utf8'));
  const dump = loadDump(db);
  db.close();
  const since = replayStart(dump, flags.since);
  if (flags.check) { console.log(compareWithProduction(dump, since)); return; }
  const points = expandGrid(flags);
  const reports = replayGrid(dump, points, since).map((outcome, index): Report => {
    const metrics = measure(outcome, labels);
    return { point: points[index]!, metrics, missed: missedTargets(metrics) };
  }).sort((left, right) => left.missed.length - right.missed.length || right.metrics.matchF1 - left.metrics.matchF1
    || (right.metrics.offTopicRejected ?? 0) - (left.metrics.offTopicRejected ?? 0) || (left.metrics.onTopicLost ?? 1) - (right.metrics.onTopicLost ?? 1));
  if (flags.json) console.log(JSON.stringify(reports, null, 2)); else printReports(reports);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
