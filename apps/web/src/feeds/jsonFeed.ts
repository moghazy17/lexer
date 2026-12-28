import { storyUrl } from '@lexer/shared';
import { siteDescription, siteOrigin, siteTitle } from './site.js';
import type { FeedStory } from './types.js';

/** JSON Feed 1.1 for the given Stories, in the order given. */
export function renderJsonFeed(stories: readonly FeedStory[]): string {
  return JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: siteTitle,
    home_page_url: siteOrigin,
    feed_url: `${siteOrigin}/feed.json`,
    language: 'en',
    description: siteDescription,
    items: stories.map(story => {
      const url = storyUrl(story.id);
      return {
        id: url,
        url,
        title: story.headline,
        // The format requires content, so a Story without a summary carries its Headline.
        content_text: story.summary ?? story.headline,
        date_published: new Date(story.publishedAt).toISOString(),
        tags: [story.topic],
      };
    }),
  }, null, 2);
}
