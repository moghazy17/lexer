import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import { alertStage } from '../../src/run/stages/alert.js';
import { watchdog } from '../../src/run/watchdog.js';
import { DiscordAlerter } from '../../src/ports/alerter.js';
import { listPending } from '../../src/store/alerts.js';
import { loadConfig } from '../../src/store/settings.js';
import { seededConfig } from '../domain/helpers/config.js';
import settings from '../../seed/settings.json';
import { WATCHDOG_CRON } from '../../src/env.js';
import worker from '../../src/index.js';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { Http } from '../../src/sources/http.js';
import { fetchStage } from '../../src/run/stages/fetch.js';
import type { RunStats } from '../../src/store/runs.js';
import tweets from '../fixtures/x/tweets.json';

const now = Date.parse('2026-10-25T12:00:00Z');
const http = new Http(async () => { throw new Error('Unexpected Source HTTP request'); });
const contents: string[] = [];
let sendStatus = 204;
const alerter = new DiscordAlerter('https://example.com', async (_url, init) => {
  if (sendStatus === 204) contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
  return new Response(null, { status: sendStatus });
});

beforeEach(async () => {
  await env.DB.prepare('UPDATE items SET story_id = NULL').run();
  await env.DB.exec('DELETE FROM alerts; DELETE FROM run_sources; DELETE FROM observations; DELETE FROM items; DELETE FROM watchlist; DELETE FROM spend; DELETE FROM runs; DELETE FROM sources; DELETE FROM watchdog_state;');
  contents.length = 0;
  sendStatus = 204;
  await env.DB.prepare('DELETE FROM settings').run();
  await env.DB.batch(Object.entries(settings).map(([key, value]) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').bind(key, JSON.stringify(value), now)));
});

async function source(id = 'hn') {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES (?, 'hn', ?)").bind(id, id).run();
}

async function run(id: string, statuses: Record<string, string>, at = now) {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES (?, ?, ?, 'running', 0, 'test')").bind(id, at, at).run();
  for (const [sourceId, status] of Object.entries(statuses)) {
    await env.DB.prepare('INSERT INTO run_sources (run_id, source_id, status, error) VALUES (?, ?, ?, ?)')
      .bind(id, sourceId, status, status === 'failed' ? 'failure private-token Bearer abc.def' : null).run();
  }
  await alertStage({ runId: id, now: at, env: { ...env, X_BEARER: 'private-token' }, db: env.DB, cfg: seededConfig, stats: {}, http }, { alerter });
}

it('alerts on the third failure once, recovers once, and permits a new streak', async () => {
  await source();
  await run('1', { hn: 'failed' });
  await run('2', { hn: 'failed' });
  expect(contents).toEqual([]);
  await run('3', { hn: 'failed' });
  expect(contents).toHaveLength(1);
  await run('4', { hn: 'failed' });
  expect(contents).toHaveLength(1);
  await run('5', { hn: 'ok' });
  expect(contents[1]).toBe('✅ Source recovered: hn succeeded after 4 failed runs.');
  await run('6', { hn: 'ok' });
  expect(contents).toHaveLength(2);
  await run('7', { hn: 'failed' }, now + 1);
  await run('8', { hn: 'failed' }, now + 2);
  await run('9', { hn: 'failed' }, now + 3);
  expect(contents).toHaveLength(3);
});

it('resets a short streak without notices and leaves skipped or absent Sources unchanged', async () => {
  await source();
  await run('1', { hn: 'failed' });
  await run('2', { hn: 'skipped_cap' });
  await run('3', {});
  expect(await env.DB.prepare("SELECT consecutive_failures FROM sources WHERE id = 'hn'").first()).toEqual({ consecutive_failures: 1 });
  await run('4', { hn: 'ok' });
  expect(contents).toEqual([]);
  expect(await env.DB.prepare("SELECT consecutive_failures, last_error FROM sources WHERE id = 'hn'").first()).toEqual({ consecutive_failures: 0, last_error: null });
});

it('batches many Source failures and redacts secrets in delivery and stored health', async () => {
  await source('hn');
  await source('other');
  await run('1', { hn: 'failed', other: 'failed' });
  await run('2', { hn: 'failed', other: 'failed' });
  await run('3', { hn: 'failed', other: 'failed' });
  expect(contents).toHaveLength(1);
  expect(contents[0]?.split('\n')).toHaveLength(2);
  expect(contents[0]).toContain('Last error: failure [redacted] [redacted].');
  expect(JSON.stringify(await env.DB.prepare('SELECT last_error FROM sources').all())).not.toContain('private-token');
  expect(await listPending(env.DB)).toEqual([]);
});

it.each(['run', 'tick'])('retries a failed send on the next %s without marking sent early', async (retry) => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await source();
    await run('1', { hn: 'failed' });
    await run('2', { hn: 'failed' });
    sendStatus = 500;
    await run('3', { hn: 'failed' });
    expect(await listPending(env.DB)).toHaveLength(1);
    expect(logged).toHaveBeenCalled();
    sendStatus = 204;
    if (retry === 'run') await run('4', { hn: 'failed' });
    else await watchdog(env, { clock: () => now, alerter });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toContain('Source failing: hn');
    expect(await listPending(env.DB)).toEqual([]);
  } finally { logged.mockRestore(); }
});

