import { HttpError } from './http.js';
import { toRawItem, type FetchContext, type FetchResult, type RawItem, type Source } from './source.js';

interface Repo { readonly full_name: string; readonly html_url: string; readonly description?: string | null; readonly created_at: string; readonly stargazers_count: number }
interface SearchResponse { readonly items: readonly Repo[] }

/**
 * How many tracked repos are read at once. A Worker can have six connections waiting for response
 * headers at a time, and other Sources may be fetching too, so this leaves them two. GitHub's
 * secondary rate limits allow 100 concurrent requests and 900 points a minute per endpoint (a GET
 * costs one), so the Worker limit is the one that binds.
 */
const REPO_CONCURRENCY = 4;

function validRepo(repo: Repo | null): repo is Repo {
  return !!repo && typeof repo.full_name === 'string' && !!repo.full_name.trim() && typeof repo.html_url === 'string'
    && typeof repo.created_at === 'string' && typeof repo.stargazers_count === 'number' && Number.isFinite(repo.stargazers_count);
}

function headers(token: string): HeadersInit {
  return { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2026-03-10' };
}

/** Reads every repo with at most REPO_CONCURRENCY requests in flight. Results are settled and in input order. */
async function readRepos(repos: readonly string[], read: (repo: string) => Promise<Repo | null>): Promise<PromiseSettledResult<Repo | null>[]> {
  const results = new Array<PromiseSettledResult<Repo | null>>(repos.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < repos.length) {
      const index = next++;
      results[index] = await read(repos[index]!).then(
        (value): PromiseSettledResult<Repo | null> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseSettledResult<Repo | null> => ({ status: 'rejected', reason }),
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(REPO_CONCURRENCY, repos.length) }, worker));
  return results;
}

export class GithubSource implements Source {
  readonly id = 'github';
  readonly #token: string;

  constructor(token: string) { this.#token = token; }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const date = new Date(ctx.now - 7 * 86_400_000).toISOString().slice(0, 10);
    const repos: Repo[] = [];
    let malformed = 0;
    for (let page = 1; page <= 3; page += 1) {
      const response = await ctx.http.fetch(`https://api.github.com/search/repositories?q=created%3A%3E${date}&sort=stars&order=desc&per_page=100&page=${page}`, { headers: headers(this.#token) });
      const result = await response.json() as SearchResponse;
      const valid = result.items.filter(validRepo);
      malformed += result.items.length - valid.length;
      repos.push(...valid);
      if (result.items.length < 100) break;
    }
    const present = new Set(repos.map((repo) => repo.full_name.toLowerCase()));
    const missing = ctx.trackedRepos.filter((repo) => !present.has(repo.toLowerCase())).slice(0, 300);
    const reads = await readRepos(missing, async (trackedRepo) => {
      const response = await ctx.http.fetch(`https://api.github.com/repos/${trackedRepo}`, { headers: headers(this.#token) });
      return response.json() as Promise<Repo | null>;
    });
    const removals: string[] = [];
    for (const [index, read] of reads.entries()) {
      if (read.status === 'fulfilled') {
        if (validRepo(read.value)) repos.push(read.value); else malformed++;
      } else if (read.reason instanceof HttpError && (read.reason.status === 404 || read.reason.status === 410)) removals.push(missing[index]!.toLowerCase());
      else malformed++;
    }
    const items: RawItem[] = [];
    for (const repo of repos) {
      const sourceKey = repo.full_name.toLowerCase();
      const publishedAt = Date.parse(repo.created_at);
      const item = toRawItem({ sourceId: this.id, sourceKind: 'github', sourceKey, title: repo.full_name, excerpt: repo.description ?? undefined, url: repo.html_url, repo: sourceKey, trackedOnly: !present.has(sourceKey), publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
      if (item) items.push(item);
    }
    return { items, observations: repos.map((repo) => ({ sourceKey: repo.full_name.toLowerCase(), activity: repo.stargazers_count, raw: { stargazers_count: repo.stargazers_count } })), removals, starSnapshots: repos.map((repo) => ({ repo: repo.full_name.toLowerCase(), stars: repo.stargazers_count })), malformed, validRecords: repos.length + removals.length };
  }
}
