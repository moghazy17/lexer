import type { WatchlistState } from '../store/sourcesState.js';
import { toRawItem, type FetchContext, type FetchResult, type RawItem, type Source } from './source.js';

export const X_POST_READ_USD = 0.005;
export const X_USER_LOOKUP_USD = 0.01;

interface Tweet {
  readonly id: string;
  readonly text: string;
  readonly created_at?: string;
  readonly public_metrics?: { readonly like_count: number; readonly repost_count: number };
  readonly entities?: { readonly urls?: readonly { readonly expanded_url?: string }[] };
}

interface TweetsResponse { readonly data?: readonly Tweet[] }
interface UserResponse { readonly data?: { readonly id: string } }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validTweet(tweet: Tweet | null): tweet is Tweet & { created_at: string; public_metrics: NonNullable<Tweet['public_metrics']> } {
  return !!tweet && typeof tweet.id === 'string' && /^\d+$/.test(tweet.id) && typeof tweet.text === 'string' && !!tweet.text.trim()
    && typeof tweet.created_at === 'string' && Number.isFinite(Date.parse(tweet.created_at)) && !!tweet.public_metrics
    && Number.isFinite(tweet.public_metrics.like_count) && Number.isFinite(tweet.public_metrics.repost_count);
}

export class XPartialFetchError extends Error {
  constructor(message: string, readonly result: FetchResult, cause: unknown) {
    super(message, { cause });
    this.name = 'XPartialFetchError';
  }
}

export class XSource implements Source {
  readonly id = 'x';
  readonly #token: string;
  readonly #watchlist: readonly WatchlistState[];
  readonly #allowRead: (estimateUsd: number) => boolean;

  constructor(token: string, watchlist: readonly WatchlistState[], allowRead: (estimateUsd: number) => boolean = () => true) {
    this.#token = token;
    this.#watchlist = watchlist;
    this.#allowRead = allowRead;
  }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const items: RawItem[] = [];
    const observations: FetchResult['observations'][number][] = [];
    const state: WatchlistState[] = [];
    let costUsd = 0;
    let malformed = 0;
    let validRecords = 0;
    const requestErrors: string[] = [];
    try {
      for (const account of this.#watchlist) {
        let userId = account.xUserId;
        if (!userId) {
          if (!this.#allowRead(X_USER_LOOKUP_USD)) return { items, observations, removals: [], costUsd, skippedCap: true, state, malformed, requestErrors, validRecords };
          const url = `https://api.x.com/2/users/by/username/${encodeURIComponent(account.handle)}`;
          let response: Response;
          try { response = await ctx.http.fetch(url, { headers: { Authorization: `Bearer ${this.#token}` } }); }
          catch (error) { requestErrors.push(errorMessage(error)); continue; }
          costUsd += X_USER_LOOKUP_USD;
          let user: UserResponse;
          try { user = await response.json() as UserResponse; }
          catch { malformed++; continue; }
          userId = user?.data?.id;
          if (!userId) { malformed++; continue; }
        }
        if (!this.#allowRead(5 * X_POST_READ_USD)) return { items, observations, removals: [], costUsd, skippedCap: true, state, malformed, requestErrors, validRecords };
        const query = new URLSearchParams({ exclude: 'replies,retweets', max_results: '5', 'tweet.fields': 'created_at,public_metrics,entities' });
        if (account.sinceId) query.set('since_id', account.sinceId);
        let tweets: TweetsResponse;
        const url = `https://api.x.com/2/users/${userId}/tweets?${query}`;
        let response: Response;
        try { response = await ctx.http.fetch(url, { headers: { Authorization: `Bearer ${this.#token}` } }); }
        catch (error) { requestErrors.push(errorMessage(error)); continue; }
        try { tweets = await response.json() as TweetsResponse; }
        catch { malformed++; continue; }
        if (!tweets || typeof tweets !== 'object' || (tweets.data !== undefined && !Array.isArray(tweets.data))) { malformed++; continue; }
        const data = tweets.data ?? [];
        costUsd += data.length * X_POST_READ_USD;
        if (data.length && data.every(tweet => !tweet || !tweet.public_metrics || !tweet.created_at)) throw new Error('X posts missing public_metrics or created_at');
        let sinceId = account.sinceId;
        for (const tweet of data) {
          if (!validTweet(tweet)) { malformed++; continue; }
          validRecords++;
          if (!sinceId || BigInt(tweet.id) > BigInt(sinceId)) sinceId = tweet.id;
          if (ctx.known(tweet.id)) continue;
          const publishedAt = Date.parse(tweet.created_at);
          const item = toRawItem({ sourceId: this.id, sourceKind: 'x', sourceKey: tweet.id, title: tweet.text, url: tweet.entities?.urls?.[0]?.expanded_url ?? `https://x.com/${account.handle}/status/${tweet.id}`, author: account.handle, publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
          if (item) items.push(item);
          observations.push({ sourceKey: tweet.id, activity: tweet.public_metrics.like_count + 2 * tweet.public_metrics.repost_count, raw: { like_count: tweet.public_metrics.like_count, repost_count: tweet.public_metrics.repost_count } });
        }
        state.push({ handle: account.handle, xUserId: userId, ...(sinceId ? { sinceId } : {}) });
      }
      return { items, observations, removals: [], costUsd, state, malformed, requestErrors, validRecords };
    } catch (error) {
      throw new XPartialFetchError(error instanceof Error ? error.message : String(error), { items, observations, removals: [], costUsd, state, malformed, requestErrors, validRecords }, error);
    }
  }
}
