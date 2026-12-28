import { describe, expect, it } from 'vitest';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { sanitizeGithubSearch, sanitizeHfModels, sanitizeHnItem, sanitizeHfPapers, sanitizeRss, sanitizeXPosts } from '../../scripts/sanitizeFixture.js';

interface Entry { readonly [name: string]: unknown }
interface Channel { readonly [name: string]: unknown }

/** Parses the way the adapter does. */
function channel(xml: string): Channel {
  return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(xml).rss.channel as Channel;
}

/** The channel's entries. One entry comes back as an object, so it is wrapped the way the adapter wraps it. */
function entries(xml: string): readonly Entry[] {
  const item: unknown = channel(xml).item;
  return (Array.isArray(item) ? item : [item]) as readonly Entry[];
}

describe('allow-listed JSON', () => {
  it('drops every field outside the list, and a listed field whose value is nested', () => {
    expect(sanitizeHnItem({ id: 1, type: 'story', title: 'Show HN', url: 'https://example.test/1', time: 1_700_000_000, score: 2, descendants: 3,
      by: 'someone', kids: [4], text: 'comment', parts: [5] }))
      .toEqual({ id: 1, type: 'story', title: 'Show HN', url: 'https://example.test/1', time: 1_700_000_000, score: 2, descendants: 3 });
    expect(sanitizeHnItem({ id: 1, title: { html: 'nested' }, url: ['https://example.test'] })).toEqual({ id: 1 });
    expect(sanitizeHnItem(null)).toBeNull();
    expect(sanitizeHfPapers([{ paper: { id: '1', title: 'Paper', upvotes: 4, publishedAt: '2026-10-25T00:00:00.000Z', githubRepo: 'acme/repo' },
      authors: [{ name: 'Ada' }], abstract: 'text', ai_summary: 'text', numComments: 2 }])).toEqual([{ paper: { id: '1', title: 'Paper', upvotes: 4,
      publishedAt: '2026-10-25T00:00:00.000Z', githubRepo: 'acme/repo' } }]);
    expect(sanitizeXPosts({ data: [{ id: '12', text: 't'.repeat(150), created_at: '2026-10-25T12:00:00.000Z', public_metrics: { like_count: 2, retweet_count: 3, impression_count: 9 },
      entities: { urls: [{ expanded_url: 'https://example.test/a', url: 'https://t.co/x' }], mentions: [{ username: 'bob' }] } }], includes: { users: [] }, meta: {} }))
      .toEqual({ data: [{ id: '12', text: 't'.repeat(100), created_at: '2026-10-25T12:00:00.000Z', public_metrics: { like_count: 2, retweet_count: 3 },
        entities: { urls: [{ expanded_url: 'https://example.test/a' }] } }] });
  });

  it('keeps the first three records, with text cut to 100 characters', () => {
    const records = ['one', 'two', 'three', 'four'].map((name) => ({ full_name: name, html_url: `https://github.com/${name}`, created_at: '2026-10-25T00:00:00Z', stargazers_count: 1, description: `${name} ${'d'.repeat(200)}`, owner: { avatar_url: 'https://example.test/a.png' } }));
    const { items } = sanitizeGithubSearch({ total_count: 4, incomplete_results: false, items: records });
    expect(items.map((repo) => repo.full_name)).toEqual(['one', 'two', 'three']);
    expect(items[0]?.description).toBe(`one ${'d'.repeat(96)}`);
    expect(sanitizeHfModels([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]).map((model) => model.id)).toEqual(['a', 'b', 'c']);
  });

  it('refuses a response whose shape changed instead of recording it as an empty one', () => {
    expect(() => sanitizeHfModels({ error: 'Not Found' })).toThrow('hf-models: expected a list');
  });
});

const item = (number: number): string => `
  <item>
    <title><![CDATA[Post ${number} <b>&amp;</b>]]></title>
    <link>https://lab.test/${number}</link>
    <dc:creator><![CDATA[Ada Lovelace]]></dc:creator>
    <description><![CDATA[<p>${'a'.repeat(150)}</p>]]></description>
    <content:encoded><![CDATA[<p>THE ARTICLE BODY</p>]]></content:encoded>
    <media:thumbnail url="https://lab.test/${number}.jpg"/>
    <category>Models</category>
    <pubDate>Tue, 22 Dec 2026 16:00:00 +0000</pubDate>
    <guid isPermaLink="false">post-${number}</guid>
  </item>`;

const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>Lab &amp; Blog</title>
  <image><url>https://lab.test/logo.png</url><title>Lab &amp; Blog</title></image>${item(1)}${item(2)}${item(3)}${item(4)}
</channel>
</rss>`;

describe('sanitizeRss', () => {
  const result = sanitizeRss(feed);
  const items = entries(result);

  it('keeps the feed\'s real XML: declaration, namespaces, attributes, CDATA and entities', () => {
    expect(result).toContain('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"');
    expect(items[0]?.guid).toEqual({ '#text': 'post-1', isPermaLink: 'false' });
    // Inside CDATA an entity is literal text, which is what the adapter's parser then sees.
    expect(items[0]?.title).toBe('Post 1 <b>&amp;</b>');
    expect(result).toContain('<category>Models</category>');
  });

  it('stays parseable with CDATA and content:encoded, and loses the article body', () => {
    expect(XMLValidator.validate(result)).toBe(true);
    expect(result).not.toContain('THE ARTICLE BODY');
    expect(result).not.toContain('Ada Lovelace');
    expect(result).not.toContain('<content:encoded');
    // The description is cut to 100 characters of its content and stays CDATA.
    expect(items[0]?.description).toBe(`<p>${'a'.repeat(97)}`);
    expect(result).toContain(`<description><![CDATA[<p>${'a'.repeat(97)}]]></description>`);
  });

  it('keeps the first three Items and drops the people, media and image elements', () => {
    expect(items).toHaveLength(3);
    // The indentation of a dropped Item goes with it instead of piling up.
    expect(result).toContain('</item>\n</channel>');
    expect(items.map((entry) => entry.title)).toEqual(['Post 1 <b>&amp;</b>', 'Post 2 <b>&amp;</b>', 'Post 3 <b>&amp;</b>']);
    expect(channel(result)).not.toHaveProperty('image');
    for (const entry of items) expect(entry).not.toHaveProperty('dc:creator');
    expect(result).not.toContain('<media:');
  });

  it('never leaves half an entity where the cut falls', () => {
    const escaped = `<rss><channel><item><title>One</title><guid>1</guid><description>${'b'.repeat(95)}&#x27;${'c'.repeat(10)}</description></item></channel></rss>`;
    const kept = sanitizeRss(escaped);
    expect(XMLValidator.validate(kept)).toBe(true);
    expect(entries(kept)[0]?.description).toBe('b'.repeat(95));
  });
});
