import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Http } from '../src/sources/http.js';

interface RequestSpec { readonly url: string; readonly headers?: Readonly<Record<string, string>> }

function bearer(name: 'X_BEARER' | 'GITHUB_TOKEN' | 'HF_TOKEN'): Record<string, string> {
  const token = process.env[name];
  if (!token) throw new Error(`missing ${name}`);
  return { Authorization: `Bearer ${token}` };
}

function requests(source: string): readonly RequestSpec[] {
  switch (source) {
    case 'hn': return [{ url: 'https://hacker-news.firebaseio.com/v0/topstories.json' }];
    case 'hf-models': return [{ url: 'https://huggingface.co/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt', headers: bearer('HF_TOKEN') }];
    case 'hf-papers': {
      const day = new Date().toISOString().slice(0, 10);
      return [{ url: `https://huggingface.co/api/daily_papers?date=${day}&limit=100`, headers: bearer('HF_TOKEN') }];
    }
    case 'github': {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
      return [{ url: `https://api.github.com/search/repositories?q=created:%3E${weekAgo}&sort=stars&per_page=100`, headers: { ...bearer('GITHUB_TOKEN'), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' } }];
    }
    case 'x': return [{ url: 'https://api.x.com/2/users/4398626122/tweets?max_results=5&exclude=replies,retweets&tweet.fields=created_at,public_metrics,entities', headers: bearer('X_BEARER') }];
    case 'rss:openai': return [{ url: 'https://openai.com/news/rss.xml' }];
    case 'rss:deepmind': return [{ url: 'https://deepmind.google/blog/rss.xml' }];
    case 'rss:huggingface': return [{ url: 'https://huggingface.co/blog/feed.xml' }];
    case 'rss:github': return [{ url: 'https://github.blog/feed/' }];
    case 'rss:cloudflare': return [{ url: 'https://blog.cloudflare.com/rss/' }];
    default: throw new Error(`unknown source: ${source}`);
  }
}

const arguments_ = process.argv.slice(2);
const allowXSpend = arguments_.includes('--allow-x-spend');
const sourceIds = arguments_.filter((argument) => argument !== '--allow-x-spend');
if (sourceIds.length === 0) throw new Error('usage: npm run record -- <source ids> [--allow-x-spend]');
if (sourceIds.includes('x') && !allowXSpend) throw new Error('refusing x recording without --allow-x-spend');

const secrets = ['X_BEARER', 'GITHUB_TOKEN', 'HF_TOKEN'].flatMap((name) => process.env[name] ? [process.env[name]!] : []);
const http = new Http(fetch, { knownSecrets: secrets });
const date = new Date().toISOString().slice(0, 10);
for (const sourceId of sourceIds) {
  const recorded: Record<string, { status: number; headers: Record<string, string>; body: string }> = {};
  for (const request of requests(sourceId)) {
    const response = await http.fetch(request.url, { headers: request.headers });
    recorded[request.url] = { status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
  }
  const directory = join('test', 'fixtures', sourceId);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${date}.json`), `${JSON.stringify(recorded, null, 2)}\n`);
}
