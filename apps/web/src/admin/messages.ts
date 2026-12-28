import type { applyAction } from '../store/adminActions.js';

type ActionRefusal = Extract<Awaited<ReturnType<typeof applyAction>>, { ok: false }>['reason'];

export const ADMIN_DONE_MESSAGES = {
  pinned: 'Story Pinned.',
  pinned_next_run: 'Story Pinned. It is not Published yet and will appear after the next run.',
  unpinned: 'Story unpinned.',
  hidden: 'Story hidden. It will leave reader pages within 1 minute.',
  unhidden: 'Story unhidden.',
  merged: 'Stories Merged.',
} as const;

export const ADMIN_REFUSED_MESSAGES = {
  not_found: 'Story not found. Nothing changed.',
  not_active_or_published: 'Only an active or Published Story can be Pinned. Nothing changed.',
  already_merged: 'That Story is already Merged. Nothing changed.',
  same_story: 'Pick two different Stories to Merge. Nothing changed.',
  not_active: 'Both Stories must be active to Merge. Nothing changed.',
  hidden: 'Hidden Stories cannot be Merged. Nothing changed.',
  survivor_not_published: 'When only one Story is Published, it must be the survivor. Nothing changed.',
  run_in_progress: 'A pipeline run is in progress. Nothing changed. Try again in a few minutes.',
  id_reused: 'That action id was already used for another request. Reload and try again. Nothing changed.',
  state_changed: 'The Story state changed while the action was being applied. Nothing changed.',
  survivor_may_close_before_merge: 'Both Stories have been quiet for more than 7 days and will close at the next run. They cannot be Merged. Nothing changed.',
  merge_time_out_of_order: 'A previous Merge into one of these Stories has a later time than this request. Nothing changed.',
  invalid_form: 'The form submission was invalid. Nothing changed.',
} as const satisfies Record<ActionRefusal | 'invalid_form', string>;

export type DoneCode = keyof typeof ADMIN_DONE_MESSAGES;
export type RefusedCode = keyof typeof ADMIN_REFUSED_MESSAGES;

export interface AdminStatusMessage {
  readonly kind: 'done' | 'refused';
  readonly text: string;
}

export function statusMessage(
  done: string | null,
  refused: string | null,
): AdminStatusMessage | undefined {
  if (refused && Object.hasOwn(ADMIN_REFUSED_MESSAGES, refused)) {
    return { kind: 'refused', text: ADMIN_REFUSED_MESSAGES[refused as RefusedCode] };
  }
  if (done && Object.hasOwn(ADMIN_DONE_MESSAGES, done)) {
    return { kind: 'done', text: ADMIN_DONE_MESSAGES[done as DoneCode] };
  }
  return undefined;
}

export function refusedMessage(code: RefusedCode): string {
  return ADMIN_REFUSED_MESSAGES[code];
}
