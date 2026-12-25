import { describe, expect, it } from 'vitest';
import repo from '../fixtures/github/repo.json';
import search from '../fixtures/github/search.json';
import { GithubSource } from '../../src/sources/github.js';
import { Http } from '../../src/sources/http.js';
import { context, fakeHttp, now, type RequestLog } from './helpers.js';

const searchUrl = 'https://api.github.com/search/repositories?q=created%3A%3E2026-10-18&sort=stars&order=desc&per_page=100&page=1';
const reposApi = 'https://api.github.com/repos/';

interface QueuedRequest {
  readonly url: string;
  reply(status: number, body: string): void;
}

/** An Http whose requests wait for the test's answer. A request is open from the call until its body has been read or cancelled. */
function queuedHttp() {
  const requests: QueuedRequest[] = [];
  const waiting: ((request: QueuedRequest) => void)[] = [];
  let open = 0;
  let peak = 0;
  const http = new Http((input) => new Promise<Response>((resolve) => {
    const url = String(input);
    open += 1;
    peak = Math.max(peak, open);
    const request: QueuedRequest = { url, reply: (status, body) => {
      const text = new TextEncoder().encode(body);
      const closed = () => { open -= 1; };
      // Nothing is pulled until the Source reads, so `closed` runs when the body is consumed.
      const stream = new ReadableStream<Uint8Array>({
        pull: (controller) => { controller.enqueue(text); controller.close(); closed(); },
        cancel: closed,
      }, { highWaterMark: 0 });
      resolve(new Response(stream, { status }));
    } };
    const settled = waiting.shift();
    if (settled) settled(request); else requests.push(request);
  }), { sleep: async () => undefined });
  return {
    http,
    /** Most requests that were open at the same time. */
    peak: () => peak,
    /** Requests not yet read or cancelled. */
    open: () => open,
    /** Resolves with the next request to arrive. */
    next: (): Promise<QueuedRequest> => new Promise((resolve) => {
      const request = requests.shift();
      if (request) resolve(request); else waiting.push(resolve);
    }),
  };
}

function repoReply(read: QueuedRequest): string {
  const name = read.url.slice(reposApi.length);
  return JSON.stringify({ ...repo, full_name: name, html_url: `https://github.com/${name}` });
}

describe('GithubSource', () => {
  it('searches the last seven days sorted by stars with 100 results per page', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search) }, requests), { now }));
    expect(requests[0]?.url).toBe(searchUrl);
  });

  it('uses search results for normalized items and star snapshots without repo calls', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search) }, requests)));
    expect(result.items[0]).toMatchObject({ sourceKey: 'acme/repo', repo: 'acme/repo' });
    expect(result.starSnapshots).toEqual([{ repo: 'acme/repo', stars: 9 }]);
    expect(requests).toHaveLength(1);
  });

  it('accepts repos whose description is null, as the live API returns', async () => {
    const withoutDescription = { items: [{ ...search.items[0], description: null }] };
    const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(withoutDescription) })));
    expect(result.items[0]).toMatchObject({ sourceKey: 'acme/repo' });
    expect(result.items[0]?.excerpt).toBeUndefined();
  });

  it('reads only tracked repositories absent from case-insensitive search results', async () => {
    const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search), 'https://api.github.com/repos/Other/Repo': JSON.stringify(repo) }), { trackedRepos: ['ACME/REPO', 'Other/Repo'] }));
    expect(result.starSnapshots).toContainEqual({ repo: 'other/repo', stars: 7 });
    expect(result.items.find(item => item.sourceKey === 'other/repo')?.trackedOnly).toBe(true);
    expect(result.items.find(item => item.sourceKey === 'acme/repo')?.trackedOnly).toBe(false);
  });

  it('turns GitHub 404s into normalized removals', async () => {
    const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search), 'https://api.github.com/repos/Gone/Repo': new Response('', { status: 404 }) }), { trackedRepos: ['Gone/Repo'] }));
    expect(result.removals).toEqual(['gone/repo']);
  });

  it('sends GitHub authentication and API-version headers', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search) }, requests)));
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer token');
    expect(requests[0]?.headers.get('x-github-api-version')).toBe('2026-03-10');
    expect(requests[0]?.headers.get('user-agent')).toBe('LexerBot/1.0 (+https://lexer.news/about)');
  });
});

