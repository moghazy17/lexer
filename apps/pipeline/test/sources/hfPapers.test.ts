import { describe, expect, it } from 'vitest';
import papers from '../fixtures/hf-papers/papers.json';
import { HfPapersSource } from '../../src/sources/hfPapers.js';
import { context, fakeHttp, now } from './helpers.js';

const today = 'https://huggingface.co/api/daily_papers?date=2026-10-25&limit=100';
const yesterday = 'https://huggingface.co/api/daily_papers?date=2026-10-24&limit=100';

describe('HfPapersSource', () => {
  it.each([404, 410])('reports a %s during an active-paper recheck as a removal, keeping discovery data', async status => {
    const result = await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify(papers), [yesterday]: '[]',
      'https://huggingface.co/api/papers/2510.00002': new Response('', { status }),
    }), { recheck: ['2510.00002'] }));
    expect(result.removals).toEqual(['2510.00002']);
    expect(result.items).toHaveLength(1);
    expect(result.malformed).toBe(0);
  });

  it('rechecks papers outside today and yesterday without duplicating papers still in the daily lists', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const result = await new HfPapersSource('secret').fetch(context(fakeHttp({
      [today]: JSON.stringify(papers), [yesterday]: '[]',
      'https://huggingface.co/api/papers/2510.00002': JSON.stringify({ ...papers[0]!.paper, id: '2510.00002', upvotes: 15 }),
    }, requests), { recheck: ['2510.00001', '2510.00002', '2510.00002'] }));
    expect(result.observations).toContainEqual({ sourceKey: '2510.00002', activity: 15, raw: { upvotes: 15 } });
    expect(result.observations).toHaveLength(2);
    expect(requests).toHaveLength(3);
    expect(requests[2]?.headers.get('authorization')).toBe('Bearer secret');
  });

  it('reads today and yesterday UTC with limit 100', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify(papers), [yesterday]: '[]' }, requests), { now }));
    expect(requests.map((request) => request.url)).toEqual([today, yesterday]);
  });

  it('uses paper upvotes for activity', async () => {
    const result = await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify(papers), [yesterday]: '[]' })));
    expect(result.observations).toContainEqual({ sourceKey: '2510.00001', activity: 4, raw: { upvotes: 4 } });
    expect(result.items[0]?.sourceId).toBe('hf-papers');
  });

  it('returns a linked GitHub repo as a tracked-repo hint', async () => {
    const result = await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify(papers), [yesterday]: '[]' })));
    expect(result.githubRepos).toEqual(['acme/repo']);
  });

  it('deduplicates a paper present on both days', async () => {
    const result = await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify(papers), [yesterday]: JSON.stringify(papers) })));
    expect(result.items).toHaveLength(1);
  });
});

it('keeps valid papers and counts malformed records', async () => {
  const result = await new HfPapersSource('token').fetch(context(fakeHttp({ [today]: JSON.stringify([papers[0], null, { paper: {} }]), [yesterday]: '[]' })));
  expect(result.items).toHaveLength(1);
  expect(result.malformed).toBe(2);
});
