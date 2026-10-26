import { toRawItem, type FetchContext, type FetchResult, type Source } from './source.js';

const base = 'https://hacker-news.firebaseio.com/v0';
interface HnItem {
  readonly id: number;
  readonly type?: string;
  readonly title?: string;
  readonly url?: string;
  readonly time?: number;
  readonly score?: number;
  readonly descendants?: number;
  readonly dead?: boolean;
  readonly deleted?: boolean;
}

export class HnSource implements Source {
  readonly id = 'hn';
  readonly #minPoints: number;
  constructor(minPoints = 20) {
    this.#minPoints = minPoints;
  }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const ids = await (await ctx.http.fetch(`${base}/topstories.json`)).json() as number[];
    const all = [...new Set([...ids, ...ctx.recheck.map(Number)])];
    const records = await Promise.allSettled(all.map(async (id) => {
      const response = await ctx.http.fetch(`${base}/item/${id}.json`);
      return response.json() as Promise<HnItem>;
    }));
    const items = [];
    const observations = [];
    const removals = [];
    let malformed = 0;
    let validRecords = 0;
    for (const result of records) {
      if (result.status === 'rejected' || !result.value || typeof result.value !== 'object' || typeof result.value.id !== 'number') { malformed++; continue; }
      const record = result.value;
      if (!record.dead && !record.deleted && (typeof record.type !== 'string'
        || (record.type === 'story' && (typeof record.title !== 'string' || !record.title.trim())))) { malformed++; continue; }
      validRecords++;
      const key = String(record.id);
      if (record.dead || record.deleted) { if (ctx.recheck.includes(key)) removals.push(key); continue; }
      if (record.type !== 'story' || !record.title) continue;
      const activity = (record.score ?? 0) + 2 * (record.descendants ?? 0);
      if (ctx.recheck.includes(key)) {
        observations.push({
          sourceKey: key,
          activity,
          raw: { score: record.score ?? 0, descendants: record.descendants ?? 0 },
        });
      }
      if ((record.score ?? 0) < this.#minPoints) continue;
      const item = toRawItem({
        sourceId: this.id,
        sourceKey: key,
        title: record.title,
        url: record.url,
        publishedAt: record.time === undefined ? undefined : record.time * 1_000,
      });
      if (item) items.push(item);
      if (!ctx.recheck.includes(key)) {
        observations.push({
          sourceKey: key,
          activity,
          raw: { score: record.score ?? 0, descendants: record.descendants ?? 0 },
        });
      }
    }
    return { items, observations, removals, malformed, validRecords };
  }
}
