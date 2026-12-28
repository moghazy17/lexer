import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Http } from '../src/sources/http.js';
import {
  sanitizeGithubSearch, sanitizeHfModels, sanitizeHfPapers, sanitizeHnItem, sanitizeHnTopStories, sanitizeRss, sanitizeXPosts,
  type RecordedFixture,
} from './sanitizeFixture.js';

interface SourceRow { readonly id: string; readonly kind: string; readonly url?: string }

const DAY = 86_400_000;
const HN = 'https://hacker-news.firebaseio.com/v0';
/** AnthropicAI, an account on the Watchlist; the adapter builds the same URL from the account's user id. */
const X_USER = '1353836358901501952';
const sources = JSON.parse(readFileSync(join('seed', 'sources.json'), 'utf8')) as readonly SourceRow[];

function day(ms: number): string { return new Date(ms).toISOString().slice(0, 10); }

function bearer(name: 'X_BEARER' | 'GITHUB_TOKEN' | 'HF_TOKEN'): Record<string, string> {
  const token = process.env[name];
  if (!token) throw new Error(`missing ${name}`);
  return { Authorization: `Bearer ${token}` };
}

/** The raw response: callers must sanitize it before it goes into a fixture. */
async function json(http: Http, url: string, headers?: Readonly<Record<string, string>>): Promise<unknown> {
  return (await http.fetch(url, { headers })).json();
}

/** The sanitized body per URL the adapter asks for. */
type Responses = Record<string, unknown>;

async function hn(http: Http): Promise<Responses> {
  const ids = sanitizeHnTopStories(await json(http, `${HN}/topstories.json`));
  const items = await Promise.all(ids.map(async (id): Promise<readonly [string, unknown]> => [
    `${HN}/item/${id}.json`, sanitizeHnItem(await json(http, `${HN}/item/${id}.json`)),
  ]));
  return { [`${HN}/topstories.json`]: ids, ...Object.fromEntries(items) };
}

async function hfModels(http: Http): Promise<Responses> {
  const url = 'https://huggingface.co/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt';
  return { [url]: sanitizeHfModels(await json(http, url, bearer('HF_TOKEN'))) };
}

/**
 * The adapter asks for the day of `now` and the day before. A day without papers returns an empty list, mostly
 * at weekends, so `now` steps back a day at a time until a day has papers: at most 7 steps.
 */
async function hfPapers(http: Http, now: number): Promise<RecordedFixture> {
  const read = async (date: string): Promise<readonly [string, readonly unknown[]]> => {
    const url = `https://huggingface.co/api/daily_papers?date=${date}&limit=100`;
    return [url, sanitizeHfPapers(await json(http, url, bearer('HF_TOKEN')))];
  };
  for (let step = 0; step <= 7; step += 1) {
    const recordedAt = new Date(now - step * DAY).toISOString();
    const responses = await Promise.all([day(now - step * DAY), day(now - (step + 1) * DAY)].map(read));
    if (responses.some(([, papers]) => papers.length > 0)) return { recordedAt, responses: Object.fromEntries(responses) };
  }
  throw new Error('no papers in the last 7 days');
}

async function github(http: Http, now: number): Promise<Responses> {
  const url = `https://api.github.com/search/repositories?q=created%3A%3E${day(now - 7 * DAY)}&sort=stars&order=desc&per_page=100&page=1`;
  const headers = { ...bearer('GITHUB_TOKEN'), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' };
  return { [url]: sanitizeGithubSearch(await json(http, url, headers)) };
}

/** Costs money: the caller must have passed --allow-x-spend. */
async function x(http: Http): Promise<Responses> {
  const query = new URLSearchParams({ exclude: 'replies,retweets', max_results: '5', 'tweet.fields': 'created_at,public_metrics,entities' });
  const url = `https://api.x.com/2/users/${X_USER}/tweets?${query}`;
  return { [url]: sanitizeXPosts(await json(http, url, bearer('X_BEARER'))) };
}

async function rss(http: Http, sourceId: string): Promise<Responses> {
  const url = sources.find((source) => source.id === sourceId)?.url;
  if (!url) throw new Error(`no url for ${sourceId} in seed/sources.json`);
  return { [url]: sanitizeRss(await (await http.fetch(url)).text()) };
}

/** A Source's fixture, read at `now` like its adapter does or at an earlier day the Source chooses. */
type Recorder = (http: Http, now: number) => Promise<RecordedFixture>;

const atNow = (read: (http: Http, now: number) => Promise<Responses>): Recorder =>
  async (http, now) => ({ recordedAt: new Date(now).toISOString(), responses: await read(http, now) });

/** Every Source a recording covers. `x` costs money and needs --allow-x-spend. */
const recorders: Readonly<Record<string, Recorder>> = {
  hn: atNow(hn), 'hf-models': atNow(hfModels), 'hf-papers': hfPapers, github: atNow(github), x: atNow(x),
  ...Object.fromEntries(sources.filter((source) => source.kind === 'rss').map((source) => [source.id, atNow((http) => rss(http, source.id))])),
};

const arguments_ = process.argv.slice(2);
const allowXSpend = arguments_.includes('--allow-x-spend');
const sourceIds = arguments_.filter((argument) => argument !== '--allow-x-spend');
if (sourceIds.length === 0) throw new Error('usage: npm run record -- <source ids> [--allow-x-spend]');
if (sourceIds.includes('x') && !allowXSpend) throw new Error('refusing x recording without --allow-x-spend');
const unknown = sourceIds.filter((sourceId) => !Object.hasOwn(recorders, sourceId));
if (unknown.length) throw new Error(`unknown source: ${unknown.join(', ')}`);

const secrets = ['X_BEARER', 'GITHUB_TOKEN', 'HF_TOKEN'].flatMap((name) => process.env[name] ? [process.env[name]!] : []);
const http = new Http(fetch, { knownSecrets: secrets });
const now = Date.now();
const failed: string[] = [];
for (const sourceId of sourceIds) {
  try {
    const fixture = await recorders[sourceId]!(http, now);
    const file = join('test', 'fixtures', sourceId.replace(':', '-'), 'recorded.json');
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    console.log(`${file}: ${Object.keys(fixture.responses).length} response(s), ${text.length} characters, recorded at ${fixture.recordedAt}`);
  } catch (error) {
    // One failing Source must not stop the others, and must not be mistaken for a recording either.
    failed.push(sourceId);
    console.error(`${sourceId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failed.length) {
  console.error(`not recorded: ${failed.join(', ')}`);
  process.exitCode = 1;
}
