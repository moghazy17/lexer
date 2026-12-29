import { storyUrl } from '@lexer/shared';
import { expect, it } from 'vitest';
import { renderJsonFeed } from '../../src/feeds/jsonFeed.js';
import type { FeedStory } from '../../src/feeds/types.js';

interface JsonFeedItem {
  id: string;
  url: string;
  title: string;
  content_text: string;
  date_published: string;
  tags: string[];
}

interface JsonFeed {
  version: string;
  title: string;
  home_page_url: string;
  feed_url: string;
  language: string;
  description: string;
  items: JsonFeedItem[];
}

const oldest = Date.UTC(2026, 11, 24, 23, 0, 0);
const middle = Date.UTC(2026, 11, 27, 8, 15, 0);
const newest = Date.UTC(2026, 11, 28, 10, 30, 5);

function story(number: number, overrides: Partial<FeedStory> = {}): FeedStory {
  return {
    id: `s_01JG3Q6V8ZK4T0M2R9XW5B${String(number).padStart(4, '0')}`,
    headline: `Story ${number}`,
    summary: `Summary ${number}.`,
    topic: 'Tools',
    publishedAt: oldest,
    ...overrides,
  };
}

function feedOf(stories: readonly FeedStory[]): JsonFeed {
  return JSON.parse(renderJsonFeed(stories)) as JsonFeed;
}

it('is JSON Feed 1.1 and names the site', () => {
  const feed = feedOf([story(1)]);

  expect(feed.version).toBe('https://jsonfeed.org/version/1.1');
  expect(feed.title).toBe('Lexer');
  expect(feed.home_page_url).toBe('https://lexer.news');
  expect(feed.feed_url).toBe('https://lexer.news/feed.json');
  expect(feed.language).toBe('en');
  expect(feed.description).toMatch(/^[^\n]+\.$/);
});

it('gives every Story the same identity and link: its Story page address', () => {
  const stories = [story(1), story(2), story(3)];
  const feed = feedOf(stories);

  expect(feed.items.map(item => [item.id, item.url])).toEqual(
    stories.map(story => [storyUrl(story.id), storyUrl(story.id)]),
  );
});

it('carries the Headline, summary, Topic and Published time of each Story', () => {
  const feed = feedOf([story(1, { topic: 'Security', publishedAt: newest })]);

  expect(feed.items).toEqual([{
    id: storyUrl('s_01JG3Q6V8ZK4T0M2R9XW5B0001'),
    url: storyUrl('s_01JG3Q6V8ZK4T0M2R9XW5B0001'),
    title: 'Story 1',
    content_text: 'Summary 1.',
    date_published: '2026-12-28T10:30:05.000Z',
    tags: ['Security'],
  }]);
});

it('uses the Headline as the content when a Story has no summary', () => {
  const feed = feedOf([story(1, { summary: undefined })]);

  expect(feed.items[0]?.content_text).toBe('Story 1');
});

it('keeps a Story\'s identity when its Headline or summary changes', () => {
  const before = feedOf([story(1)]).items[0];
  const after = feedOf([story(1, { headline: 'Rewritten', summary: 'Rewritten.' })]).items[0];

  expect(after?.id).toBe(before?.id);
  expect(after?.url).toBe(before?.url);
  expect(after?.title).toBe('Rewritten');
  expect(after?.content_text).toBe('Rewritten.');
});

it('keeps the Stories in the order given', () => {
  const feed = feedOf([story(2, { publishedAt: newest }), story(1), story(3, { publishedAt: middle })]);

  expect(feed.items.map(item => item.title)).toEqual(['Story 2', 'Story 1', 'Story 3']);
});

it('has no items when there are no Stories', () => {
  expect(feedOf([]).items).toEqual([]);
});

it('carries markup and quotes as they are, because JSON escapes only what JSON needs', () => {
  const headline = '<script>alert(1)</script> & "x"';
  const rendered = renderJsonFeed([story(1, { headline, summary: 'It\'s <b>5 < 6</b>' })]);
  const item = (JSON.parse(rendered) as JsonFeed).items[0];

  expect(item?.title).toBe(headline);
  expect(item?.content_text).toBe('It\'s <b>5 < 6</b>');
  expect(rendered).toContain('"title": "<script>alert(1)</script> & \\"x\\""');
});
