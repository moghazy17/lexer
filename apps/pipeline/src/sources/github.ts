import { HttpError } from './http.js';
import { toRawItem, type FetchContext, type FetchResult, type RawItem, type Source } from './source.js';

interface Repo { readonly full_name: string; readonly html_url: string; readonly description?: string | null; readonly created_at: string; readonly stargazers_count: number }
interface SearchResponse { readonly items: readonly Repo[] }

function headers(token: string): HeadersInit {
  return { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2026-03-10' };
}

export class GithubSource implements Source {
  readonly id = 'github';
  readonly #token: string;

  constructor(token: string) { this.#token = token; }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const date = new Date(ctx.now - 7 * 86_400_000).toISOString().slice(0, 10);
    const repos: Repo[] = [];
    for (let page = 1; page <= 3; page += 1) {
      const response = await ctx.http.fetch(`https://api.github.com/search/repositories?q=created%3A%3E${date}&sort=stars&order=desc&per_page=100&page=${page}`, { headers: headers(this.#token) });
      const result = await response.json() as SearchResponse;
      repos.push(...result.items);
      if (result.items.length < 100) break;
    }
    const present = new Set(repos.map((repo) => repo.full_name.toLowerCase()));
    const removals: string[] = [];
    for (const trackedRepo of ctx.trackedRepos.filter((repo) => !present.has(repo.toLowerCase())).slice(0, 300)) {
      try {
        const response = await ctx.http.fetch(`https://api.github.com/repos/${trackedRepo}`, { headers: headers(this.#token) });
        repos.push(await response.json() as Repo);
      } catch (error) {
        if (error instanceof HttpError && (error.status === 404 || error.status === 410)) removals.push(trackedRepo.toLowerCase());
        else throw error;
      }
    }
    const items: RawItem[] = [];
    for (const repo of repos) {
      const sourceKey = repo.full_name.toLowerCase();
      const publishedAt = Date.parse(repo.created_at);
      const item = toRawItem({ sourceId: this.id, sourceKey, title: repo.full_name, excerpt: repo.description ?? undefined, url: repo.html_url, repo: sourceKey, publishedAt: Number.isNaN(publishedAt) ? undefined : publishedAt });
      if (item) items.push(item);
    }
    return { items, observations: repos.map((repo) => ({ sourceKey: repo.full_name.toLowerCase(), activity: repo.stargazers_count, raw: { stargazers_count: repo.stargazers_count } })), removals, starSnapshots: repos.map((repo) => ({ repo: repo.full_name.toLowerCase(), stars: repo.stargazers_count })) };
  }
}
