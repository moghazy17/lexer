import type { Ms, SourceId, SourceKind } from '../domain/types.js';
import type { Http } from './http.js';
import type { FetchResult, RawItem } from '../ports/source.js';
export type { FetchResult, RawItem } from '../ports/source.js';

export interface FetchContext {
  readonly signal?: AbortSignal;
  readonly now: Ms;
  readonly known: (key: string) => boolean;
  readonly recheck: readonly string[];
  readonly trackedRepos: readonly string[];
  readonly http: Http;
}

export interface Source {
  readonly id: SourceId;
  fetch(ctx: FetchContext): Promise<FetchResult>;
}

export interface RawItemInput extends Omit<RawItem, 'sourceKey' | 'title'> {
  readonly sourceKind: SourceKind;
  readonly sourceKey?: string;
  readonly title?: string;
}

function clean(value: string | undefined, limit: number): string | undefined {
  if (value === undefined) return undefined;
  const decoded = value
    .replace(/&#(x[\da-f]+|\d+);/gi, (_match, entity: string) => String.fromCodePoint(entity.startsWith('x') || entity.startsWith('X') ? Number.parseInt(entity.slice(1), 16) : Number.parseInt(entity, 10)))
    .replace(/&(amp|lt|gt|quot|#39);/gi, (_match, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity.toLowerCase()] ?? _match);
  return decoded.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

export function toRawItem(input: RawItemInput): RawItem | undefined {
  const excerpt = clean(input.excerpt, 1_000);
  const { author, sourceKind, ...item } = input;
  const sourceKey = clean(input.sourceKey, Number.MAX_SAFE_INTEGER);
  const title = clean(input.title, 300);
  if (!sourceKey || !title) return undefined;
  return {
    ...item,
    sourceKey,
    title,
    ...(excerpt === undefined ? {} : { excerpt }),
    ...(sourceKind === 'x' && author ? { author } : {}),
  };
}
