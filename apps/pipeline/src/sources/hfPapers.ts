import { toRawItem, type FetchContext, type FetchResult, type RawItem, type Source } from './source.js';
import { canonicalize } from '../domain/canonicalUrl.js';
import { HttpError } from './http.js';

interface Paper { readonly id: string; readonly title: string; readonly upvotes: number; readonly publishedAt?: string; readonly githubRepo?: string; readonly ai_summary?: string }
interface DailyPaper { readonly paper: Paper }

function day(ms: number): string { return new Date(ms).toISOString().slice(0, 10); }
function parseDate(value: string | undefined): number | undefined { const parsed = value ? Date.parse(value) : Number.NaN; return Number.isNaN(parsed) ? undefined : parsed; }

export class HfPapersSource implements Source {
  readonly id = 'hf-papers';
  readonly #token: string;
  constructor(token: string) { this.#token = token; }
  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const dates = [day(ctx.now), day(ctx.now - 86_400_000)];
    const lists = await Promise.all(dates.map(async (date) => {
      const response = await ctx.http.fetch(`https://huggingface.co/api/daily_papers?date=${date}&limit=100`, { headers: { Authorization: `Bearer ${this.#token}` } });
      return response.json() as Promise<DailyPaper[]>;
    }));
    const records: (DailyPaper | null)[] = lists.flat();
    const present = new Set(records.flatMap(record => record?.paper?.id ? [record.paper.id] : []));
    const missing = [...new Set(ctx.recheck)].filter(id => !present.has(id));
    const rechecked = await Promise.allSettled(missing.map(async id => {
      const response = await ctx.http.fetch(`https://huggingface.co/api/papers/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${this.#token}` },
      });
      return { paper: await response.json() as Paper };
    }));
    const removals: string[] = [];
    for (const [index, result] of rechecked.entries()) {
      if (result.status === 'fulfilled') records.push(result.value);
      else if (result.reason instanceof HttpError && (result.reason.status === 404 || result.reason.status === 410)) removals.push(missing[index]!);
      else records.push(null);
    }
    const valid = records.filter((record): record is DailyPaper => !!record && !!record.paper && typeof record.paper.id === 'string' && !!record.paper.id.trim()
      && typeof record.paper.title === 'string' && !!record.paper.title.trim() && typeof record.paper.upvotes === 'number' && Number.isFinite(record.paper.upvotes));
    const papers = [...new Map(valid.map(({ paper }) => [paper.id, paper])).values()];
    const items: RawItem[] = [];
    for (const paper of papers) {
      const repo = paper.githubRepo ? canonicalize(paper.githubRepo.startsWith('http') ? paper.githubRepo : `https://github.com/${paper.githubRepo}`).repo : undefined;
      const item = toRawItem({ sourceId: this.id, sourceKind: 'hf_papers', sourceKey: paper.id, title: paper.title, excerpt: paper.ai_summary, url: `https://huggingface.co/papers/${paper.id}`, repo, publishedAt: parseDate(paper.publishedAt) });
      if (item) items.push(item);
    }
    return { items, observations: papers.map((paper) => ({ sourceKey: paper.id, activity: paper.upvotes, raw: { upvotes: paper.upvotes } })), removals, githubRepos: papers.flatMap((paper) => paper.githubRepo ? [paper.githubRepo] : []), malformed: records.length - valid.length, validRecords: valid.length + removals.length };
  }
}
