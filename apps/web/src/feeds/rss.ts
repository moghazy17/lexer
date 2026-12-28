import { storyUrl } from '@lexer/shared';
import { escapeXml } from './escapeXml.js';
import { siteDescription, siteOrigin, siteTitle } from './site.js';
import type { FeedStory } from './types.js';

const feedUrl = `${siteOrigin}/feed.xml`;

/** RSS 2.0 for the given Stories, in the order given. */
export function renderRss(stories: readonly FeedStory[]): string {
  const publishedTimes = stories.map(story => story.publishedAt);
  const lastBuildDate = publishedTimes.length === 0
    ? ''
    : `\n    <lastBuildDate>${new Date(Math.max(...publishedTimes)).toUTCString()}</lastBuildDate>`;
  const items = stories.length === 0 ? '' : `\n${stories.map(rssItem).join('\n')}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(siteTitle)}</title>
    <link>${escapeXml(siteOrigin)}</link>
    <description>${escapeXml(siteDescription)}</description>
    <language>en</language>${lastBuildDate}
    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />${items}
  </channel>
</rss>
`;
}

function rssItem(story: FeedStory): string {
  const url = escapeXml(storyUrl(story.id));
  const lines = [
    '    <item>',
    `      <title>${escapeXml(story.headline)}</title>`,
    `      <link>${url}</link>`,
    `      <guid isPermaLink="true">${url}</guid>`,
    `      <pubDate>${new Date(story.publishedAt).toUTCString()}</pubDate>`,
    `      <category>${escapeXml(story.topic)}</category>`,
  ];
  if (story.summary !== undefined) {
    lines.push(`      <description>${escapeXml(story.summary)}</description>`);
  }
  lines.push('    </item>');
  return lines.join('\n');
}
