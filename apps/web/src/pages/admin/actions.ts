import type { APIContext } from 'astro';
import { env } from 'cloudflare:workers';
import { parseActionForm } from '../../admin/actionForm.js';
import type { DoneCode, RefusedCode } from '../../admin/messages.js';
import { applyAction, type AdminAction } from '../../store/adminActions.js';

const maxFormBytes = 10 * 1024;
const noStore = { 'Cache-Control': 'no-store' };
const doneCodes = {
  pin: 'pinned', unpin: 'unpinned', hide: 'hidden', unhide: 'unhidden', merge: 'merged',
} as const satisfies Record<AdminAction['kind'], DoneCode>;

function redirect(query: `done=${DoneCode}` | `refused=${RefusedCode}`): Response {
  return new Response(null, { status: 303, headers: { ...noStore, Location: `/admin?${query}` } });
}

async function readForm(request: Request): Promise<URLSearchParams | undefined> {
  const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'application/x-www-form-urlencoded' || !request.body) return;
  if (Number(request.headers.get('Content-Length')) > maxFormBytes) return;

  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxFormBytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (offset + chunk.byteLength > maxFormBytes) return;
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
  const encoded = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, offset));
  // A leading '?' belongs to the first field name in a form body.
  return new URLSearchParams(`&${encoded}`);
}

async function doneCode(db: D1Database, action: AdminAction): Promise<DoneCode> {
  if (action.kind === 'pin') {
    const story = await db.prepare('SELECT published_at FROM stories WHERE id = ?')
      .bind(action.storyId).first<{ published_at: number | null }>();
    if (!story) throw new Error('Missing Story after Pin');
    if (story.published_at === null) return 'pinned_next_run';
  }
  return doneCodes[action.kind];
}

export async function ALL({ request }: Pick<APIContext, 'request'>): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { ...noStore, Allow: 'POST' } });
  }

  const form = await readForm(request);
  const action = form && parseActionForm(form);
  if (!action) return redirect('refused=invalid_form');

  const outcome = await applyAction(env.DB, action, Date.now());
  if (!outcome.ok) return redirect(`refused=${outcome.reason}`);
  return redirect(`done=${await doneCode(env.DB, action)}`);
}
