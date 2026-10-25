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

  it('never exposes HN usernames', async () => {
    const result = await new HnSource().fetch(context(fakeHttp(routes())));
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
