import { describe, expect, it } from 'vitest';
import models from '../fixtures/hf-models/models.json';
import { HfModelsSource } from '../../src/sources/hfModels.js';
import { context, fakeHttp } from './helpers.js';

const url = 'https://huggingface.co/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt';

describe('HfModelsSource', () => {
  it('pins the undocumented response fields used by the adapter', () => {
    expect(models[0]).toMatchObject({ id: expect.any(String), likes: expect.any(Number), createdAt: expect.any(String) });
  });

  it('uses likes as activity and lowercases the model identity', async () => {
    const result = await new HfModelsSource('token').fetch(context(fakeHttp({ [url]: JSON.stringify(models) })));
    expect(result.observations[0]).toMatchObject({ sourceKey: 'Acme/Model', activity: 12 });
    expect(result.items[0]?.hfModel).toBe('acme/model');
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
