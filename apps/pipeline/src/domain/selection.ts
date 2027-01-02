import type { Ms, SourceId, SourceKind } from './types.js';

type StoryKind = 'find' | 'news' | 'neither';
export type SelectionReason = 'pin' | 'find' | 'news';

export interface SelectionCandidate {
  readonly storyId: string;
  readonly kind: StoryKind;
  readonly score: number;
  readonly hot: number;
  readonly pinned: boolean;
  readonly safetyRecovered?: boolean;
  readonly safe: boolean | undefined;
  readonly sourceId: SourceId;
  readonly sourceKind: SourceKind;
  readonly createdAt: Ms;
  readonly lastItemJoinedAt: Ms;
}

export interface SelectedToday {
  readonly kind: SelectionReason;
  readonly sourceId: SourceId;
  readonly sourceKind: SourceKind;
}

export interface SelectionInput {
  readonly candidates: readonly SelectionCandidate[];
  readonly selectedToday: readonly SelectedToday[];
  readonly now: Ms;
  readonly runsLeftToday: number;
}

export interface SelectionLimits {
  readonly bar: number;
  readonly newsMark: number;
  readonly findsPerDay: number;
  readonly findsPerSource: number;
  readonly papersPerDay: number;
  readonly findMark: number;
  readonly newsPerDay: number;
}

export interface StorySelection {
  readonly storyId: string;
  readonly reason: SelectionReason;
}

export const SELECTION_WINDOW_MS = 72 * 60 * 60 * 1000;

export function runsLeftToday(now: Ms): number {
  return 8 - Math.floor(new Date(now).getUTCHours() / 3);
}

function byStoryId(left: SelectionCandidate, right: SelectionCandidate): number {
  if (left.storyId === right.storyId) return 0;
  return left.storyId < right.storyId ? -1 : 1;
}

function findCapacity(selectedToday: readonly SelectedToday[], limits: SelectionLimits) {
  const findsToday = selectedToday.filter(story => story.kind === 'find');
  const bySource = new Map<SourceId, number>();
  let papers = 0;
  for (const story of findsToday) {
    bySource.set(story.sourceId, (bySource.get(story.sourceId) ?? 0) + 1);
    if (story.sourceKind === 'hf_papers') papers++;
  }
  return {
    remaining: Math.max(0, limits.findsPerDay - findsToday.length),
    allows(story: Pick<SelectedToday, 'sourceId' | 'sourceKind'>) {
      return (bySource.get(story.sourceId) ?? 0) < limits.findsPerSource &&
        (story.sourceKind !== 'hf_papers' || papers < limits.papersPerDay);
    },
    use(story: Pick<SelectedToday, 'sourceId' | 'sourceKind'>) {
      bySource.set(story.sourceId, (bySource.get(story.sourceId) ?? 0) + 1);
      if (story.sourceKind === 'hf_papers') papers++;
    },
  };
}

function newsRemaining(selectedToday: readonly SelectedToday[], limits: SelectionLimits): number {
  return Math.max(0, limits.newsPerDay - selectedToday.filter(story => story.kind === 'news').length);
}

export function hasDailySelectionRoom(story: SelectedToday, selectedToday: readonly SelectedToday[], limits: SelectionLimits): boolean {
  if (story.kind === 'pin') return true;
  if (story.kind === 'news') return newsRemaining(selectedToday, limits) > 0;
  const finds = findCapacity(selectedToday, limits);
  return finds.remaining > 0 && finds.allows(story);
}

function selectFinds(
  candidates: readonly SelectionCandidate[], input: SelectionInput, limits: SelectionLimits,
): StorySelection[] {
  const capacity = findCapacity(input.selectedToday, limits);
  const share = Math.ceil(capacity.remaining / Math.max(1, input.runsLeftToday));
  const finds = candidates.filter(story => story.kind === 'find' && story.score >= limits.findMark)
    .sort((a, b) => b.score - a.score || b.createdAt - a.createdAt || byStoryId(a, b));
  const selected: StorySelection[] = [];
  for (const story of finds) {
    if (selected.length >= share) break;
    if (!capacity.allows(story)) continue;
    selected.push({ storyId: story.storyId, reason: 'find' });
    capacity.use(story);
  }
  return selected;
}

export function selectStories(input: SelectionInput, limits: SelectionLimits): StorySelection[] {
  const eligible = input.candidates.filter(story => story.safe === true);
  const pins = eligible.filter(story => story.pinned).sort(byStoryId);
  const cutoff = input.now - SELECTION_WINDOW_MS;
  const recent = eligible.filter(story => !story.pinned && (story.safetyRecovered || Math.max(story.createdAt, story.lastItemJoinedAt) >= cutoff));
  const news = eligible.filter(story => !story.pinned && story.kind === 'news' && story.score >= limits.newsMark && story.hot >= limits.bar)
    .sort((a, b) => b.score - a.score || b.hot - a.hot || byStoryId(a, b))
    .slice(0, newsRemaining(input.selectedToday, limits));
  return [
    ...pins.map(({ storyId }) => ({ storyId, reason: 'pin' as const })),
    ...selectFinds(recent, input, limits),
    ...news.map(({ storyId }) => ({ storyId, reason: 'news' as const })),
  ];
}
