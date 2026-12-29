import type { Topic } from '@lexer/shared';

export interface FeedStory {
  id: string;
  headline: string;
  summary?: string;
  topic: Topic;
  /** Epoch milliseconds (UTC). */
  publishedAt: number;
}

export interface SitemapEntry {
  /** Path under the site's origin, starting with a slash. */
  path: string;
  /** Epoch milliseconds (UTC). */
  lastModified?: number;
}
