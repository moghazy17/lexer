import type { WatchlistState } from '../store/sourcesState.js';
import { toRawItem, type FetchContext, type FetchResult, type RawItem, type Source } from './source.js';

export const X_POST_READ_USD = 0.005;
export const X_USER_LOOKUP_USD = 0.01;

interface Tweet {
  readonly id: string;
  readonly text: string;
  readonly created_at?: string;
  readonly public_metrics?: { readonly like_count?: number; readonly retweet_count?: number; readonly repost_count?: number };
  readonly entities?: { readonly urls?: readonly { readonly expanded_url?: string }[] };
}

interface TweetsResponse { readonly data?: readonly Tweet[] }
interface UserResponse { readonly data?: { readonly id: string } }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Live responses say `retweet_count`; X's API schema says `repost_count`. Accept either. */
function tweetMetrics(tweet: Tweet | null): { like_count: number; repost_count: number } | undefined {
  const likes = tweet?.public_metrics?.like_count;
  const reposts = tweet?.public_metrics?.retweet_count ?? tweet?.public_metrics?.repost_count;
  return typeof likes === 'number' && typeof reposts === 'number' && Number.isFinite(likes) && Number.isFinite(reposts)
    ? { like_count: likes, repost_count: reposts } : undefined;
}

function validTweet(tweet: Tweet | null): tweet is Tweet & { created_at: string } {
  return !!tweet && typeof tweet.id === 'string' && /^\d+$/.test(tweet.id) && typeof tweet.text === 'string' && !!tweet.text.trim()
    && typeof tweet.created_at === 'string' && Number.isFinite(Date.parse(tweet.created_at));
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
  readonly #onSpend: ((usd: number) => Promise<void>) | undefined;

  constructor(token: string, watchlist: readonly WatchlistState[], allowRead: (estimateUsd: number) => boolean = () => true, onSpend?: (usd: number) => Promise<void>) {
    this.#token = token;
    this.#watchlist = watchlist;
    this.#allowRead = allowRead;
    this.#onSpend = onSpend;
  }

  async #charge(usd: number): Promise<void> {
    if (usd > 0) await this.#onSpend?.(usd);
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
          let user: UserResponse;
          try { user = await response.json() as UserResponse; }
          catch { malformed++; continue; }
          userId = user?.data?.id;
          if (!userId) { malformed++; continue; }
          // X charges per resource returned, so a lookup that finds no user is free.
          costUsd += X_USER_LOOKUP_USD;
          await this.#charge(X_USER_LOOKUP_USD);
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
        await this.#charge(data.length * X_POST_READ_USD);
        // The response shape changed: stop here, or every run would buy the whole Watchlist again for nothing.
        if (data.length && data.every(tweet => !tweetMetrics(tweet) || !tweet.created_at)) throw new Error('X posts missing public_metrics or created_at');
        let sinceId = account.sinceId;
        for (const tweet of data) {
          const metrics = tweetMetrics(tweet);
          if (!validTweet(tweet) || !metrics) { malformed++; continue; }
          validRecords++;
          if (!sinceId || BigInt(tweet.id) > BigInt(sinceId)) sinceId = tweet.id;
          if (ctx.known(tweet.id)) continue;
          const publishedAt = Date.parse(tweet.created_at);
          const item = toRawItem({ sourceId: this.id, sourceKind: 'x', sourceKey: tweet.id, title: tweet.text, url: tweet.entities?.urls?.[0]?.expanded_url ?? `https://x.com/${account.handle}/status/${tweet.id}`, author: account.handle, publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
          if (item) items.push(item);
          observations.push({ sourceKey: tweet.id, activity: metrics.like_count + 2 * metrics.repost_count, raw: metrics });
        }
        state.push({ handle: account.handle, xUserId: userId, ...(sinceId ? { sinceId } : {}) });
      }
      return { items, observations, removals: [], costUsd, state, malformed, requestErrors, validRecords };
    } catch (error) {
      throw new XPartialFetchError(error instanceof Error ? error.message : String(error), { items, observations, removals: [], costUsd, state, malformed, requestErrors, validRecords }, error);
    }
  }
}
