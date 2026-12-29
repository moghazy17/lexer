import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { ALL } from '../../src/pages/admin/actions.js';
import { putRun, putSource, putStory, resetReaderTables } from '../store/storyRows.js';

const { DB: db } = env;
const a = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNE';
const b = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNF';
const c = 's_01JG3Q6V8ZK4T0M2R9XW5BHDNG';
const address = 'https://lexer.news/admin/actions';
const contentType = 'application/x-www-form-urlencoded';
const id = 'e1c49a60-4e83-4704-a654-d4dc4f404441';

const merge = { action: 'merge', a, b, survivor: b };
const pin = { action: 'pin', story: a };

function submit(fields: Record<string, string>) {
  return ALL({ request: new Request(address, { method: 'POST', body: new URLSearchParams({ id, ...fields }) }) });
}

function redirects(response: Response, query: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get('Location')).toBe(`/admin?${query}`);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
}

async function logCount() {
  return db.prepare('SELECT count(*) AS count FROM admin_actions').first('count');
}

beforeEach(async () => {
  await db.prepare('DELETE FROM admin_actions').run();
  await resetReaderTables(db);
  await putSource(db, { id: 'hn' });
  for (const storyId of [a, b]) await putStory(db, { id: storyId, lastActivityAt: Date.now(), publishedAt: null });
});

it.each([
  ['pin', 'published_at = 1', 'pinned', 'pinned', 1],
  ['pin', 'published_at = NULL', 'pinned_next_run', 'pinned', 1],
  ['unpin', 'pinned = 1', 'unpinned', 'pinned', 0],
  ['hide', 'hidden = 0', 'hidden', 'hidden', 1],
  ['unhide', 'hidden = 1', 'unhidden', 'hidden', 0],
] as const)('%s with %s records %s and updates the Story', async (action, initial, code, column, expected) => {
  await db.prepare(`UPDATE stories SET ${initial} WHERE id = ?`).bind(a).run();
  redirects(await submit({ action, story: a }), `done=${code}`);
  expect(await db.prepare(`SELECT ${column} FROM stories WHERE id = ?`).bind(a).first(column)).toBe(expected);
  expect(await logCount()).toBe(1);
});

it('Merges into the selected survivor and moves the closing Story’s Items', async () => {
  redirects(await submit({ ...merge, survivor: a }), 'done=merged');
  expect(await db.prepare('SELECT state, merged_into FROM stories WHERE id = ?').bind(b).first())
    .toEqual({ state: 'closed', merged_into: a });
  expect(await db.prepare('SELECT story_id FROM items WHERE id = ?').bind(`${b}-anchor`).first('story_id')).toBe(a);
  expect(await logCount()).toBe(1);
});

it('accepts a replay once and refuses reusing that id for a different action', async () => {
  redirects(await submit(pin), 'done=pinned_next_run');
  redirects(await submit({ ...pin, action: 'unpin', id: crypto.randomUUID() }), 'done=unpinned');
  redirects(await submit(pin), 'done=pinned_next_run');
  await db.prepare('UPDATE stories SET published_at = 1 WHERE id = ?').bind(a).run();
  redirects(await submit(pin), 'done=pinned');
  redirects(await submit({ ...pin, action: 'hide' }), 'refused=id_reused');
  expect(await db.prepare('SELECT pinned, hidden FROM stories WHERE id = ?').bind(a).first())
    .toEqual({ pinned: 0, hidden: 0 });
  expect(await logCount()).toBe(2);
});

it.each([
  ['not_found', pin, 'SELECT 1', { story: c }],
  ['same_story', merge, 'SELECT 1', { b: a, survivor: a }],
  ['not_active_or_published', pin, "UPDATE stories SET state = 'closed'", {}],
  ['not_active', merge, "UPDATE stories SET state = 'closed'", {}],
  ['hidden', merge, 'UPDATE stories SET hidden = 1', {}],
  ['already_merged', pin, `UPDATE stories SET merged_into = '${b}' WHERE id = '${a}'`, {}],
  ['survivor_not_published', merge, `UPDATE stories SET published_at = 1 WHERE id = '${a}'`, {}],
  ['survivor_may_close_before_merge', merge, 'UPDATE stories SET last_activity_at = 1', {}],
] as const)('redirects with %s when D1 refuses the action', async (code, fields, sql, overrides) => {
  await db.prepare(sql).run();
  redirects(await submit({ ...fields, ...overrides }), `refused=${code}`);
  expect(await logCount()).toBe(0);
});

