import type { NormKey } from './types.js';

/** The key a Source's normal level is tracked under: one per Source, except X, which is one per account. */
export function normKeyFor(source: { readonly kind: string; readonly sourceId: string; readonly author?: string | null }): NormKey {
  if (source.kind === 'x') return `x:${source.author ?? ''}`;
  if (source.kind === 'hf_models') return 'hf-models';
  if (source.kind === 'hf_papers') return 'hf-papers';
  return source.sourceId;
}
