import { feedPath, parseFeedPath, type FeedView } from '../domain/feedPath.js';
import { listFeed, type ListedStory } from '../store/readerStories.js';

export interface FeedReady {
  view: FeedView;
  stories: ListedStory[];
  heading: string;
  time: 'activity' | 'published';
  nextHref?: string;
}

export type FeedOutcome =
  | { kind: 'redirect'; location: string }
  | { kind: 'missing' }
  | { kind: 'ready'; feed: FeedReady };

function feedHeading(view: FeedView): string {
  const name = view.tab === 'hot' ? 'Hot' : 'Latest';
  const topic = view.topic ? `: ${view.topic}` : '';
  const page = view.page > 1 ? `, page ${view.page}` : '';
  return `${name}${topic}${page}`;
}

export async function loadFeed(db: D1Database, pathname: string): Promise<FeedOutcome> {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const view = parseFeedPath(path);
  if (!view) return { kind: 'missing' };
  const canonical = feedPath(view);
  if (pathname !== canonical) return { kind: 'redirect', location: canonical };

  const listed = await listFeed(db, view);
  if (view.page > 1 && listed.stories.length === 0) return { kind: 'missing' };
  return {
    kind: 'ready',
    feed: {
      view,
      stories: listed.stories,
      heading: feedHeading(view),
      time: view.tab === 'hot' ? 'activity' : 'published',
      ...(listed.hasNext ? { nextHref: feedPath({ ...view, page: view.page + 1 }) } : {}),
    },
  };
}
