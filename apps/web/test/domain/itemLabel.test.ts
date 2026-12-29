import { expect, it } from 'vitest';
import { itemLink, type StoryItem } from '../../src/domain/itemLabel.js';

const hn: StoryItem = {
  sourceKind: 'hn',
  sourceKey: '4242',
  sourceName: 'Hacker News',
  title: 'Show HN: Lexer',
  url: 'https://example.com/lexer',
};

it('labels an Item with its title and keeps an http or https link', () => {
  expect(itemLink(hn)).toEqual({
    label: 'Show HN: Lexer',
    sourceName: 'Hacker News',
    href: 'https://example.com/lexer',
    discussionHref: 'https://news.ycombinator.com/item?id=4242',
  });
});

it.each([
  ['http', 'http://example.com/post'],
  ['https', 'https://blog.example/post'],
] as const)('keeps a %s Item link', (_kind, url) => {
  expect(itemLink({ ...hn, sourceKind: 'rss', sourceKey: 'guid', url }).href).toBe(url);
});

it.each([
  ['javascript', 'javascript:alert(1)'],
  ['data', 'data:text/html,hi'],
  ['ftp', 'ftp://example.com/file'],
  ['relative', '/local/path'],
  ['credentials', 'https://user:secret@example.com/post'],
  ['user name', 'https://user@example.com/post'],
] as const)('drops a %s Item link', (_kind, url) => {
  expect(itemLink({
    sourceKind: 'rss',
    sourceKey: 'guid',
    sourceName: 'Example',
    title: 'A post',
    url,
  })).toEqual({
    label: 'A post',
    sourceName: 'Example',
  });
});

it.each([
  ['the url host when the title is empty', { title: '', url: 'https://news.example/a' }, 'news.example'],
  ['the Source name when the title and url are missing', { title: '' }, 'Ars Technica'],
] as const)('falls back to %s', (_kind, fields, label) => {
  expect(itemLink({
    sourceKind: 'rss',
    sourceKey: 'guid',
    sourceName: 'Ars Technica',
    ...fields,
  }).label).toBe(label);
});

it.each([
  ['no url', undefined],
  ['an unsafe url', 'javascript:alert(1)'],
] as const)('links a Hacker News Item with %s to its discussion', (_kind, url) => {
  expect(itemLink({
    sourceKind: 'hn',
    sourceKey: '99',
    sourceName: 'Hacker News',
    title: 'Ask HN',
    ...(url ? { url } : {}),
  })).toEqual({
    label: 'Ask HN',
    sourceName: 'Hacker News',
    href: 'https://news.ycombinator.com/item?id=99',
  });
});

it('omits the Hacker News discussion link when the key is not digits', () => {
  expect(itemLink({
    sourceKind: 'hn',
    sourceKey: 'abc',
    sourceName: 'Hacker News',
    title: 'Ask HN',
    url: 'https://example.com/ask',
  })).toEqual({
    label: 'Ask HN',
    sourceName: 'Hacker News',
    href: 'https://example.com/ask',
  });
});

it('labels an X Item by handle and links to the post, ignoring title and stored url', () => {
  expect(itemLink({
    sourceKind: 'x',
    sourceKey: '1234567890',
    sourceName: 'X',
    title: 'SECRET POST TEXT',
    url: 'https://example.com/not-the-post',
    author: 'OpenAI',
  })).toEqual({
    label: 'Post by @OpenAI on X',
    sourceName: 'X',
    href: 'https://x.com/OpenAI/status/1234567890',
  });
});

it('labels an X Item without an author as Post on X', () => {
  expect(itemLink({
    sourceKind: 'x',
    sourceKey: '1',
    sourceName: 'X',
    title: 'SECRET POST TEXT',
  })).toEqual({
    label: 'Post on X',
    sourceName: 'X',
  });
});

it.each([
  ['a handle that is too long', 'abcdefghijklmnop', '123'],
  ['a handle with a hyphen', 'open-ai', '123'],
  ['a non-digit key', 'OpenAI', '12a'],
  ['an empty key', 'OpenAI', ''],
] as const)('omits the X href for %s', (_kind, author, sourceKey) => {
  expect(itemLink({
    sourceKind: 'x',
    sourceKey,
    sourceName: 'X',
    title: 'SECRET POST TEXT',
    author,
  })).toEqual({
    label: `Post by @${author} on X`,
    sourceName: 'X',
  });
});
