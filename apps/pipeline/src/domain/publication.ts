import type { Config } from './types.js';

export interface PublicationInput {
  published: boolean;
  pinned: boolean;
  hidden: boolean;
  relevant: boolean;
  hot: number;
  active: boolean;
  summaryMode: 'none' | 'haiku' | 'fallback' | 'links_only';
  // Callers supply publisher identities for RSS, rather than individual feed ids.
  sourcesAtSummary: readonly string[];
  sourcesNow: readonly string[];
}

function summaryNeed(story: PublicationInput): 'first' | 'rewrite' | 'upgrade' | undefined {
  if (!story.published || story.summaryMode === 'none') return 'first';
  if (story.summaryMode === 'links_only') return story.active ? 'first' : undefined;
  const previous = new Set(story.sourcesAtSummary);
  const newSources = [...new Set(story.sourcesNow)].filter(source => !previous.has(source));
  if (newSources.length >= 2) return 'rewrite';
  if (story.active && story.summaryMode === 'fallback') return 'upgrade';
  return undefined;
}

export function decidePublication(story: PublicationInput, cfg: Config): { publishNow: boolean; summaryNeed?: 'first' | 'rewrite' | 'upgrade' } {
  if (story.hidden) return { publishNow: false };
  const eligible = story.published || story.pinned || (story.relevant && story.hot >= cfg.publish.bar);
  if (!eligible) return { publishNow: false };
  const need = summaryNeed(story);
  // publishNow is a transition; an existing publication is never cleared by this decision.
  return need ? { publishNow: !story.published, summaryNeed: need } : { publishNow: !story.published };
}
