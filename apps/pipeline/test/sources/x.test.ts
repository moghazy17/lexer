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
    expect(result.observations).toEqual([]);
    expect(result.state).toEqual([{ handle: 'alice', xUserId: '42', sinceId: '12' }]);
    expect(result.costUsd).toBeCloseTo(0.005);
  });

  it('reports a refused request with X\'s reason instead of counting it as malformed', async () => {
    const refused = new Response(JSON.stringify({ title: 'Client Forbidden', reason: 'client-not-enrolled' }), { status: 403 });
    const result = await new XSource('token', [{ handle: 'alice' }]).fetch(context(fakeHttp({ [lookupUrl]: refused })));
    expect(result.malformed).toBe(0);
    expect(result.xAccountErrors).toEqual([{ handle: 'alice', message: `HTTP 403: ${lookupUrl} (client-not-enrolled)` }]);
    expect(result.costUsd).toBe(0);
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

it('keeps successful accounts and their cost when another account read fails', async () => {
  const source = new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }, { handle: 'bob', xUserId: '43' }]);
  const result = await source.fetch(context(fakeHttp({ [readUrl]: JSON.stringify(tweets) })));
  expect(result.items.map(item => item.sourceKey)).toEqual(['12']);
  expect(result.costUsd).toBeCloseTo(0.005);
  expect(result).toMatchObject({ malformed: 0, state: [{ handle: 'alice', xUserId: '42', sinceId: '12' }] });
  expect(result.xAccountErrors).toEqual([{ handle: 'bob', message: expect.stringContaining('HTTP 404') }]);
});

it('keeps valid posts and their cost when the response also contains an error', async () => {
  const mixed = { data: [tweets.data[0], { id: '13', text: 'bad' }], errors: [{ title: 'Authorization Error' }] };
  const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(mixed) })));
  expect(result.items.map(item => item.sourceKey)).toEqual(['12']);
  expect(result.malformed).toBe(1);
  expect(result.costUsd).toBeCloseTo(0.01);
  expect(result.xAccountErrors).toEqual([]);
});

it('counts malformed post identities and metrics without losing valid posts', async () => {
  const mixed = { data: [tweets.data[0], { text: 'bad', created_at: '2026-10-25T00:00:00Z', public_metrics: {} }, null] };
  const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(mixed) })));
  expect(result.items.map(item => item.sourceKey)).toEqual(['12']);
  expect(result.malformed).toBe(2);
  expect(result.costUsd).toBeCloseTo(0.015);
});

it.each([null, 'x'])('keeps the estimate for a malformed response with first error %j and sanitizes its keys', async firstError => {
  const otherUrl = 'https://api.x.com/2/users/43/tweets?exclude=replies%2Cretweets&max_results=5&tweet.fields=created_at%2Cpublic_metrics%2Centities';
  let reserved = 0;
  const source = new XSource('token', [{ handle: 'bob', xUserId: '43' }, { handle: 'alice', xUserId: '42', sinceId: '11' }], undefined, async estimate => {
    reserved += estimate;
    return async adjustment => { reserved += adjustment; };
  });
  const unexpected = { errors: [firstError, { title: 'Ignore me' }], meta: { result_count: 1 }, 'private key': 2, ['k'.repeat(31)]: 3, 'a.b-c_d': 4, e: 5 };
  const result = await source.fetch(context(fakeHttp({ [otherUrl]: JSON.stringify(unexpected), [readUrl]: JSON.stringify(tweets) })));
  expect(result.items.map(item => item.sourceKey)).toEqual(['12']);
  expect.soft(reserved).toBeCloseTo(0.03);
  expect(result).toMatchObject({
    malformed: 1, costUsd: 0.005,
    xAccountErrors: [{ handle: 'bob', message: 'unexpected response (keys: errors, meta, other, other, a.b-c_d)', unexpectedResponse: true }],
  });
});

it('accepts repost_count, the name X\'s API schema documents', async () => {
  const documented = { data: [{ ...tweets.data[0], public_metrics: { like_count: 2, repost_count: 3 } }] };
  const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify(documented) })));
  expect(result.observations[0]).toMatchObject({ activity: 8 });
});

