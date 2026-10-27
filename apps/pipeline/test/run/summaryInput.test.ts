import { describe, expect, it } from 'vitest';
import { buildSummaryInput, isOptionalInputFailure } from '../../src/run/summaryInput.js';
import { HttpError } from '../../src/sources/http.js';
import { fakeHttp } from '../sources/helpers.js';

const repoReadme = 'r'.repeat(1_501);
const modelCard = `---\ntags:\n  - text-generation\n---\n${'m'.repeat(1_501)}`;

it('classifies only expected HTTP and deadline failures as optional', () => {
  expect(isOptionalInputFailure(new HttpError(503, 'https://example.test', []))).toBe(true);
  expect(isOptionalInputFailure(new Error('request timed out after 20 seconds'))).toBe(true);
  expect(isOptionalInputFailure(new Error('request failed: https://example.test', { cause: new TypeError('network failed') }))).toBe(true);
  expect(isOptionalInputFailure(new TypeError('programming bug'))).toBe(false);
  expect(isOptionalInputFailure(new RangeError('programming bug'))).toBe(false);
});

describe('buildSummaryInput', () => {
  it('uses only permitted Story material with its documented limits', async () => {
    const http = fakeHttp({
      'https://api.github.com/repos/acme/widget/readme': repoReadme,
      'https://huggingface.co/acme/model/resolve/main/README.md': modelCard,
      'https://hacker-news.firebaseio.com/v0/item/10.json': JSON.stringify({ kids: [11, 12, 13, 14] }),
      'https://hacker-news.firebaseio.com/v0/item/11.json': JSON.stringify({ deleted: true, text: 'gone' }),
      'https://hacker-news.firebaseio.com/v0/item/12.json': JSON.stringify({ by: 'alice', text: '<p>Hello <b>there</b> &amp; friends</p>' }),
      'https://hacker-news.firebaseio.com/v0/item/13.json': JSON.stringify({ by: 'bob', text: '<i>Useful</i> detail' }),
      'https://hacker-news.firebaseio.com/v0/item/14.json': JSON.stringify({ by: 'carol', text: 'third' }),
    });

    const built = await buildSummaryInput({
      items: [
        { title: 'A'.repeat(1_001), excerpt: 'B'.repeat(1_001), repo: 'acme/widget' },
        { title: 'HN Item', excerpt: 'context', sourceKind: 'hn', sourceKey: '10', hfModel: 'acme/model' },
      ],
    }, http);

    expect(built.failures).toEqual([]);
    expect(built.input).toEqual({
      items: [{ title: 'A'.repeat(1_000), excerpt: 'B'.repeat(1_000) }, { title: 'HN Item', excerpt: 'context' }],
      readmeHead: repoReadme.slice(0, 1_500),
      modelCardHead: 'm'.repeat(1_500),
      topComments: ['Hello there & friends', 'Useful detail', 'third'],
    });
  });

  it('reports failed optional parts while retaining the available Item material', async () => {
    const http = fakeHttp({
      'https://api.github.com/repos/acme/widget/readme': new Response('', { status: 404 }),
      'https://huggingface.co/acme/model/resolve/main/README.md': new Response('', { status: 500 }),
      'https://hacker-news.firebaseio.com/v0/item/10.json': new Response('', { status: 500 }),
    });

    const built = await buildSummaryInput({ items: [{ title: 'Story', repo: 'acme/widget', hfModel: 'acme/model', sourceKind: 'hn', sourceKey: '10' }] }, http);

    expect(built.input).toEqual({ items: [{ title: 'Story' }] });
    expect(built.failures).toEqual(['modelCard', 'hnComments']);
  });

  it('authenticates repository and model-card requests without admitting absent parts as failures', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const http = fakeHttp({
      'https://api.github.com/repos/acme/widget/readme': new Response('', { status: 404 }),
      'https://huggingface.co/acme/model/resolve/main/README.md': new Response('', { status: 404 }),
    }, requests);

    const story = { items: [{ title: 'Story', repo: 'acme/widget', hfModel: 'acme/model', author: 'never admitted' }] };
    const built = await buildSummaryInput(story, http, { githubToken: 'github-secret', hfToken: 'hf-secret' });

    expect(built).toEqual({ input: { items: [{ title: 'Story' }] }, failures: [] });
    expect(requests[0]?.headers).toMatchObject({ get: expect.any(Function) });
    expect(requests[0]?.headers.get('Authorization')).toBe('Bearer github-secret');
    expect(requests[0]?.headers.get('X-GitHub-Api-Version')).toBe('2026-03-10');
    expect(requests[0]?.headers.get('Accept')).toBe('application/vnd.github.raw+json');
    expect(requests[1]?.headers.get('Authorization')).toBe('Bearer hf-secret');
  });
});

describe('malformed Source responses', () => {
  it('omits HN comments, without failing the run, when the HN item body is not JSON', async () => {
    const http = fakeHttp({ 'https://hacker-news.firebaseio.com/v0/item/10.json': '<html>busy</html>' });

    const built = await buildSummaryInput({ items: [{ title: 'Story', sourceKind: 'hn', sourceKey: '10' }] }, http);

    expect(built.failures).toEqual(['hnComments']);
    expect(built.input).not.toHaveProperty('topComments');
  });
});
