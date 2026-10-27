import { describe, expect, it } from 'vitest';
import repo from '../fixtures/github/repo.json';
import search from '../fixtures/github/search.json';
import { GithubSource } from '../../src/sources/github.js';
import { context, fakeHttp, now } from './helpers.js';

const searchUrl = 'https://api.github.com/search/repositories?q=created%3A%3E2026-10-18&sort=stars&order=desc&per_page=100&page=1';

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