it('watchdog repeats a stall alert every nine hours until a run completes', async () => {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, finished_at, status, lease_until, config_version) VALUES ('old', 0, 0, ?, 'completed', 0, 'test')").bind(now - 9 * 3_600_000).run();
  await watchdog(env, { clock: () => now, alerter });
  await watchdog(env, { clock: () => now + 9 * 3_600_000 - 1, alerter });
  expect(contents).toHaveLength(1);
  await watchdog(env, { clock: () => now + 9 * 3_600_000, alerter });
  expect(contents).toHaveLength(2);
  expect(contents[1]).toContain('Pipeline stalled:');
  await run('new', {});
  expect(contents[2]).toBe('✅ Pipeline recovered: run new completed.');
  expect(contents).toHaveLength(3);
});

it('watchdog alerts at nine hours once and a completing run queues one recovery', async () => {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, finished_at, status, lease_until, config_version) VALUES ('old', 0, 0, ?, 'completed', 0, 'test')").bind(now - 9 * 3_600_000).run();
  await watchdog(env, { clock: () => now - 1, alerter });
  expect(contents).toEqual([]);
  await watchdog(env, { clock: () => now, alerter });
  await watchdog(env, { clock: () => now + 1, alerter });
  expect(contents).toEqual(['⚠️ Pipeline stalled: no run has completed since 2026-10-25T03:00:00.000Z (9h).']);
  await run('new', {});
  await run('newer', {});
  expect(contents[1]).toBe('✅ Pipeline recovered: run new completed.');
  expect(contents).toHaveLength(2);
});

it('a replayed alert stage does not advance health twice', async () => {
  await source();
  await run('one', { hn: 'failed' });
  await alertStage({ runId: 'one', now, env, db: env.DB, cfg: seededConfig, stats: {}, http }, { alerter });
  expect(await env.DB.prepare("SELECT consecutive_failures FROM sources WHERE id = 'hn'").first()).toEqual({ consecutive_failures: 1 });
});

it('a stalled watchdog send failure stays pending and the scheduled watchdog retries it', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('unfinished', 0, ?, 'running', 0, 'test')").bind(now - 10 * 3_600_000).run();
    sendStatus = 500;
    await watchdog(env, { clock: () => now, alerter });
    expect((await listPending(env.DB)).map(row => row.alert.kind).sort()).toEqual(['pipeline_stalled', 'run_failed']);
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchImpl);
    const ctx = createExecutionContext();
    const event = { cron: WATCHDOG_CRON, scheduledTime: now, noRetry() {} };
    await worker.scheduled(event, { ...env, ADMIN_ALERT_WEBHOOK: 'https://example.com' }, ctx);
    await waitOnExecutionContext(ctx);
    expect(contents.join('\n')).toContain('Pipeline stalled: no run has completed since 2026-10-25T02:00:00.000Z (10h).');
    expect(contents.join('\n')).toContain('Run failed: run unfinished failed at start.');
    expect(await listPending(env.DB)).toEqual([]);
  } finally { logged.mockRestore(); vi.unstubAllGlobals(); }
});

