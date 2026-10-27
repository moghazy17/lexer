import { describe, expect, it } from 'vitest';
import topStories from '../fixtures/hn/topstories.json';
import records from '../fixtures/hn/items.json';
import { HnSource } from '../../src/sources/hn.js';
import { context, fakeHttp } from './helpers.js';

const base = 'https://hacker-news.firebaseio.com/v0';

function routes() {
  return {
    [`${base}/topstories.json`]: JSON.stringify(topStories),
    ...Object.fromEntries(Object.entries(records).map(([id, record]) => [`${base}/item/${id}.json`, JSON.stringify(record)])),
  };
}

describe('HnSource', () => {
  it('returns only stories at or above the point floor', async () => {
    const result = await new HnSource(20).fetch(context(fakeHttp(routes())));
    expect(result.items.map((item) => item.sourceKey)).toEqual(['1']);
  });

  it('uses points plus twice descendants for activity', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes())));
    expect(result.observations).toContainEqual({ sourceKey: '1', activity: 26, raw: { score: 20, descendants: 3 } });
  });

  it('observes rechecked low-score items outside the top list', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes()), { recheck: ['6'] }));
    expect(result.observations).toContainEqual({ sourceKey: '6', activity: 7, raw: { score: 3, descendants: 2 } });
  });

  it('reports rechecked dead and deleted stories as removals', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes()), { recheck: ['4', '5'] }));
    expect(result.removals).toEqual(['4', '5']);
  });

  it('reports deletions encountered in the top list even outside active Stories', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes())));
    expect(result.removals).toEqual(['4', '5']);
  });

  it('never exposes HN usernames', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes())));
    expect(JSON.stringify(result)).not.toContain('private');
  });
});

it('keeps valid stories when an item fetch fails or is malformed', async () => {
  const result = await new HnSource().fetch(context(fakeHttp({
    [`${base}/topstories.json`]: JSON.stringify([1, 100, 101]),
    [`${base}/item/1.json`]: JSON.stringify(records['1']),
    [`${base}/item/101.json`]: 'null',
  })));
  expect(result.items.map(item => item.sourceKey)).toEqual(['1']);
  expect(result.malformed).toBe(2);
});

it('counts malformed story fields instead of treating them as valid data', async () => {
  const result = await new HnSource().fetch(context(fakeHttp({
    [`${base}/topstories.json`]: '[1,2]',
    [`${base}/item/1.json`]: '{"id":1}',
    [`${base}/item/2.json`]: '{"id":2,"type":"story","title":" "}',
  })));
  expect(result).toMatchObject({ items: [], malformed: 2, validRecords: 0 });
});
