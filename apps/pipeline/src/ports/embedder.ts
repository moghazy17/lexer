import type { Vector } from '../domain/types.js';

const model = '@cf/baai/bge-m3';
export const BGE_M3_ESTIMATED_NEURONS_PER_ITEM = 1;

export interface EmbedItem {
  readonly id: string;
  readonly title: string;
  readonly excerpt?: string;
}

export interface AiBinding {
  run(modelName: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface EmbeddedItem {
  readonly itemId: string;
  readonly vector: Vector;
}

export interface EmbedResult {
  readonly embeddings: readonly EmbeddedItem[];
  readonly failures: readonly { readonly itemId: string; readonly error: string }[];
  readonly neurons: number;
  readonly neuronsEstimated: boolean;
}

function textFor(item: EmbedItem): string {
  return `${item.title}\n${item.excerpt?.slice(0, 500) ?? ''}`;
}

function batches<T>(values: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_value, index) => values.slice(index * size, (index + 1) * size));
}

function normalized(vector: readonly number[]): Vector {
  if (vector.length !== 1024) throw new Error(`bge-m3 returned ${vector.length} dimensions`);
  const magnitude = Math.hypot(...vector);
  if (!Number.isFinite(magnitude) || magnitude === 0) throw new Error('bge-m3 returned a zero or invalid vector');
  return Float32Array.from(vector, value => value / magnitude);
}

function embeddingsFrom(response: unknown): readonly (readonly number[])[] {
  if (!response || typeof response !== 'object' || !Array.isArray((response as { data?: unknown }).data)) {
    throw new Error('bge-m3 response did not contain embeddings');
  }
  const vectors = (response as { data: unknown[] }).data;
  if (!vectors.every(vector => Array.isArray(vector) && vector.every(value => typeof value === 'number'))) {
    throw new Error('bge-m3 response contained an invalid embedding');
  }
  return vectors as readonly (readonly number[])[];
}

function neuronsFrom(response: unknown, estimate: number): { neurons: number; estimated: boolean } {
  if (!response || typeof response !== 'object') return { neurons: estimate, estimated: true };
  const usage = response as { neurons?: unknown; usage?: { neurons?: unknown } };
  const neurons = typeof usage.neurons === 'number' ? usage.neurons : usage.usage?.neurons;
  return typeof neurons === 'number' ? { neurons, estimated: false } : { neurons: estimate, estimated: true };
}

export class BgeM3Embedder {
  readonly version = 'bge-m3@1';
  readonly recipe = 't+e500@1';
  readonly #ai: AiBinding;
  readonly #batchSize: number;

  constructor(ai: AiBinding, batchSize = 50) {
    this.#ai = ai;
    this.#batchSize = batchSize;
  }

  async embed(items: readonly EmbedItem[]): Promise<EmbedResult> {
    const embeddings: EmbeddedItem[] = [];
    const failures: { itemId: string; error: string }[] = [];
    let neurons = 0;
    let neuronsEstimated = false;
    for (const batch of batches(items, this.#batchSize)) {
      try {
        const response = await this.#ai.run(model, { text: batch.map(textFor) });
        const vectors = embeddingsFrom(response);
        if (vectors.length !== batch.length) throw new Error('bge-m3 returned a different number of embeddings');
        embeddings.push(...batch.map((item, index) => ({ itemId: item.id, vector: normalized(vectors[index]!) })));
        const usage = neuronsFrom(response, batch.length * BGE_M3_ESTIMATED_NEURONS_PER_ITEM);
        neurons += usage.neurons;
        neuronsEstimated ||= usage.estimated;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'bge-m3 batch failed';
        failures.push(...batch.map(item => ({ itemId: item.id, error: message })));
      }
    }
    return { embeddings, failures, neurons, neuronsEstimated };
  }
}