it('watchdog raises no alert before any run has started', async () => {
  await watchdog(env, { clock: () => now, alerter });
  expect(contents).toEqual([]);
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM alerts').first()).toEqual({ count: 0 });
});

it('watchdog ticks preserve operator settings and the Config version', async () => {
  const before = (await env.DB.prepare('SELECT * FROM settings ORDER BY key').all()).results;
  const version = (await loadConfig(env.DB)).version;
  for (const tick of [now, now + 3_600_000]) {
    await watchdog(env, { clock: () => tick, alerter });
    expect((await env.DB.prepare('SELECT * FROM settings ORDER BY key').all()).results).toEqual(before);
    expect((await loadConfig(env.DB)).version).toBe(version);
  }
});

it('watchdog detects an empty runs table after nine hours even with broken pipeline settings, then recovers once', async () => {
  await env.DB.prepare('DELETE FROM settings').run();
  await watchdog(env, { clock: () => now, alerter });
  await watchdog(env, { clock: () => now + 9 * 3_600_000 - 1, alerter });
  expect(contents).toEqual([]);
  await watchdog(env, { clock: () => now + 9 * 3_600_000, alerter });
  await watchdog(env, { clock: () => now + 10 * 3_600_000, alerter });
  expect(contents).toHaveLength(1);
  expect(contents[0]).toContain('Pipeline stalled:');
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, finished_at, status, lease_until, config_version) VALUES ('recovered', ?, ?, ?, 'completed', 0, 'test')")
    .bind(now + 10 * 3_600_000, now + 10 * 3_600_000, now + 10 * 3_600_000).run();
  await watchdog(env, { clock: () => now + 10 * 3_600_000, alerter });
  await watchdog(env, { clock: () => now + 11 * 3_600_000, alerter });
  expect(contents).toHaveLength(2);
  expect(contents[1]).toContain('Pipeline recovered: run recovered completed.');
});

it('watchdog alerts once for a run started ten hours ago that never completed', async () => {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('unfinished', 0, ?, 'running', 0, 'test')").bind(now - 10 * 3_600_000).run();
  await watchdog(env, { clock: () => now, alerter });
  await watchdog(env, { clock: () => now + 1, alerter });
  expect(contents).toEqual(['⚠️ Run failed: run unfinished failed at start. Error: lease expired at start.\n⚠️ Pipeline stalled: no run has completed since 2026-10-25T02:00:00.000Z (10h).']);
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM alerts').first()).toEqual({ count: 2 });
});

it('watchdog marks expired running runs as failed with lease-expiry error and keeps other stats', async () => {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version, stats) VALUES ('expired-matched', 0, ?, 'running', ?, 'matched', 'test', ?)")
    .bind(now - 3_600_000, now - 1, JSON.stringify({ fetched: 42 })).run();
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version) VALUES ('expired-start', 0, ?, 'running', ?, NULL, 'test')")
    .bind(now - 3_600_000, now).run();
  await watchdog(env, { clock: () => now, alerter });
  const matched = await env.DB.prepare("SELECT status, finished_at, lease_until, stats FROM runs WHERE id = 'expired-matched'")
    .first<{ status: string; finished_at: number | null; lease_until: number; stats: string }>();
  expect(matched).toMatchObject({ status: 'failed', finished_at: now, lease_until: 0 });
  expect(JSON.parse(matched!.stats)).toEqual({ fetched: 42, error: 'lease expired at matched' });
  const atStart = await env.DB.prepare("SELECT status, finished_at, lease_until, stats FROM runs WHERE id = 'expired-start'")
    .first<{ status: string; finished_at: number | null; lease_until: number; stats: string }>();
  expect(atStart).toMatchObject({ status: 'failed', finished_at: now, lease_until: 0 });
  expect(JSON.parse(atStart!.stats)).toEqual({ error: 'lease expired at start' });
  expect(contents).toEqual(['⚠️ Run failed: run expired-matched failed at matched. Error: lease expired at matched.\n⚠️ Run failed: run expired-start failed at start. Error: lease expired at start.']);
  await watchdog(env, { clock: () => now + 1, alerter });
  expect(contents).toHaveLength(1);
});

