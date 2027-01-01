import { HttpError, HttpRequestError } from './http.js';
import { redactSecrets } from '../domain/redact.js';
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

/** Live responses say `retweet_count`; X's API schema says `repost_count`. Accept either. */
function tweetMetrics(tweet: Tweet | null): { like_count: number; repost_count: number } | undefined {
  const likes = tweet?.public_metrics?.like_count;
  const reposts = tweet?.public_metrics?.retweet_count ?? tweet?.public_metrics?.repost_count;
  return typeof likes === 'number' && typeof reposts === 'number' && Number.isFinite(likes) && Number.isFinite(reposts)
    ? { like_count: likes, repost_count: reposts } : undefined;
}

const xHosts = ['x.com', 'twitter.com'];

/** x.com, twitter.com and their subdomains (www., mobile.), not lookalikes such as notx.com. */
function isXHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return xHosts.some(domain => host === domain || host.endsWith(`.${domain}`));
}

/**
 * X lists a post's own media and any quoted post before the link the post is about, so the Item's link
 * is the first one that leaves X. The data is live: an entry of any other shape is skipped.
 */
function firstExternalUrl(entities: unknown): string | undefined {
  const urls = envelope(entities)?.urls;
  if (!Array.isArray(urls)) return undefined;
  for (const entry of urls) {
    const expanded = envelope(entry)?.expanded_url;
    if (typeof expanded !== 'string') continue;
    let url: URL;
    try { url = new URL(expanded); }
    catch { continue; }
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !isXHost(url.hostname)) return expanded;
  }
  return undefined;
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

interface XRead<T> {
  records?: T;
  costUsd?: number;
  unexpectedResponse?: string;
  error?: string;
}

function envelope(payload: unknown): Record<string, unknown> | undefined {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : undefined;
}

function parseLookup(response: Record<string, unknown> | undefined): XRead<string> | undefined {
  const id = envelope(response?.data)?.id;
  if (typeof id === 'string' && id) return { records: id, costUsd: X_USER_LOOKUP_USD };
}

function parsePosts(response: Record<string, unknown> | undefined): XRead<readonly (Tweet | null)[]> | undefined {
  if (Array.isArray(response?.data)) return { records: response.data, costUsd: response.data.length * X_POST_READ_USD };
  if (response?.data === undefined && envelope(response?.meta)?.result_count === 0) return { records: [], costUsd: 0 };
}

function rejectionReason(error: unknown, secrets: readonly string[]): string | undefined {
  const first = envelope(error);
  if (!first) return undefined;
  const title = typeof first.title === 'string' ? first.title.trim() : '';
  return title ? redactSecrets(title, secrets, 60) : 'X could not serve this account';
}

export type ReserveXAccount = (estimateUsd: number) => Promise<((adjustment: number, actualUsd: number) => Promise<void>) | undefined>;

const maxPosts = 5;
/** Unknown outcomes keep their estimates, so an outage must not work through the whole Watchlist. */
const MAX_UNKNOWN_CHARGES = 2;
const postEstimate = maxPosts * X_POST_READ_USD;

interface AccountRead {
  userId?: string;
  lookup?: XRead<string>;
  posts?: XRead<readonly (Tweet | null)[]>;
  skippedCap?: true;
}

export class XSource implements Source {
  readonly id = 'x';
  readonly #token: string;
  readonly #watchlist: readonly WatchlistState[];
  readonly #allowRead: (estimateUsd: number) => boolean;
  readonly #reserve: ReserveXAccount | undefined;
  readonly #secrets: readonly string[];

  constructor(token: string, watchlist: readonly WatchlistState[], allowRead: (estimateUsd: number) => boolean = () => true, reserve?: ReserveXAccount, secrets: readonly string[] = [token]) {
    this.#token = token;
    this.#watchlist = watchlist;
    this.#allowRead = allowRead;
    this.#reserve = reserve;
    this.#secrets = secrets;
  }

  async #read<T>(ctx: FetchContext, url: string, parse: (response: Record<string, unknown> | undefined) => XRead<T> | undefined): Promise<XRead<T>> {
    let response: Response;
    try {
      response = await ctx.http.fetchOnce(url, { headers: { Authorization: `Bearer ${this.#token}` } });
    } catch (error) {
      // X charges per resource returned, and an error status returns none.
      if (error instanceof HttpError) return { error: error.message, costUsd: 0 };
      if (error instanceof HttpRequestError) return { error: error.message };
      throw error;
    }
    const body = envelope(await response.json().catch(() => undefined));
    const noData = body?.data === undefined || (Array.isArray(body.data) && body.data.length === 0);
    if (noData && Array.isArray(body?.errors) && body.errors.length) {
      const reason = rejectionReason(body.errors[0], this.#secrets);
      if (reason) return { error: reason, costUsd: 0 };
    } else {
      const parsed = parse(body);
      if (parsed) return parsed;
    }
    const keys = Object.keys(body ?? {}).slice(0, 5)
      .map(key => /^[A-Za-z0-9_.-]{1,30}$/.test(key) ? key : 'other').join(', ');
    return { unexpectedResponse: `unexpected response (keys: ${keys || 'none'})` };
  }

