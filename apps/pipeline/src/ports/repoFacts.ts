import { SAFETY_README_LIMIT } from '../domain/safety.js';
import { HttpError, HttpRequestError, HttpTimeoutError, type Http } from '../sources/http.js';

export type RepoFacts =
  | { kind: 'facts'; stars: number; forks: number; ownerCreatedAt: number; ownerFollowers: number; readme: string | undefined }
  | { kind: 'gone' }
  | { kind: 'no_answer' };

const githubApi = 'https://api.github.com';

function headers(accept: string, token?: string): HeadersInit {
  return { Accept: accept, 'X-GitHub-Api-Version': '2026-03-10', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function isReadFailure(error: unknown): boolean {
  return error instanceof HttpTimeoutError || (error instanceof DOMException
    && ['AbortError', 'TimeoutError', 'NetworkError'].includes(error.name));
}

async function get(http: Http, path: string, accept: string, token?: string): Promise<Response | number | undefined> {
  try {
    const response = await http.fetch(`${githubApi}${path}`, { headers: headers(accept, token) });
    return response.status === 200 ? response : response.status;
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    if (error instanceof HttpRequestError || isReadFailure(error)) return undefined;
    throw error;
  }
}

async function readJson<T>(response: Response): Promise<T | undefined> {
  try {
    return await response.json() as T;
  } catch (error) {
    if (error instanceof SyntaxError || isReadFailure(error)) return undefined;
    throw error;
  }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

async function readReadme(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let remaining = SAFETY_README_LIMIT;
  try {
    while (remaining > 0) {
      const chunk = await reader.read();
      // UTF-8 needs at most four bytes per character, plus an optional three-byte BOM.
      const text = chunk.done ? decoder.decode() : decoder.decode(chunk.value.subarray(0, remaining * 4 + 3), { stream: true });
      const characters = [...text];
      parts.push(characters.slice(0, remaining).join(''));
      remaining -= characters.length;
      if (chunk.done) return parts.join('');
    }
    await reader.cancel();
    return parts.join('');
  } finally {
    reader.releaseLock();
  }
}

async function readOwner(http: Http, login: string, token?: string) {
  const response = await get(http, `/users/${encodeURIComponent(login)}`, 'application/vnd.github+json', token);
  if (response === undefined || typeof response === 'number') return undefined;
  const owner = await readJson<{ login?: unknown; created_at?: unknown; followers?: unknown }>(response);
  if (typeof owner?.login !== 'string' || !owner.login.trim() || typeof owner.created_at !== 'string' || !count(owner.followers)) return undefined;
  const ownerCreatedAt = Date.parse(owner.created_at);
  return Number.isFinite(ownerCreatedAt) ? { ownerCreatedAt, ownerFollowers: owner.followers } : undefined;
}

async function readRepoReadme(http: Http, path: string, token?: string): Promise<string | null | undefined> {
  const response = await get(http, `${path}/readme`, 'application/vnd.github.raw+json', token);
  if (response === 404) return undefined;
  if (response === undefined || typeof response === 'number') return null;
  try {
    return await readReadme(response);
  } catch (error) {
    if (isReadFailure(error)) return null;
    throw error;
  }
}

export async function readRepoFacts(repo: string, http: Http, token?: string): Promise<RepoFacts> {
  const path = `/repos/${repo.split('/').map(encodeURIComponent).join('/')}`;
  const response = await get(http, path, 'application/vnd.github+json', token);
  if (response === undefined) return { kind: 'no_answer' };
  if (typeof response === 'number') return { kind: [404, 410, 451].includes(response) ? 'gone' : 'no_answer' };
  const data = await readJson<{ stargazers_count?: unknown; forks_count?: unknown; owner?: { login?: unknown } }>(response);
  const login = data?.owner?.login;
  if (typeof login !== 'string' || !login.trim() || !count(data?.stargazers_count) || !count(data?.forks_count)) return { kind: 'no_answer' };

  const [owner, readme] = await Promise.all([readOwner(http, login, token), readRepoReadme(http, path, token)]);
  if (!owner || readme === null) return { kind: 'no_answer' };
  return { kind: 'facts', stars: data.stargazers_count, forks: data.forks_count, ...owner, readme };
}