it('watchdog leaves active running, completed, and failed runs untouched', async () => {
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version, stats) VALUES ('active', 0, ?, 'running', ?, 'fetched', 'test', ?)")
    .bind(now - 60_000, now + 1, JSON.stringify({ fetched: 5 })).run();
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, finished_at, status, lease_until, stage, config_version, stats) VALUES ('done', 0, ?, ?, 'completed', 0, 'alerted', 'test', ?)")
    .bind(now - 3_600_000, now - 100, JSON.stringify({ storiesPublished: 3 })).run();
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, finished_at, status, lease_until, stage, config_version, stats) VALUES ('errored', 0, ?, ?, 'failed', 0, 'scored', 'test', ?)")
    .bind(now - 3_600_000, now - 200, JSON.stringify({ error: 'scored: boom' })).run();
  await watchdog(env, { clock: () => now, alerter });
  expect(await env.DB.prepare("SELECT status, finished_at, lease_until, stats FROM runs WHERE id = 'active'").first())
    .toEqual({ status: 'running', finished_at: null, lease_until: now + 1, stats: JSON.stringify({ fetched: 5 }) });
  expect(await env.DB.prepare("SELECT status, finished_at, lease_until, stats FROM runs WHERE id = 'done'").first())
    .toEqual({ status: 'completed', finished_at: now - 100, lease_until: 0, stats: JSON.stringify({ storiesPublished: 3 }) });
  expect(await env.DB.prepare("SELECT status, finished_at, lease_until, stats FROM runs WHERE id = 'errored'").first())
    .toEqual({ status: 'failed', finished_at: now - 200, lease_until: 0, stats: JSON.stringify({ error: 'scored: boom' }) });
});

async function paidRun(http: Http, stats: RunStats = {}) {
  await env.DB.prepare('DELETE FROM spend').run();
  await env.DB.prepare('DELETE FROM items').run();
  await env.DB.prepare('DELETE FROM watchlist').run();
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, since_id, added_at) VALUES ('alice', '42', '11', 0)").run();
  // Seen by an earlier run, so it must not count as new in this one.
  await env.DB.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('known', 'x', '12', 'X post', ?)").bind(now - 3 * 3_600_000).run();
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version, stats) VALUES ('paid', ?, ?, 'running', ?, 'test', ?)")
    .bind(now, now, now + 60_000, JSON.stringify(stats)).run();
  const ctx = { runId: 'paid', now, env: { ...env, X_BEARER: 'token' }, db: env.DB, cfg: seededConfig, stats: { ...stats }, http };
  await fetchStage(ctx);
  await alertStage(ctx, { alerter });
  return ctx;
}

it('alerts when X spent money and stored 0 new Items, including after a partial fetch failure', async () => {
  await paidRun(new Http(async () => Response.json(tweets), { sleep: async () => undefined }));
  expect(await env.DB.prepare("SELECT new_items FROM run_sources WHERE source_id = 'x'").first()).toEqual({ new_items: 0 });
  expect(contents).toEqual(['⚠️ Paid Source empty: X spent $0.005 in run paid and stored 0 new Items.']);
});

it('does not alert for a paid Source when nothing was spent, the Source was skipped, or an Item was new', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  for (const [id, status, newItems, spent] of [['zero', 'ok', 0, 0], ['skip', 'skipped_cap', 0, 0.02], ['fresh', 'ok', 1, 0.02]] as const) {
    await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES (?, ?, ?, 'running', 0, 'test')").bind(id, now, now).run();
    await env.DB.prepare('INSERT INTO run_sources (run_id, source_id, status, fetched, new_items) VALUES (?, ?, ?, 0, ?)').bind(id, 'x', status, newItems).run();
    await alertStage({ runId: id, now, env, db: env.DB, cfg: seededConfig, stats: { paidSpend: { x: spent } }, http }, { alerter });
  }
  expect(contents).toEqual([]);
});

it('records paid spend when X fails after charging, and a replayed alert stage does not duplicate the alert', async () => {
  const ctx = await paidRun(new Http(async () => Response.json({ data: [{ id: '12', text: 'Broken' }] }), { sleep: async () => undefined }));
  expect(contents[0]).toContain('Paid Source empty: X spent $0.005 in run paid');
  await alertStage(ctx, { alerter });
  expect(contents).toHaveLength(1);
});

