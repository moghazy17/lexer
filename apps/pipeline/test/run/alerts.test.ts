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

const now = Date.parse('2026-10-25T12:00:00Z');
const http = new Http(async () => { throw new Error('Unexpected Source HTTP request'); });
const contents: string[] = [];
let sendStatus = 204;
const alerter = new DiscordAlerter('https://example.com', async (_url, init) => {
  if (sendStatus === 204) contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
  return new Response(null, { status: sendStatus });
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM alerts; DELETE FROM run_sources; DELETE FROM runs; DELETE FROM sources; DELETE FROM watchdog_state;');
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
    expect(await listPending(env.DB)).toHaveLength(1);
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchImpl);
    const ctx = createExecutionContext();
    const event = { cron: WATCHDOG_CRON, scheduledTime: now, noRetry() {} };
    await worker.scheduled(event, { ...env, ADMIN_ALERT_WEBHOOK: 'https://example.com' }, ctx);
    await waitOnExecutionContext(ctx);
    expect(contents).toEqual(['⚠️ Pipeline stalled: no run has completed since 2026-10-25T02:00:00.000Z (10h).']);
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
  expect(contents).toEqual(['⚠️ Pipeline stalled: no run has completed since 2026-10-25T02:00:00.000Z (10h).']);
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM alerts').first()).toEqual({ count: 1 });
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
