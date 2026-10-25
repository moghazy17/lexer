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
    for (const account of this.#watchlist) {
      let userId = account.xUserId;
      if (!userId) {
        if (!this.#allowRead(X_USER_LOOKUP_USD)) return { items, observations, removals: [], costUsd, skippedCap: true, state };
        const response = await ctx.http.fetch(`https://api.x.com/2/users/by/username/${encodeURIComponent(account.handle)}`, { headers: { Authorization: `Bearer ${this.#token}` } });
        const user = await response.json() as UserResponse;
        userId = user.data?.id;
        costUsd += X_USER_LOOKUP_USD;
        if (!userId) continue;
      }
      if (!this.#allowRead(5 * X_POST_READ_USD)) return { items, observations, removals: [], costUsd, skippedCap: true, state };
      const query = new URLSearchParams({ exclude: 'replies,retweets', max_results: '5', 'tweet.fields': 'created_at,public_metrics,entities' });
      if (account.sinceId) query.set('since_id', account.sinceId);
      const response = await ctx.http.fetch(`https://api.x.com/2/users/${userId}/tweets?${query}`, { headers: { Authorization: `Bearer ${this.#token}` } });
      const tweets = await response.json() as TweetsResponse;
      const data = tweets.data ?? [];
      costUsd += data.length * X_POST_READ_USD;
      let sinceId = account.sinceId;
      for (const tweet of data) {
        if (!tweet.public_metrics) throw new Error('X post missing public_metrics');
        if (!tweet.created_at) throw new Error('X post missing created_at');
        if (!sinceId || BigInt(tweet.id) > BigInt(sinceId)) sinceId = tweet.id;
        const publishedAt = Date.parse(tweet.created_at);
        const item = toRawItem({ sourceId: this.id, sourceKey: tweet.id, title: tweet.text, url: tweet.entities?.urls?.[0]?.expanded_url ?? `https://x.com/${account.handle}/status/${tweet.id}`, author: account.handle, publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
        if (item && !ctx.known(tweet.id)) items.push(item);
        observations.push({ sourceKey: tweet.id, activity: tweet.public_metrics.like_count + 2 * tweet.public_metrics.repost_count, raw: { like_count: tweet.public_metrics.like_count, repost_count: tweet.public_metrics.repost_count } });
      }
      state.push({ handle: account.handle, xUserId: userId, ...(sinceId ? { sinceId } : {}) });
    }
    return { items, observations, removals: [], costUsd, state };
  }
}