  async #readAccount(ctx: FetchContext, account: WatchlistState): Promise<AccountRead> {
    let userId = account.xUserId;
    let lookup: XRead<string> | undefined;
    if (!userId) {
      if (!this.#allowRead(X_USER_LOOKUP_USD)) return { skippedCap: true };
      lookup = await this.#read(ctx, `https://api.x.com/2/users/by/username/${encodeURIComponent(account.handle)}`, parseLookup);
      userId = lookup.records;
      if (!userId) return { lookup };
    }
    if (ctx.signal?.aborted) return { lookup, userId };
    if (!this.#allowRead(postEstimate)) return { lookup, userId, skippedCap: true };
    const query = new URLSearchParams({ exclude: 'replies,retweets', max_results: String(maxPosts), 'tweet.fields': 'created_at,public_metrics,entities' });
    if (account.sinceId) query.set('since_id', account.sinceId);
    const posts = await this.#read(ctx, `https://api.x.com/2/users/${userId}/tweets?${query}`, parsePosts);
    return { lookup, userId, posts };
  }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const items: RawItem[] = [];
    const observations: FetchResult['observations'][number][] = [];
    const state: WatchlistState[] = [];
    let costUsd = 0;
    let malformed = 0;
    let validRecords = 0;
    let hasEmptyRead = false;
    let unknownCharges = 0;
    const xAccountErrors: NonNullable<FetchResult['xAccountErrors']>[number][] = [];
    const outcome = () => ({ items, observations, removals: [], costUsd, state, malformed, xAccountErrors, validRecords, hasEmptyRead });

    for (const account of this.#watchlist) {
      if (ctx.signal?.aborted) break;
      const estimate = postEstimate + (account.xUserId ? 0 : X_USER_LOOKUP_USD);
      const settle = await this.#reserve?.(estimate);
      if (this.#reserve && !settle) return { ...outcome(), skippedCap: true };
      if (ctx.signal?.aborted) {
        await settle?.(-estimate, 0);
        break;
      }
      const { lookup, posts, userId, skippedCap } = await this.#readAccount(ctx, account);
      const actual = (lookup?.costUsd ?? 0) + (posts?.costUsd ?? 0);
      const retained = (lookup ? lookup.costUsd ?? X_USER_LOOKUP_USD : 0) + (posts ? posts.costUsd ?? postEstimate : 0);
      // Once the stage has timed out, leave the reservation in place for the abandoned work.
      if (ctx.signal?.aborted) break;
      await settle?.(retained - estimate, actual);
      costUsd += actual;
      for (const read of [lookup, posts]) {
        if (read?.error) xAccountErrors.push({ handle: account.handle, message: read.error });
        if (read?.unexpectedResponse) {
          malformed++;
          xAccountErrors.push({ handle: account.handle, message: read.unexpectedResponse, unexpectedResponse: true });
        }
      }
      if (skippedCap) return { ...outcome(), skippedCap: true };
      if ((lookup && lookup.costUsd === undefined) || (posts && posts.costUsd === undefined)) unknownCharges++;
      // An unfinished Watchlist with retained estimates must still trigger failure alerts if no valid posts came back.
      if (unknownCharges === MAX_UNKNOWN_CHARGES) return { ...outcome(), hasEmptyRead: false };
      if (!posts?.records || !userId) continue;
      const data = posts.records;
      // A quiet account confirms that X is reachable even when another account cannot be read.
      if (data.length === 0) hasEmptyRead = true;
      // Stop here if the response shape changed, or every run would buy the whole Watchlist again for nothing.
      if (data.length && data.every(tweet => !tweetMetrics(tweet) || !tweet?.created_at)) {
        const error = new Error('X posts missing public_metrics or created_at');
        throw new XPartialFetchError(error.message, outcome(), error);
      }
      let sinceId = account.sinceId;
      for (const tweet of data) {
        const metrics = tweetMetrics(tweet);
        if (!validTweet(tweet) || !metrics) { malformed++; continue; }
        validRecords++;
        if (!sinceId || BigInt(tweet.id) > BigInt(sinceId)) sinceId = tweet.id;
        if (ctx.known(tweet.id)) continue;
        const publishedAt = Date.parse(tweet.created_at);
        const item = toRawItem({ sourceId: this.id, sourceKind: 'x', sourceKey: tweet.id, title: tweet.text, url: firstExternalUrl(tweet.entities) ?? `https://x.com/${account.handle}/status/${tweet.id}`, author: account.handle, publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
        if (item) items.push(item);
        observations.push({ sourceKey: tweet.id, activity: metrics.like_count + 2 * metrics.repost_count, raw: metrics });
      }
      state.push({ handle: account.handle, xUserId: userId, ...(sinceId ? { sinceId } : {}) });
    }
    return outcome();
  }
}