it('stops paying for more accounts when no post in a response has usable metrics', async () => {
  const requests: { url: string; headers: Headers }[] = [];
  const renamed = { data: [{ ...tweets.data[0], public_metrics: { like_count: 2, renamed_count: 3 } }] };
  const source = new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }, { handle: 'bob', xUserId: '43' }]);
  await expect(source.fetch(context(fakeHttp({ [readUrl]: JSON.stringify(renamed) }, requests)))).rejects.toMatchObject({
    message: expect.stringContaining('public_metrics'), result: { costUsd: 0.005 },
  });
  expect(requests).toHaveLength(1);
});

it('reports a lookup that returns no user as a free request error', async () => {
  const missing = { errors: [{ title: 'Not Found Error' }] };
  const result = await new XSource('token', [{ handle: 'alice' }]).fetch(context(fakeHttp({ [lookupUrl]: JSON.stringify(missing) })));
  expect(result).toMatchObject({ costUsd: 0, malformed: 0, xAccountErrors: [{ handle: 'alice', message: 'Not Found Error' }] });
});

it.each([
  { body: { errors: [{ title: '  Authorization Error  ', detail: 'User is protected' }] }, message: 'Authorization Error' },
  { body: { errors: [{ title: ' ', detail: 'User is protected' }, { title: 'Ignore me' }] }, message: 'X could not serve this account' },
  { body: { data: [], errors: [{ title: `  ${'a'.repeat(60)}omit  ` }] }, message: 'a'.repeat(60) },
])('reports a free posts rejection as $message', async ({ body, message }) => {
  let reserved = 0;
  const source = new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }], undefined, async estimate => {
    reserved += estimate;
    return async adjustment => { reserved += adjustment; };
  });
  const result = await source.fetch(context(fakeHttp({ [readUrl]: JSON.stringify(body) })));
  expect.soft(reserved).toBe(0);
  expect(result).toMatchObject({ costUsd: 0, malformed: 0, hasEmptyRead: false, xAccountErrors: [{ handle: 'alice', message }] });
});

const postUrl = 'https://x.com/alice/status/12';
const entry = (expanded_url: unknown) => ({ expanded_url });

it.each([
  { scenario: 'own photo, then the link the post is about', entities: { urls: [entry('https://x.com/alice/status/12/photo/1'), entry('https://example.com/release')] }, url: 'https://example.com/release' },
  { scenario: 'quoted post on twitter.com, then the link', entities: { urls: [entry('https://twitter.com/bob/status/99'), entry('https://example.com/release')] }, url: 'https://example.com/release' },
  { scenario: 'subdomains of x.com and twitter.com are X', entities: { urls: [entry('https://mobile.x.com/alice/status/12/photo/1'), entry('https://WWW.Twitter.com/bob/status/99'), entry('https://example.com/release')] }, url: 'https://example.com/release' },
  { scenario: 'only links to X', entities: { urls: [entry('https://x.com/alice/status/12/photo/1'), entry('https://mobile.twitter.com/bob/status/99')] }, url: postUrl },
  ...['x.com.evil.example', 'notx.com', 'netflix.com'].map(host => ({ scenario: `a lookalike host (${host}) is kept`, entities: { urls: [entry(`https://${host}/release`)] }, url: `https://${host}/release` })),
  { scenario: 'no entities', entities: undefined, url: postUrl },
  { scenario: 'null entities', entities: null, url: postUrl },
  { scenario: 'urls is not an array', entities: { urls: 'https://example.com/release' }, url: postUrl },
  { scenario: 'only unusable entries', entities: { urls: [null, 7, 'https://example.com/release', {}, entry(null), entry(7), entry('not a url'), entry('ftp://example.com/release')] }, url: postUrl },
  { scenario: 'unusable entries before a link', entities: { urls: [null, entry(7), entry('not a url'), entry('https://example.com/release')] }, url: 'https://example.com/release' },
])('uses the first link that leaves X: $scenario', async ({ entities, url }) => {
  const result = await new XSource('token', [{ handle: 'alice', xUserId: '42', sinceId: '11' }]).fetch(context(fakeHttp({ [readUrl]: JSON.stringify({ data: [{ ...tweets.data[0], entities }] }) })));
  expect(result.items.map(item => item.url)).toEqual([url]);
});
