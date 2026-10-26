import { toRawItem, type FetchContext, type FetchResult, type Source } from './source.js';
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
  readonly id = 'hf_models';
  readonly #token: string;
  constructor(token: string) {
    this.#token = token;
  }

  async fetch(ctx: FetchContext): Promise<FetchResult> {
    const response = await ctx.http.fetch(url, {
      headers: { Authorization: `Bearer ${this.#token}` },
    });
    const records = await response.json() as (Model | null)[];
    const models = records.filter((model): model is Model => !!model && typeof model.id === 'string' && !!model.id.trim()
      && typeof model.likes === 'number' && Number.isFinite(model.likes) && typeof model.createdAt === 'string');
    return {
      items: models.flatMap((model) => {
        const item = toRawItem({
          sourceId: this.id,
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
      removals: [],
      malformed: records.length - models.length,
      validRecords: models.length,
    };
  }
}
