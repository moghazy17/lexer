import { isStoryId } from '@lexer/shared';
import type { AdminAction } from '../store/adminActions.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseActionForm(form: FormData | URLSearchParams): AdminAction | undefined {
  const fields = new Map<string, string>();
  for (const [name, field] of form.entries()) {
    if (typeof field !== 'string' || fields.has(name)) return;
    fields.set(name, field);
  }

  const id = fields.get('id');
  const kind = fields.get('action');
  if (!id || !uuid.test(id)) return;
  if (kind === 'merge') return parseMerge(fields, id);
  if (kind !== 'pin' && kind !== 'unpin' && kind !== 'hide' && kind !== 'unhide') return;

  const storyId = fields.get('story');
  if (fields.size === 3 && storyId && isStoryId(storyId)) return { id, kind, storyId };
}

function parseMerge(fields: ReadonlyMap<string, string>, id: string): AdminAction | undefined {
  const a = fields.get('a');
  const b = fields.get('b');
  const survivor = fields.get('survivor');
  if (fields.size !== 5 || !a || !b || !isStoryId(a) || !isStoryId(b)) return;
  if (survivor === a || survivor === b) {
    return { id, kind: 'merge', storyId: survivor === a ? b : a, survivorId: survivor };
  }
}
