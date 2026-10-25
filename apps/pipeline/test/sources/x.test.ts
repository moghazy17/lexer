import { describe, expect, it } from 'vitest';
import missingMetrics from '../fixtures/x/missing-metrics.json';
import tweets from '../fixtures/x/tweets.json';
import user from '../fixtures/x/user.json';
import { XSource } from '../../src/sources/x.js';
import { context, fakeHttp } from './helpers.js';

const readUrl = 'https://api.x.com/2/users/42/tweets?exclude=replies%2Cretweets&max_results=5&tweet.fields=created_at%2Cpublic_metrics%2Centities&since_id=11';
const lookupUrl = 'https://api.x.com/2/users/by/username/alice';

describe('XSource', () => {
  it('uses the exact required tweet query and bearer token', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(tweets) }, requests)));
    expect(requests[0]?.url).toBe(readUrl);
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer token');
  });

  it('uses likes plus twice reposts and stores the handle', async () => {
    const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(tweets) })));
    expect(result.observations[0]).toMatchObject({ activity: 8 });
    expect(result.items[0]?.author).toBe('alice');
  });

  it('charges posts and user lookups at their documented prices', async () => {
    const result = await new XSource('token', [{ handle: 'alice', sinceId: '11' }]).fetch(context(fakeHttp({ [lookupUrl]: JSON.stringify(user), [readUrl]: JSON.stringify(tweets) })));
    expect(result.costUsd).toBeCloseTo(0.015);
  });

  it('does not return already known posts', async () => {
    const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(tweets) }), { known: (key) => key === '12' }));
    expect(result.items).toEqual([]);
  });

  it('fails loudly when public metrics are missing', async () => {
    await expect(new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(missingMetrics) })))).rejects.toThrow('public_metrics');
  });

  it('reports a cap refusal with state read so far', async () => {
    let reads = 0;
    const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }, { handle: 'bob', xUserId: '43' }], () => { reads += 1; return reads === 1; }).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(tweets) })));
    expect(result).toMatchObject({ skippedCap: true, state: [{ handle: 'alice', xUserId: '42', sinceId: '12' }] });
  });
});
