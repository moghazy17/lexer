import { XMLParser } from 'fast-xml-parser';
import { toRawItem, type FetchContext, type FetchResult, type Source } from './source.js';
import type { RssState } from '../store/sourcesState.js';

export interface RssSourceConfig { readonly id: string; readonly url: string; readonly publisher?: string; readonly state?: RssState }
function list(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value as Record<string, unknown>[] : value && typeof value === 'object' ? [value as Record<string, unknown>] : []; }
function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const values = [
    ...('#text' in value ? [String(value['#text'])] : []),
    ...Object.entries(value).flatMap(([key, part]) => key === '#text' ? [] : text(part) ?? []),
  ];
  return values.length ? values.join(' ') : undefined;
}
function link(value: unknown): string | undefined { if (typeof value === 'string') return value; for (const entry of list(value)) if (typeof entry.href === 'string' && (!entry.rel || entry.rel === 'alternate')) return entry.href; return undefined; }

export class RssSource implements Source {
  readonly id: string;
  readonly #config: RssSourceConfig;
  constructor(config: RssSourceConfig) { this.id = config.id; this.#config = config; }
  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const headers: Record<string, string> = {};
    if (this.#config.state?.etag) headers['If-None-Match'] = this.#config.state.etag;
    if (this.#config.state?.lastModified) headers['If-Modified-Since'] = this.#config.state.lastModified;
    const response = await ctx.http.fetch(this.#config.url, { headers });
    const state: RssState = { ...(this.#config.state ?? {}), ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}), ...(response.headers.get('last-modified') ? { lastModified: response.headers.get('last-modified')! } : {}) };
    if (response.status === 304) return { items: [], observations: [], removals: [], state, malformed: 0, validRecords: 0 };
    const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(await response.text()) as Record<string, unknown>;
    const entries = parsed.rss ? list((parsed.rss as Record<string, unknown>).channel).flatMap((channel) => list(channel.item)) : list((parsed.feed as Record<string, unknown> | undefined)?.entry);
    const items = entries.flatMap((entry) => {
      const url = link(entry.link);
      const key = text(entry.guid) ?? text(entry.id) ?? url;
      const title = text(entry.title);
      if (!key || !title) return [];
      const published = text(entry.pubDate) ?? text(entry.published) ?? text(entry.updated);
      const at = published ? Date.parse(published) : Number.NaN;
      const item = toRawItem({ sourceId: this.id, sourceKind: 'rss', sourceKey: key, title, excerpt: text(entry.description) ?? text(entry.summary), url, publisher: this.#config.publisher, publishedAt: Number.isNaN(at) ? undefined : at });
      return item ? [item] : [];
    });
    return { items, observations: items.map((item) => ({ sourceKey: item.sourceKey, activity: 0, raw: {} })), removals: [], state, malformed: entries.length - items.length, validRecords: items.length };
  }
}
