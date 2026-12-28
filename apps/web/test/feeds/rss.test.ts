import { storyUrl } from '@lexer/shared';
import { expect, it } from 'vitest';
import { renderRss } from '../../src/feeds/rss.js';
import type { FeedStory } from '../../src/feeds/types.js';
import { forbiddenXmlCharacters, parseXml } from './xml.js';

interface RssItem {
  title: string;
  link: string;
  guid: { '#text': string; isPermaLink: string };
  pubDate: string;
  category: string;
  description?: string;
}

interface RssChannel {
  title: string;
  link: string;
  description: string;
  language: string;
  lastBuildDate?: string;
  'atom:link': { href: string; rel: string; type: string };
  item?: RssItem[];
}

interface RssDocument {
  rss: { version: string; 'xmlns:atom': string; channel: RssChannel };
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

function channelOf(stories: readonly FeedStory[]): { xml: string; channel: RssChannel } {
  const xml = renderRss(stories);
  return { xml, channel: parseXml<RssDocument>(xml).rss.channel };
}

it('is RSS 2.0 and names the site', () => {
  const xml = renderRss([story(1)]);
  const { rss } = parseXml<RssDocument>(xml);

  expect(rss.version).toBe('2.0');
  expect(rss['xmlns:atom']).toBe('http://www.w3.org/2005/Atom');
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
});

it('gives the channel Lexer\'s name, address, a one-sentence description and its language', () => {
  const { channel } = channelOf([story(1)]);

  expect(channel.title).toBe('Lexer');
  expect(channel.link).toBe('https://lexer.news');
  expect(channel.description).toMatch(/^[^\n]+\.$/);
  expect(channel.language).toBe('en');
});

it('links the channel to the feed itself', () => {
  const { channel } = channelOf([story(1)]);

  expect(channel['atom:link']).toEqual({ href: 'https://lexer.news/feed.xml', rel: 'self', type: 'application/rss+xml' });
});

it('sets lastBuildDate to the newest Published time as an RFC 822 date in GMT', () => {
  const { channel } = channelOf([story(1, { publishedAt: oldest }), story(2, { publishedAt: newest }), story(3, { publishedAt: middle })]);

  expect(channel.lastBuildDate).toBe('Mon, 28 Dec 2026 10:30:05 GMT');
});

it('leaves lastBuildDate out when there are no Stories', () => {
  const { xml, channel } = channelOf([]);

  expect(channel.lastBuildDate).toBeUndefined();
  expect(xml).not.toContain('lastBuildDate');
});

it('gives every Story the same permanent identity and link: its Story page address', () => {
  const stories = [story(1), story(2), story(3)];
  const { channel } = channelOf(stories);

  expect(channel.item?.map(item => [item.link, item.guid['#text'], item.guid.isPermaLink])).toEqual(
    stories.map(story => [storyUrl(story.id), storyUrl(story.id), 'true']),
  );
});

it('carries the Headline, summary, Topic and Published time of each Story', () => {
  const { channel } = channelOf([story(1, { topic: 'Security', publishedAt: newest })]);

  expect(channel.item).toEqual([{
    title: 'Story 1',
    link: storyUrl('s_01JG3Q6V8ZK4T0M2R9XW5B0001'),
    guid: { '#text': storyUrl('s_01JG3Q6V8ZK4T0M2R9XW5B0001'), isPermaLink: 'true' },
    pubDate: 'Mon, 28 Dec 2026 10:30:05 GMT',
    category: 'Security',
    description: 'Summary 1.',
  }]);
});

it('keeps a Story\'s identity when its Headline or summary changes', () => {
  const before = channelOf([story(1)]).channel.item?.[0];
  const after = channelOf([story(1, { headline: 'Rewritten', summary: 'Rewritten.' })]).channel.item?.[0];

  expect(after?.guid).toEqual(before?.guid);
  expect(after?.title).toBe('Rewritten');
});

it('leaves the description out when a Story has no summary', () => {
  const { xml, channel } = channelOf([story(1, { summary: undefined })]);

  expect(channel.item?.[0]?.description).toBeUndefined();
  expect(xml).not.toContain('<description>Summary');
  expect(xml).toContain('<category>Tools</category>');
});

it('keeps the Stories in the order given', () => {
  const { channel } = channelOf([story(2, { publishedAt: newest }), story(1), story(3, { publishedAt: middle })]);

  expect(channel.item?.map(item => item.title)).toEqual(['Story 2', 'Story 1', 'Story 3']);
});

it('stays well-formed when a Headline and summary carry markup, quotes and a forbidden character', () => {
  const headline = '<script>alert(1)</script>\u0001 & "x"';
  const summary = 'It\'s <b>5 < 6</b>\u0000';
  const { xml, channel } = channelOf([story(1, { headline, summary })]);

  expect(xml).not.toMatch(forbiddenXmlCharacters);
  expect(xml).not.toContain('<script>');
  expect(xml).toContain('<title>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;</title>');
  expect(xml).toContain('<description>It&apos;s &lt;b&gt;5 &lt; 6&lt;/b&gt;</description>');
  expect(channel.item?.[0]).toMatchObject({
    title: '<script>alert(1)</script> & "x"',
    description: 'It\'s <b>5 < 6</b>',
  });
});

it('has no items when there are no Stories', () => {
  const { xml, channel } = channelOf([]);

  expect(channel.item).toBeUndefined();
  expect(xml).not.toContain('<item>');
});
