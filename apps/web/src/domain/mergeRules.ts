export interface MergeSide {
  readonly id: string;
  readonly isActive: boolean;
  readonly isHidden: boolean;
  readonly isMerged: boolean;
  readonly isPublished: boolean;
}

export type MergeRefusal = 'same_story' | 'not_active' | 'hidden' | 'already_merged'
  | 'survivor_not_published' | 'run_in_progress';

/** Refusal precedence: same Story, closed, hidden, Merged, Published mismatch, then run lease. */
export function checkMerge(closing: MergeSide, survivor: MergeSide, runInProgress: boolean): MergeRefusal | undefined {
  if (closing.id === survivor.id) return 'same_story';
  if (!closing.isActive || !survivor.isActive) return 'not_active';
  if (closing.isHidden || survivor.isHidden) return 'hidden';
  if (closing.isMerged || survivor.isMerged) return 'already_merged';
  if (closing.isPublished && !survivor.isPublished) return 'survivor_not_published';
  if (runInProgress) return 'run_in_progress';
  return undefined;
}
