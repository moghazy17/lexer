import { expect, it } from 'vitest';
import { readRepoFacts } from '../../src/ports/repoFacts.js';
import { Http, HttpTimeoutError } from '../../src/sources/http.js';
import recorded from '../fixtures/github/repo-facts.json';

const repo = 'former-owner/fixture-repo';
const repoPath = `/repos/${repo}`;
const ownerPath = '/users/fixture-owner';
const readmePath = `${repoPath}/readme`;
const { repo: repoAnswer, user: ownerAnswer, readme } = recorded;

function github(responses: Record<string, () => Response | Promise<Response>> = {}, requests: Request[] = []): Http {
  const answers: Record<string, () => Response | Promise<Response>> = {
    [repoPath]: () => Response.json(repoAnswer),
    [ownerPath]: () => Response.json(ownerAnswer),
    [readmePath]: () => new Response(readme),
    ...responses,
  };
  return new Http(async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    const answer = answers[new URL(request.url).pathname];
    if (!answer) throw new Error(`Unexpected GitHub request: ${request.url}`);
    return await answer();
  }, { sleep: async () => {} });
}

it('gets repo facts and starts the owner and raw README requests in parallel', async () => {
  const requests: Request[] = [];
  let readmeStarted!: () => void;
  const ready = new Promise<void>(resolve => { readmeStarted = resolve; });
  const http = github({
    [ownerPath]: async () => { await ready; return Response.json(ownerAnswer); },
    [readmePath]: () => { readmeStarted(); return new Response(readme); },
  }, requests);
  expect(await readRepoFacts(repo, http, 'fixture-token')).toEqual({
    kind: 'facts', stars: repoAnswer.stargazers_count, forks: repoAnswer.forks_count,
    ownerCreatedAt: Date.parse(ownerAnswer.created_at), ownerFollowers: ownerAnswer.followers, readme,
  });
  expect(requests.map(request => request.url)).toEqual([repoPath, ownerPath, readmePath].map(path => `https://api.github.com${path}`));
  for (const request of requests) {
    expect(request.method).toBe('GET');
    expect(request.headers.get('User-Agent')).toBe('LexerBot/1.0 (+https://lexer.news/about)');
    expect(request.headers.get('X-GitHub-Api-Version')).toBe('2026-03-10');
    expect(request.headers.get('Authorization')).toBe('Bearer fixture-token');
    expect(request.headers.get('Accept')).toBe(request.url.endsWith('/readme') ? 'application/vnd.github.raw+json' : 'application/vnd.github+json');
  }
});

it('stops reading after 50,000 characters and preserves UTF-8 across chunks', async () => {
  const prefix = `${'a'.repeat(49_999)}🦊`;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(`${prefix}tail`);
  const splitAt = encoder.encode(prefix).length - 1;
  const chunks = [bytes.slice(0, splitAt), bytes.slice(splitAt)];
  let cancelled = false;
  let reads = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(chunks[reads++]!); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  expect(await readRepoFacts(repo, github({ [readmePath]: () => new Response(stream) }))).toMatchObject({ kind: 'facts', readme: prefix });
  expect(reads).toBe(2);
  expect(cancelled).toBe(true);
});

it('returns facts without a README when GitHub returns 404 for it', async () => {
  expect(await readRepoFacts(repo, github({ [readmePath]: () => new Response(null, { status: 404 }) })))
    .toMatchObject({ kind: 'facts', readme: undefined });
});

it.each([404, 410, 451])('treats repo status %s as gone', async status => {
  const requests: Request[] = [];
  expect(await readRepoFacts(repo, github({ [repoPath]: () => new Response(null, { status }) }, requests))).toEqual({ kind: 'gone' });
  expect(requests).toHaveLength(1);
});

it.each([[repoPath, 403], [repoPath, 429], [ownerPath, 404], [readmePath, 503]] as const)
('returns no answer for %s status %s', async (path, status) => {
  expect(await readRepoFacts(repo, github({ [path]: () => new Response(null, { status }) }))).toEqual({ kind: 'no_answer' });
});

it.each([
  [repoPath, () => Response.json({ ...repoAnswer, forks_count: '15' })],
  [repoPath, () => new Response('invalid JSON')],
  [ownerPath, () => Response.json({ ...ownerAnswer, created_at: 'invalid date' })],
  [ownerPath, () => { throw new HttpTimeoutError('timed out'); }],
  [readmePath, () => new Response(null, { status: 304 })],
  [readmePath, () => new Response(new ReadableStream({
    pull(controller) { controller.error(new DOMException('timed out', 'TimeoutError')); },
  }))],
] as const)('returns no answer for an unusable response from %s', async (path, response) => {
  expect(await readRepoFacts(repo, github({ [path]: response }))).toEqual({ kind: 'no_answer' });
});

it('lets programming errors escape', async () => {
  const stream = new ReadableStream({ pull() { throw new RangeError('broken stream reader'); } });
  await expect(readRepoFacts(repo, github({ [readmePath]: () => new Response(stream) }))).rejects.toThrow(RangeError);
});
