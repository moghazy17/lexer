import { describe, expect, it } from 'vitest';
import atom from '../fixtures/rss/atom.xml?raw';
import rss from '../fixtures/rss/rss.xml?raw';
import { RssSource } from '../../src/sources/rss.js';
import { context, fakeHttp } from './helpers.js';

describe('RssSource', () => {
  it('uses guid and strips description markup from RSS 2.0', async () => {
    const result = await new RssSource({ id: 'rss:lab', url: 'https://lab.test/rss', publisher: 'lab' }).fetch(context(fakeHttp({ 'https://lab.test/rss': rss })));
    expect(result.items[0]).toMatchObject({ sourceKey: 'a', excerpt: 'Text here', publisher: 'lab' });
    expect(result.observations[0]).toMatchObject({ sourceKey: 'a', activity: 0 });
  });

  it('uses the Atom link when no guid is available', async () => {
    const result = await new RssSource({ id: 'rss:lab', url: 'https://lab.test/atom' }).fetch(context(fakeHttp({ 'https://lab.test/atom': atom })));
    expect(result.items[0]).toMatchObject({ sourceKey: 'https://example.test/a', excerpt: 'Summary' });
  });

  it('sends stored conditional validators', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new RssSource({ id: 'rss:lab', url: 'https://lab.test/rss', state: { etag: 'E', lastModified: 'L' } }).fetch(context(fakeHttp({ 'https://lab.test/rss': rss }, requests)));
    expect(requests[0]?.headers.get('if-none-match')).toBe('E');
    expect(requests[0]?.headers.get('if-modified-since')).toBe('L');
  });

  it('treats 304 as success and keeps stored validators', async () => {
    const result = await new RssSource({ id: 'rss:lab', url: 'https://lab.test/rss', state: { etag: 'E', lastModified: 'L' } }).fetch(context(fakeHttp({ 'https://lab.test/rss': new Response(null, { status: 304 }) })));
    expect(result).toMatchObject({ items: [], observations: [], state: { etag: 'E', lastModified: 'L' } });
  });
});

it('counts entries missing the required identity or title', async () => {
  const xml = '<rss><channel><item><guid>one</guid><title>Valid</title></item><item><guid>two</guid></item></channel></rss>';
  const result = await new RssSource({ id: 'rss:lab', url: 'https://lab.test/rss' }).fetch(context(fakeHttp({ 'https://lab.test/rss': xml })));
  expect(result.items).toHaveLength(1);
  expect(result.malformed).toBe(1);
});