async function relevanceRun(id: string, relevance: { asked: number; answered: number } | undefined, at: number) {
  const stats: RunStats = relevance === undefined ? {} : { relevance: { ...relevance, passed: 0, failed: 0, held: 0, free: 0 } };
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version, stats) VALUES (?, ?, ?, 'running', 0, 'test', ?)")
    .bind(id, at, at, JSON.stringify(stats)).run();
  await alertStage({ runId: id, now: at, env, db: env.DB, cfg: seededConfig, stats, http }, { alerter });
}

it('opens the Relevance check alert once at the third unanswered run, ignores runs that asked nothing, and recovers once', async () => {
  await relevanceRun('r1', { asked: 3, answered: 0 }, now);
  await relevanceRun('r2', { asked: 0, answered: 0 }, now + 1);
  await relevanceRun('r3', undefined, now + 2);
  await relevanceRun('r4', { asked: 2, answered: 0 }, now + 3);
  expect(contents).toEqual([]);
  await relevanceRun('r5', { asked: 4, answered: 0 }, now + 4);
  expect(contents).toEqual(['⚠️ Relevance check down: Haiku gave no answer in 3 runs in a row. New Stories are held.']);
  await relevanceRun('r6', { asked: 1, answered: 0 }, now + 5);
  await relevanceRun('r7', { asked: 0, answered: 0 }, now + 6);
  expect(contents).toHaveLength(1);
  await relevanceRun('r8', { asked: 2, answered: 1 }, now + 7);
  expect(contents[1]).toBe('✅ Relevance check recovered: Haiku is answering again.');
  expect(await env.DB.prepare("SELECT resolved_at FROM alerts WHERE kind = 'relevance_unavailable' AND subject = 'haiku'").first())
    .toEqual({ resolved_at: now + 7 });
  await relevanceRun('r9', { asked: 2, answered: 2 }, now + 8);
  expect(contents).toHaveLength(2);
});

it('a retried alerted stage does not send the Relevance check alert twice', async () => {
  await relevanceRun('a', { asked: 1, answered: 0 }, now);
  await relevanceRun('b', { asked: 1, answered: 0 }, now + 1);
  await relevanceRun('c', { asked: 1, answered: 0 }, now + 2);
  expect(contents).toHaveLength(1);
  await alertStage({
    runId: 'c', now: now + 2, env, db: env.DB, cfg: seededConfig,
    stats: { relevance: { asked: 1, answered: 0, passed: 0, failed: 0, held: 0, free: 0 } }, http,
  }, { alerter });
  expect(contents).toHaveLength(1);
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM alerts WHERE kind = 'relevance_unavailable'").first()).toEqual({ count: 1 });
});

it('resuming fetch keeps earlier paid spend and new Items so the empty alert is not invented or duplicated', async () => {
  await env.DB.prepare('DELETE FROM spend').run();
  await env.DB.prepare('DELETE FROM items').run();
  await env.DB.prepare('DELETE FROM watchlist').run();
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('x', 'x', 'X')").run();
  await env.DB.prepare("INSERT INTO watchlist (handle, x_user_id, since_id, added_at) VALUES ('alice', '42', '12', 0)").run();
  // The Worker died after X Items and cursors were saved but before the fetch checkpoint: only paidSpend, which D1 holds, survived.
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version, stats) VALUES ('paid', ?, ?, 'running', ?, 'test', ?)")
    .bind(now, now, now + 60_000, JSON.stringify({ paidSpend: { x: 0.005 } })).run();
  await env.DB.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('kept', 'x', '12', 'X post', ?)").bind(now).run();
  const ctx = { runId: 'paid', now: now + 1000, env: { ...env, X_BEARER: 'token' }, db: env.DB, cfg: seededConfig, stats: { paidSpend: { x: 0.005 } }, http: new Http(async () => Response.json({ data: [] }), { sleep: async () => undefined }) };
  await fetchStage(ctx);
  expect(await env.DB.prepare("SELECT status, new_items FROM run_sources WHERE source_id = 'x'").first()).toEqual({ status: 'ok', new_items: 1 });
  await alertStage(ctx, { alerter });
  expect(contents).toEqual([]);
});