it('redirects with run_in_progress while a run holds its lease', async () => {
  await putRun(db, { id: 'running', leaseUntil: Date.now() + 60_000 });
  redirects(await submit(merge), 'refused=run_in_progress');
  expect(await logCount()).toBe(0);
});

it('redirects with merge_time_out_of_order after a later Merge into either Story', async () => {
  await putStory(db, { id: c, state: 'closed', mergedInto: a });
  await db.prepare('UPDATE stories SET closed_at = ? WHERE id = ?').bind(Date.now() + 60_000, c).run();
  redirects(await submit(merge), 'refused=merge_time_out_of_order');
  expect(await logCount()).toBe(0);
});

it('redirects with state_changed when the write is skipped and no refusal rule still matches', async () => {
  await db.prepare('CREATE TRIGGER skip_action BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(IGNORE); END').run();
  try {
    redirects(await submit(pin), 'refused=state_changed');
    expect(await logCount()).toBe(0);
  } finally {
    await db.prepare('DROP TRIGGER skip_action').run();
  }
});

it.each([
  ['malformed fields', contentType, 'action=pin&story=%ZZ'],
  ['duplicated fields', contentType, `id=${id}&action=pin&story=${a}&story=${a}`],
  ['a query string prefix', contentType, `?id=${id}&action=pin&story=${a}`],
])('refuses %s without writing an action', async (_scenario, type, body) => {
  redirects(await ALL({ request: new Request(address, { method: 'POST', headers: { 'Content-Type': type }, body }) }),
    'refused=invalid_form');
  expect(await logCount()).toBe(0);
});

it.each([
  ['another content type', { 'Content-Type': 'text/plain' }],
  ['an oversized Content-Length', { 'Content-Type': contentType, 'Content-Length': '10241' }],
])('refuses %s before reading the body', async (_scenario, headers) => {
  let reads = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.close();
    },
  }, { highWaterMark: 0 });
  const request = new Request(address, { method: 'POST', headers, body });
  redirects(await ALL({ request }), 'refused=invalid_form');
  expect(reads).toBe(0);
  expect(await logCount()).toBe(0);
});

it.each([10_240, 10_241])('enforces the limit on a %i-byte body without a Content-Length', async bytes => {
  const fields = `id=${id}&action=pin&story=${a}`;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encode = new TextEncoder();
      controller.enqueue(encode.encode(fields));
      controller.enqueue(encode.encode('&'.repeat(bytes - fields.length)));
      controller.close();
    },
  });
  const request = new Request(address, { method: 'POST', headers: { 'Content-Type': contentType }, body });
  redirects(await ALL({ request }), bytes === 10_240 ? 'done=pinned_next_run' : 'refused=invalid_form');
});

it('propagates a failed form body read to middleware', async () => {
  const readError = new Error('Could not read form body');
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(readError);
    },
  });
  const request = new Request(address, { method: 'POST', headers: { 'Content-Type': contentType }, body });
  await expect(ALL({ request })).rejects.toBe(readError);
  expect(await logCount()).toBe(0);
});

it.each(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])('returns 405 for %s without changing the Story', async method => {
  const request = new Request(`${address}?id=${id}&action=pin&story=${a}`, { method });
  const response = await ALL({ request });
  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('POST');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await logCount()).toBe(0);
});

it('propagates a thrown D1 error to middleware', async () => {
  await putRun(db, { id: 'both', status: 'completed', leaseUntil: 0 });
  await db.prepare("INSERT INTO bumps VALUES (?, 'both', 4, 'activity', '['), (?, 'both', 5, 'activity', '[]')")
    .bind(a, b).run();
  await expect(submit(merge)).rejects.toThrow(/malformed JSON/i);
  expect(await logCount()).toBe(0);
});
