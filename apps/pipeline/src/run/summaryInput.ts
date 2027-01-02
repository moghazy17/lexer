import type { SummaryInput } from '../domain/summary.js';
import type { SourceKind } from '../domain/types.js';
import { SourceDeadlineError } from './errors.js';
import { Http, HttpError, HttpRequestError, HttpTimeoutError } from '../sources/http.js';

const githubApi = 'https://api.github.com';
const hnApi = 'https://hacker-news.firebaseio.com/v0/item';

export interface SummaryInputItem {
  readonly title: string;
  readonly excerpt?: string | null;
  readonly repo?: string | null;
  readonly hfModel?: string | null;
  readonly sourceKind?: SourceKind;
  readonly sourceKey?: string;
}

export interface SummaryInputStory {
  readonly items: readonly SummaryInputItem[];
}

export type SummaryInputFailure = 'readme' | 'modelCard' | 'hnComments';

export interface BuiltSummaryInput {
  readonly input: SummaryInput;
  readonly failures: readonly SummaryInputFailure[];
}

export interface SummaryInputTokens {
  readonly githubToken?: string;
  readonly hfToken?: string;
}

function truncate(text: string, limit: number): string {
  return [...text].slice(0, limit).join('');
}

function stripFrontMatter(text: string): string {
  return text.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/, '');
}

function stripHtml(text: string): string {
  return text.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

/** A Source returned data in a shape we cannot use: external, so the optional part is just absent. */
export class InvalidSourceResponseError extends Error {
  constructor(message: string) { super(message); this.name = 'InvalidSourceResponseError'; }
}

export function isOptionalInputFailure(error: unknown): boolean {
  return error instanceof HttpError || error instanceof HttpRequestError || error instanceof HttpTimeoutError || error instanceof SourceDeadlineError || error instanceof InvalidSourceResponseError || (error instanceof Error && !(error instanceof TypeError) && !(error instanceof RangeError)
    && (error.name === 'AbortError' || error.name === 'TimeoutError' || error.message === 'request timed out after 20 seconds'
      || (error.message.startsWith('request failed: ') && error.cause !== undefined) || error.message === 'Source deadline exceeded after 3 minutes'));
}

async function optional<T>(part: SummaryInputFailure, request: () => Promise<T>, failures: SummaryInputFailure[]): Promise<T | undefined> {
  try {
    return await request();
  } catch (error) {
    if (isOptionalInputFailure(error)) {
      failures.push(part);
      return undefined;
    }
    throw error;
  }
}

export async function readmeHead(repo: string, http: Http, token?: string): Promise<string | undefined> {
  try {
    const response = await http.fetch(`${githubApi}/repos/${repo}/readme`, { headers: {
      Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2026-03-10', ...(token ? { Authorization: `Bearer ${token}` } : {}),
    } });
    return truncate(await response.text(), 1_500);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return undefined;
    throw error;
  }
}

export async function modelCardHead(model: string, http: Http, token?: string): Promise<string | undefined> {
  try {
    const response = await http.fetch(`https://huggingface.co/${model}/resolve/main/README.md`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return truncate(stripFrontMatter(await response.text()), 1_500);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return undefined;
    throw error;
  }
}

interface HnItem {
  readonly kids?: readonly number[];
  readonly deleted?: boolean;
  readonly dead?: boolean;
  readonly text?: string;
}

async function hnItem(id: string | number, http: Http): Promise<HnItem> {
  const response = await http.fetch(`${hnApi}/${id}.json`);
  const payload: unknown = await response.json().catch((error: unknown) => {
    throw new InvalidSourceResponseError(`HN item response was not JSON: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new InvalidSourceResponseError('HN item response was invalid');
  const raw = payload as Record<string, unknown>;
  if (raw.kids !== undefined && (!Array.isArray(raw.kids) || !raw.kids.every(kid => typeof kid === 'number'))) {
    throw new InvalidSourceResponseError('HN item response had invalid comment ids');
  }
  return {
    ...(Array.isArray(raw.kids) ? { kids: raw.kids as number[] } : {}),
    ...(typeof raw.deleted === 'boolean' ? { deleted: raw.deleted } : {}),
    ...(typeof raw.dead === 'boolean' ? { dead: raw.dead } : {}),
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
  };
}

async function topComments(sourceKey: string, http: Http): Promise<readonly string[]> {
  const story = await hnItem(sourceKey, http);
  const comments: string[] = [];
  for (const id of story.kids ?? []) {
    if (comments.length === 3) break;
    const comment = await hnItem(id, http);
    if (!comment.deleted && !comment.dead && comment.text) comments.push(truncate(stripHtml(comment.text), 300));
  }
  return comments;
}

export async function buildSummaryInput(story: SummaryInputStory, http: Http, tokens: SummaryInputTokens = {}): Promise<BuiltSummaryInput> {
  const failures: SummaryInputFailure[] = [];
  const items = story.items.map(item => ({
    title: truncate(item.title, 1_000),
    ...(item.excerpt === null || item.excerpt === undefined ? {} : { excerpt: truncate(item.excerpt, 1_000) }),
  }));
  const repo = story.items.find(item => item.repo)?.repo;
  const model = story.items.find(item => item.hfModel)?.hfModel;
  const hn = story.items.find(item => item.sourceKind === 'hn' && item.sourceKey)?.sourceKey;
  const [readme, modelCard, comments] = await Promise.all([
    repo ? optional('readme', () => readmeHead(repo, http, tokens.githubToken), failures) : undefined,
    model ? optional('modelCard', () => modelCardHead(model, http, tokens.hfToken), failures) : undefined,
    hn ? optional('hnComments', () => topComments(hn, http), failures) : undefined,
  ]);
  return {
    input: { items, ...(readme ? { readmeHead: readme } : {}), ...(modelCard ? { modelCardHead: modelCard } : {}), ...(comments?.length ? { topComments: comments } : {}) },
    failures,
  };
}
