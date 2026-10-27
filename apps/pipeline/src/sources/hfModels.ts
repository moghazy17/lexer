import { toRawItem, type FetchContext, type FetchResult, type Source } from './source.js';
import { HttpError } from './http.js';
const url = 'https://huggingface.co/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt';

function date(value: string): number | undefined {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

interface Model {
  readonly id: string;
  readonly likes: number;
  readonly createdAt: string;
  readonly cardData?: { readonly description?: string };
}

export class HfModelsSource implements Source {
  readonly id = 'hf-models';
  readonly #token: string;
  constructor(token: string) {
    this.#token = token;
  }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const response = await ctx.http.fetch(url, {
      headers: { Authorization: `Bearer ${this.#token}` },
    });
    const records = await response.json() as (Model | null)[];
    const present = new Set(records.flatMap(model => model && typeof model.id === 'string' ? [model.id] : []));
    const missing = [...new Set(ctx.recheck)].filter(id => !present.has(id));
    const rechecked = await Promise.allSettled(missing.map(async id => {
      const response = await ctx.http.fetch(`https://huggingface.co/api/models/${id.split('/').map(encodeURIComponent).join('/')}`, {
        headers: { Authorization: `Bearer ${this.#token}` },
      });
      return response.json() as Promise<Model>;
    }));
    const removals: string[] = [];
    for (const [index, result] of rechecked.entries()) {
      if (result.status === 'fulfilled') records.push(result.value);
      else if (result.reason instanceof HttpError && (result.reason.status === 404 || result.reason.status === 410)) removals.push(missing[index]!);
      else records.push(null);
    }
    const models = records.filter((model): model is Model => !!model && typeof model.id === 'string' && !!model.id.trim()
      && typeof model.likes === 'number' && Number.isFinite(model.likes) && typeof model.createdAt === 'string');
    return {
      items: models.flatMap((model) => {
        const item = toRawItem({
          sourceId: this.id,
          sourceKind: 'hf_models',
          sourceKey: model.id,
          title: model.id,
          excerpt: model.cardData?.description,
          url: `https://huggingface.co/${model.id}`,
          hfModel: model.id.toLowerCase(),
          publishedAt: date(model.createdAt),
        });
        return item ? [item] : [];
      }),
      observations: models.map((model) => ({
        sourceKey: model.id,
        activity: model.likes,
        raw: { likes: model.likes },
      })),
      removals,
      malformed: records.length - models.length,
      validRecords: models.length + removals.length,
    };
  }
}
