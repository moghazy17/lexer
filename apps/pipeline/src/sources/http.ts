import { redactSecrets } from '../domain/redact.js';

const userAgent = 'LexerBot/1.0 (+https://lexer.news/about)';

export type FetchImplementation = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface HttpOptions {
  readonly concurrency?: number;
  readonly knownSecrets?: readonly string[];
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

export class HttpRequestError extends Error {}
export class HttpTimeoutError extends Error {}

/** A final non-success response. 304 is not an error: conditional requests return it as 'nothing new'. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string, knownSecrets: readonly string[], detail?: string) {
    super(redactSecrets(`HTTP ${status}: ${url}${detail ? ` (${detail})` : ''}`, knownSecrets));
    this.status = status;
    this.name = 'HttpError';
  }
}

/** Explicit request rejections, before a provider could deliver billable output. */
export function isFreeRejection(status: number): boolean {
  return [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(status);
}

function retryDelay(response: Response): number | undefined {
  if (response.status >= 500) return 1_000;
  if (response.status !== 429) return undefined;
  const seconds = Number(response.headers.get('Retry-After'));
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= 60 ? seconds * 1_000 : undefined;
}

/** The API's own reason for a failure (e.g. X's `client-not-enrolled`), so alerts name the cause. */
async function errorDetail(response: Response): Promise<string | undefined> {
  const body = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const reason = [parsed.reason, parsed.title, parsed.message, parsed.error].find(value => typeof value === 'string');
    if (reason) return (reason as string).slice(0, 120);
  } catch { /* not JSON: fall back to the raw text */ }
  return body.trim().slice(0, 120) || undefined;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class Http {
  readonly #fetchImpl: FetchImplementation;
  readonly #active = new Map<string, number>();
  readonly #waiting = new Map<string, (() => void)[]>();
  readonly #concurrency: number;
  readonly #knownSecrets: readonly string[];
  readonly #sleep: (milliseconds: number) => Promise<void>;

  constructor(fetchImpl: FetchImplementation, options: HttpOptions = {}) {
    // Call through a closure: workerd rejects a method-style call of the global fetch (Illegal invocation).
    this.#fetchImpl = (input, init) => fetchImpl(input, init);
    this.#concurrency = options.concurrency ?? 6;
    this.#knownSecrets = options.knownSecrets ?? [];
    this.#sleep = options.sleep ?? pause;
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    return this.#fetch(url, init, 2);
  }

  /** One attempt and no redirects, so one reservation covers one request. Workers don't support redirect: 'error'. */
  async fetchOnce(url: string, init: RequestInit = {}): Promise<Response> {
    return this.#fetch(url, { ...init, redirect: 'manual' }, 1);
  }

  async #fetch(url: string, init: RequestInit, attempts: number): Promise<Response> {
    const host = new URL(url).host;
    await this.#acquire(host);
    try {
      return await this.#request(url, init, attempts);
    } finally {
      this.#release(host);
    }
  }

  async #request(url: string, init: RequestInit, attempts: number): Promise<Response> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.#timedFetch(url, init);
      } catch (error) {
        if (attempt + 1 < attempts) {
          await this.#sleep(1_000);
          continue;
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new HttpRequestError(redactSecrets(`request failed: ${url}: ${reason}`, this.#knownSecrets), { cause: error });
      }
      if (response.ok || response.status === 304) return response;
      const delay = retryDelay(response);
      if (attempt + 1 < attempts && delay !== undefined) {
        // Free the body before the retry: an unread one stays in memory until it is collected.
        // A body that cannot be freed (its stream already failed) must not stop the retry.
        await response.body?.cancel().catch(() => undefined);
        await this.#sleep(delay);
        continue;
      }
      throw new HttpError(response.status, url, this.#knownSecrets, await errorDetail(response));
    }
    throw new Error('unreachable');
  }

  async #timedFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<Response>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new HttpTimeoutError('request timed out after 20 seconds'));
      }, 20_000);
    });
    try {
      const headers = new Headers(init.headers);
      headers.set('User-Agent', userAgent);
      return await Promise.race([this.#fetchImpl(url, { ...init, headers, signal: controller.signal }), timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  async #acquire(host: string): Promise<void> {
    if ((this.#active.get(host) ?? 0) < this.#concurrency) {
      this.#active.set(host, (this.#active.get(host) ?? 0) + 1);
      return;
    }
    await new Promise<void>((resolve) => {
      const waiting = this.#waiting.get(host) ?? [];
      waiting.push(resolve);
      this.#waiting.set(host, waiting);
    });
  }

  #release(host: string): void {
    const waiting = this.#waiting.get(host);
    const next = waiting?.shift();
    if (next) {
      next();
      return;
    }
    this.#active.set(host, (this.#active.get(host) ?? 1) - 1);
  }
}
