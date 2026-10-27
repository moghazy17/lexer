import type { Config, ItemFacts, Ms, Vector } from './types.js';

export const MATCH_WINDOW_MS = 72 * 60 * 60 * 1000;
export interface VersionedVector { readonly vector: Vector; readonly vectorVersion: string }
export type MatchItem = Omit<ItemFacts, 'vector'> & { readonly vector?: Vector; readonly vectorVersion: string };
export interface IdentityKey { readonly kind: 'url' | 'repo' | 'model'; readonly key: string }
export interface StoryRef { readonly id: string }
export interface StoryItemVector extends VersionedVector { readonly itemId: string; readonly at: Ms }
export interface MatchStory extends StoryRef {
  readonly state: 'active' | 'closed';
  readonly mergedInto?: string;
  readonly keys: readonly IdentityKey[];
  readonly anchor?: VersionedVector;
  readonly items: readonly StoryItemVector[];
}
interface Candidate { storyId: string; itemId: string; at: Ms; vector: Vector; anchor: Vector }
export type MatchDecision =
  | { kind: 'join'; storyId: string; via: 'identity' | 'similarity'; similarity?: number }
  | { kind: 'new'; previousStoryId?: string };

export function validateVector(value: VersionedVector, expected: string): void {
  if (value.vector.length !== 1024) throw new Error('Vector dimension must be 1024');
  if (value.vectorVersion !== expected) throw new Error('Vector version mismatch');
}

export function identityKeys(item: Pick<ItemFacts, 'canonicalUrl' | 'repo' | 'hfModel'>): IdentityKey[] {
  const keys: IdentityKey[] = [];
  if (item.canonicalUrl) keys.push({ kind: 'url', key: item.canonicalUrl });
  if (item.repo) keys.push({ kind: 'repo', key: item.repo.toLowerCase() });
  if (item.hfModel) keys.push({ kind: 'model', key: item.hfModel.toLowerCase() });
  return keys;
}

export class CandidatePool {
  private readonly activeKeys = new Map<string, StoryRef>();
  private readonly closedKeys = new Map<string, StoryRef>();
  private readonly activeVectors: Candidate[] = [];
  private readonly closedVectors: Candidate[] = [];

  constructor(stories: readonly MatchStory[], readonly now: Ms, readonly vectorVersion: string) {
    const byId = new Map(stories.map(story => [story.id, story]));
    for (const story of stories) {
      this.validateStory(story);
      const target = this.survivor(story, byId);
      this.addKeys(target, story.keys);
      if (!story.mergedInto) this.addVectors(story);
    }
  }

  private survivor(story: MatchStory, byId: ReadonlyMap<string, MatchStory>): MatchStory {
    const visited = new Set<string>();
    while (story.mergedInto) {
      if (visited.has(story.id)) throw new Error('Cyclic Story merge');
      visited.add(story.id);
      const next = byId.get(story.mergedInto);
      if (!next) throw new Error('Missing merged Story survivor');
      story = next;
    }
    return story;
  }

  private validateStory(story: MatchStory): void {
    if (story.anchor) validateVector(story.anchor, this.vectorVersion);
    for (const item of story.items) validateVector(item, this.vectorVersion);
  }

  private addKeys(story: MatchStory, keys: readonly IdentityKey[]): void {
    const index = story.state === 'active' ? this.activeKeys : this.closedKeys;
    for (const { kind, key } of keys) {
      const lookup = this.key(kind, key);
      const previous = index.get(lookup);
      if (!previous || story.id < previous.id) index.set(lookup, { id: story.id });
    }
  }

  private addVectors(story: MatchStory): void {
    if (!story.anchor) return;
    const candidates = story.state === 'active' ? this.activeVectors : this.closedVectors;
    for (const item of story.items) {
      candidates.push({ storyId: story.id, ...item, anchor: story.anchor.vector });
    }
  }

  add(story: MatchStory): void {
    this.validateStory(story);
    this.addKeys(story, story.keys);
    this.addVectors(story);
  }

  private key(kind: IdentityKey['kind'], key: string): string {
    return `${kind}:${kind === 'url' ? key : key.toLowerCase()}`;
  }

  byKey(kind: IdentityKey['kind'], key: string): StoryRef | undefined {
    return this.activeKeys.get(this.key(kind, key));
  }

  closedFor(kind: IdentityKey['kind'], key: string): StoryRef | undefined {
    return this.closedKeys.get(this.key(kind, key));
  }

  *recent(windowStart: Ms): Iterable<Candidate> {
    for (const row of this.activeVectors) {
      if (row.at >= windowStart && row.at <= this.now) yield row;
    }
  }

  *closedRecent(): Iterable<Candidate> {
    // Closed Stories retain their vectors to link a later recurrence.
    yield* this.closedVectors;
  }
}

function cosine(left: Vector, right: Vector): number {
  let sum = 0;
  for (let i = 0; i < 1024; i++) sum += left[i]! * right[i]!;
  return sum;
}

function bestSimilarity(vector: Vector, candidates: Iterable<Candidate>, cfg: Config) {
  let storyId: string | undefined;
  let bestSimilarity = -Infinity;
  for (const row of candidates) {
    const similarity = cosine(vector, row.vector);
    if (similarity < cfg.match.tMatch) continue;
    if (similarity < bestSimilarity || (similarity === bestSimilarity && storyId !== undefined && row.storyId >= storyId)) continue;
    if (cosine(vector, row.anchor) < cfg.match.tAnchor) continue;
    storyId = row.storyId;
    bestSimilarity = similarity;
  }
  return storyId === undefined ? undefined : { storyId, similarity: bestSimilarity };
}

export function decideMatch(item: MatchItem, candidates: CandidatePool, cfg: Config): MatchDecision {
  if (item.vector) validateVector({ vector: item.vector, vectorVersion: item.vectorVersion }, candidates.vectorVersion);
  const keys = identityKeys(item);
  for (const { kind, key } of keys) {
    const story = candidates.byKey(kind, key);
    if (story) return { kind: 'join', storyId: story.id, via: 'identity' };
  }
  const similar = item.vector && bestSimilarity(item.vector, candidates.recent(candidates.now - MATCH_WINDOW_MS), cfg);
  if (similar) return { kind: 'join', ...similar, via: 'similarity' };
  for (const { kind, key } of keys) {
    const story = candidates.closedFor(kind, key);
    if (story) return { kind: 'new', previousStoryId: story.id };
  }
  const previous = item.vector && bestSimilarity(item.vector, candidates.closedRecent(), cfg);
  return previous ? { kind: 'new', previousStoryId: previous.storyId } : { kind: 'new' };
}