it('keeps search results and other tracked repos when one tracked read fails', async () => {
  const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search),
    'https://api.github.com/repos/bad/repo': new Response('', { status: 503 }),
    'https://api.github.com/repos/Other/Repo': JSON.stringify(repo),
  }), { trackedRepos: ['bad/repo', 'Other/Repo'] }));
  expect(result.starSnapshots).toHaveLength(2);
  expect(result.malformed).toBe(1);
});

it('skips malformed search results and keeps valid repos', async () => {
  const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify({ items: [search.items[0], null, { full_name: 'bad/repo' }] }) })));
  expect(result.items).toHaveLength(1);
  expect(result.malformed).toBe(2);
});

describe('GithubSource tracked repos', () => {
  it('reads four at a time at most, and uses all four', async () => {
    const queued = queuedHttp();
    const trackedRepos = Array.from({ length: 9 }, (_, index) => `owner/repo-${index}`);
    const fetching = new GithubSource('token').fetch(context(queued.http, { trackedRepos }));
    (await queued.next()).reply(200, JSON.stringify({ items: [] }));
    for (let read = 0; read < 9; read += 1) {
      const request = await queued.next();
      request.reply(200, repoReply(request));
    }
    const result = await fetching;
    expect(queued.peak()).toBe(4);
    expect(result.starSnapshots).toHaveLength(9);
    expect(queued.open()).toBe(0);
  });

  it('keeps tracked order however responses arrive', async () => {
    const queued = queuedHttp();
    const fetching = new GithubSource('token').fetch(context(queued.http, { trackedRepos: ['One/Gone', 'two/Repo', 'Three/Gone', 'four/Repo'] }));
    (await queued.next()).reply(200, JSON.stringify(search));
    const reads = await Promise.all([queued.next(), queued.next(), queued.next(), queued.next()]);
    for (const read of [...reads].reverse()) {
      const gone = read.url.includes('Gone');
      read.reply(gone ? 404 : 200, gone ? '' : repoReply(read));
    }
    const result = await fetching;
    const names = ['acme/repo', 'two/repo', 'four/repo'];
    expect(result.items.map(item => item.sourceKey)).toEqual(names);
    expect(result.observations.map(observation => observation.sourceKey)).toEqual(names);
    expect(result.starSnapshots).toEqual([{ repo: 'acme/repo', stars: 9 }, { repo: 'two/repo', stars: 7 }, { repo: 'four/repo', stars: 7 }]);
    expect(result.removals).toEqual(['one/gone', 'three/gone']);
  });

  it('turns 404s into removals and counts 500s as malformed, without failing the Source', async () => {
    const queued = queuedHttp();
    const fetching = new GithubSource('token').fetch(context(queued.http, { trackedRepos: ['ok/repo', 'gone/repo', 'broken/repo', 'also/gone', 'also/ok'] }));
    (await queued.next()).reply(200, JSON.stringify(search));
    // Http asks for broken/repo twice: a 500 is retried once.
    for (let asked = 0; asked < 6; asked += 1) {
      const read = await queued.next();
      if (read.url.includes('broken')) read.reply(500, 'server error');
      else if (read.url.includes('gone')) read.reply(404, 'Not Found');
      else read.reply(200, repoReply(read));
    }
    const result = await fetching;
    expect(result.removals).toEqual(['gone/repo', 'also/gone']);
    expect(result.malformed).toBe(1);
    expect(result.starSnapshots).toEqual([{ repo: 'acme/repo', stars: 9 }, { repo: 'ok/repo', stars: 7 }, { repo: 'also/ok', stars: 7 }]);
    expect(result.validRecords).toBe(5);
    expect(queued.open()).toBe(0);
  });
});

it('reads at most 300 tracked repos', async () => {
  const requests: RequestLog[] = [];
  const trackedRepos = Array.from({ length: 302 }, (_, index) => `owner/repo-${index}`);
  const result = await new GithubSource('token').fetch(context(fakeHttp({ [searchUrl]: JSON.stringify(search) }, requests), { trackedRepos }));
  expect(requests).toHaveLength(301);
  expect(result.removals).toHaveLength(300);
});
