import { describe, expect, it } from 'vitest';
import models from '../fixtures/hf-models/models.json';
import { HfModelsSource } from '../../src/sources/hfModels.js';
import { context, fakeHttp } from './helpers.js';

const url = 'https://huggingface.co/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt';

describe('HfModelsSource', () => {
  it.each([404, 410])('reports a %s during an active-model recheck as a removal, keeping discovery data', async status => {
    const result = await new HfModelsSource('token').fetch(context(fakeHttp({ [url]: JSON.stringify(models),
      'https://huggingface.co/api/models/Gone/Model': new Response('', { status }),
    }), { recheck: ['Gone/Model'] }));
    expect(result.removals).toEqual(['Gone/Model']);
    expect(result.items).toHaveLength(1);
    expect(result.malformed).toBe(0);
  });

  it('rechecks active models outside trending and reads a model present in both only once', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const result = await new HfModelsSource('secret').fetch(context(fakeHttp({
      [url]: JSON.stringify(models),
      'https://huggingface.co/api/models/Other/Model': JSON.stringify({ ...models[0], id: 'Other/Model', likes: 25 }),
    }, requests), { recheck: ['Acme/Model', 'Other/Model', 'Other/Model'] }));
    expect(result.observations).toContainEqual({ sourceKey: 'Other/Model', activity: 25, raw: { likes: 25 } });
    expect(result.observations).toHaveLength(2);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.headers.get('authorization')).toBe('Bearer secret');
  });

  it('pins the undocumented response fields used by the adapter', () => {
    expect(models[0]).toMatchObject({ id: expect.any(String), likes: expect.any(Number), createdAt: expect.any(String) });
  });

  it('uses likes as activity and lowercases the model identity', async () => {
    const result = await new HfModelsSource('token').fetch(context(fakeHttp({ [url]: JSON.stringify(models) })));
    expect(result.observations[0]).toMatchObject({ sourceKey: 'Acme/Model', activity: 12 });
    expect(result.items[0]).toMatchObject({ sourceId: 'hf-models', hfModel: 'acme/model' });
  });

  it('sends the configured HF token', async () => {
    const requests: { url: string; headers: Headers }[] = [];
    await new HfModelsSource('secret').fetch(context(fakeHttp({ [url]: JSON.stringify(models) }, requests)));
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer secret');
  });
});

it('keeps valid models and counts malformed records', async () => {
  const result = await new HfModelsSource('token').fetch(context(fakeHttp({ [url]: JSON.stringify([models[0], null, { likes: 2 }]) })));
  expect(result.items).toHaveLength(1);
  expect(result.malformed).toBe(2);
});
