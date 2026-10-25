import { describe, expect, it } from 'vitest';
import { BGE_M3_ESTIMATED_NEURONS_PER_ITEM, BgeM3Embedder } from '../../src/ports/embedder.js';

describe('BgeM3Embedder', () => {
  it('batches Item text, normalizes vectors, and retains successful Items from a failed batch', async () => {
    const requests: unknown[] = [];
    const ai = {
      async run(_model: string, input: { text: string[] }) {
        requests.push(input);
        if (input.text.includes('broken\nexcerpt')) throw new Error('Workers AI unavailable');
        return { data: input.text.map(() => Array.from({ length: 1024 }, (_value, index) => index === 0 ? 3 : 4)), neurons: 7 };
      },
    };
    const entries = [
      { id: 'first', title: 'First', excerpt: 'excerpt' },
      { id: 'broken', title: 'broken', excerpt: 'excerpt' },
      { id: 'last', title: 'Last', excerpt: 'x'.repeat(501) },
    ];
    const embedder = new BgeM3Embedder(ai, 2);

    const embedded = await embedder.embed(entries);

    expect(embedder.version).toBe('bge-m3@1');
    expect(embedder.recipe).toBe('t+e500@1');
    expect(requests).toEqual([
      { text: ['First\nexcerpt', 'broken\nexcerpt'] },
      { text: [`Last\n${'x'.repeat(500)}`] },
    ]);
    expect(embedded.embeddings).toHaveLength(1);
    expect(embedded.embeddings[0]?.itemId).toBe('last');
    expect(Math.hypot(...(embedded.embeddings[0]?.vector ?? []))).toBeCloseTo(1);
    expect(embedded.failures).toEqual([
      { itemId: 'first', error: 'Workers AI unavailable' },
      { itemId: 'broken', error: 'Workers AI unavailable' },
    ]);
    expect(embedded.neurons).toBe(7);
    expect(embedded.neuronsEstimated).toBe(false);
  });

  it('uses 50-Item batches and preserves the title-excerpt recipe', async () => {
    const calls: { text: string[] }[] = [];
    const ai = { async run(_model: string, request: { text: string[] }) {
      calls.push(request);
      return { data: request.text.map(() => Array.from({ length: 1024 }, () => 1)) };
    } };
    const entries = Array.from({ length: 120 }, (_value, index) => ({ id: String(index), title: index === 0 ? 'Title' : `T${index}`, excerpt: index === 0 ? 'e'.repeat(501) : '' }));

    const embedded = await new BgeM3Embedder(ai).embed(entries);

    expect(calls.map(call => call.text.length)).toEqual([50, 50, 20]);
    expect(calls[0]?.text[0]).toBe(`Title\n${'e'.repeat(500)}`);
    expect(embedded.neurons).toBe(120 * BGE_M3_ESTIMATED_NEURONS_PER_ITEM);
    expect(embedded.neuronsEstimated).toBe(true);
  });

  it('makes only a wrong-dimension batch fail', async () => {
    let invocation = 0;
    const ai = { async run(_model: string, request: { text: string[] }) {
      invocation += 1;
      return { data: request.text.map(() => Array.from({ length: invocation === 1 ? 3 : 1024 }, () => 1)) };
    } };
    const entries = Array.from({ length: 51 }, (_value, index) => ({ id: String(index), title: String(index) }));

    const embedded = await new BgeM3Embedder(ai, 50).embed(entries);

    expect(embedded.failures.map(failure => failure.itemId)).toEqual(Array.from({ length: 50 }, (_value, index) => String(index)));
    expect(embedded.embeddings.map(embedding => embedding.itemId)).toEqual(['50']);
  });
});
