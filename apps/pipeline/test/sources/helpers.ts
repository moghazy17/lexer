import { Http } from '../../src/sources/http.js';
import type { FetchContext } from '../../src/sources/source.js';

export const now = Date.parse('2026-10-25T12:00:00.000Z');

export interface RequestLog {
  readonly url: string;
  readonly headers: Headers;
}

export function fakeHttp(
  routes: Record<string, string | Response>,
  requests: RequestLog[] = [],
): Http {
  return new Http(async (input, init) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const route = routes[url];
    if (route instanceof Response) return route;
    return new Response(route ?? '', { status: route === undefined ? 404 : 200 });
  }, { sleep: async () => undefined });
}

export function context(http: Http, overrides: Partial<FetchContext> = {}): FetchContext {
  return {
    now,
    known: () => false,
    recheck: [],
    trackedRepos: [],
    http,
    ...overrides,
  };
}
