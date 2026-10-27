import type { Config, Ms } from './types.js';

export const STORY_INACTIVITY_MS = 7 * 24 * 60 * 60 * 1000;

export interface LifetimeState {
  readonly state: 'active' | 'closed';
  readonly lastActivityAt: Ms;
  readonly pinned: boolean;
  readonly contributingSourceFailed: boolean;
}

export type ActivityEvent =
  | { readonly kind: 'new_item'; readonly at: Ms }
  | { readonly kind: 'activity'; readonly at: Ms; readonly previous: number; readonly current: number };

export function advanceLifetime(story: LifetimeState, activity: readonly ActivityEvent[], now: Ms, _cfg: Config):
  { lastActivityAt: Ms; bump?: 'new_item' | 'activity'; closed: boolean } {
  if (story.state === 'closed') return { lastActivityAt: story.lastActivityAt, closed: true };
  let lastActivityAt = story.lastActivityAt;
  let bump: 'new_item' | 'activity' | undefined;
  for (const event of activity) {
    if (event.at <= story.lastActivityAt) continue;
    if (event.kind === 'activity' && event.current <= event.previous) continue;
    lastActivityAt = Math.max(lastActivityAt, event.at);
    if (event.kind === 'new_item' || !bump) bump = event.kind;
  }
  const closed = !story.contributingSourceFailed && now - lastActivityAt >= STORY_INACTIVITY_MS;
  return { lastActivityAt, ...(bump ? { bump } : {}), closed };
}
