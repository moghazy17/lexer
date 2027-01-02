export interface PublicationInput {
  published: boolean;
  hidden: boolean;
  active: boolean;
  summaryMode: 'none' | 'haiku' | 'fallback' | 'links_only';
  // Callers supply publisher identities for RSS, rather than individual feed ids.
  sourcesAtSummary: readonly string[];
  sourcesNow: readonly string[];
}

export function publishedSummaryNeed(story: PublicationInput): 'first' | 'rewrite' | 'upgrade' | undefined {
  if (!story.published || story.hidden) return undefined;
  if (story.summaryMode === 'none') return 'first';
  if (story.summaryMode === 'links_only') return story.active ? 'first' : undefined;
  const previous = new Set(story.sourcesAtSummary);
  const newSources = [...new Set(story.sourcesNow)].filter(source => !previous.has(source));
  if (newSources.length >= 2) return 'rewrite';
  if (story.active && story.summaryMode === 'fallback') return 'upgrade';
  return undefined;
}
