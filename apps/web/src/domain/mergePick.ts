import { isStoryId } from '@lexer/shared';

export type MergePick = {
  readonly id: string;
  readonly isPublished: boolean;
  readonly itemCount: number;
};

/** Accepts a Story id or a Story page address. */
export function parseStoryRef(value: string): string | undefined {
  const id = value.trim().split('/stories/').at(-1)?.split(/[/?#]/)[0] ?? '';
  return isStoryId(id) ? id : undefined;
}

export function pickDefaultSurvivor(a: MergePick, b: MergePick): string {
  if (a.isPublished && !b.isPublished) return a.id;
  if (b.isPublished && !a.isPublished) return b.id;
  if (b.itemCount > a.itemCount) return b.id;
  return a.id;
}
