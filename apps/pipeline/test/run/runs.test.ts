import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { RUN_CRON } from '../../src/env.js';
import worker from '../../src/index.js';
import { runPipeline, type RunContext, type RunStage } from '../../src/run/runPipeline.js';
import { loadConfig } from '../../src/store/settings.js';

const scheduledTime = Date.parse('2026-10-25T11:59:59.999Z');
const now = Date.parse('2026-10-26T01:00:00Z');
const event = { scheduledTime };
const names = ['fetched', 'embedded', 'matched', 'scored', 'maintained', 'summarized', 'alerted'] as const;
const options = { clock: () => now };
const settings = {
  'publish.bar': 1, 'hot.tau_hours': 24, 'hot.rss_contribution': 0.9, 'hot.cap': 1.5,
  'hot.map_knots': [[0, 0], [2, 0.35], [5, 1.4], [6, 1.5]],
  'hot.defaults': { hn: { median: 1.15, mad: 0.5 } },
  'match.t_match': 0.8, 'match.t_anchor': 0.7, 'relevance.threshold': 0, 'relevance.version': '1',
  'hn.min_points': 20, 'summary.max_per_run': 40, 'budget.haiku_usd': 3,
  'budget.x_usd': 5, 'budget.workers_ai_neurons_day': 10000,
};

async function row(id = '2026-10-25T09') {
  return env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(id).first<{
    id: string; scheduled_for: number; started_at: number; finished_at: number | null;
    status: string; lease_until: number; stage: string | null; config_version: string; stats: string;
  }>();
}

function stages(visit: (name: string, ctx: RunContext) => Promise<void>): Record<RunStage, (ctx: RunContext) => Promise<void>> {
  return Object.fromEntries(names.map(name => [name, (ctx: RunContext) => visit(name, ctx)])) as Record<RunStage, (ctx: RunContext) => Promise<void>>;
}

async function seedRun(id: string, status: string, leaseUntil: number, stage: string | null = null) {
  await env.DB.prepare(`INSERT INTO runs
    (id, scheduled_for, started_at, status, lease_until, stage, config_version, stats)
    VALUES (?, ?, ?, ?, ?, ?, 'old', '{"items":3}')`)
    .bind(id, scheduledTime, now - 100, status, leaseUntil, stage).run();
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM runs').run();
  await env.DB.prepare('DELETE FROM settings').run();
  await env.DB.batch(Object.entries(settings).map(([key, value]) =>
    env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(key, JSON.stringify(value), now)));
});

describe('scheduled runs with local D1', () => {
  it('uses the scheduled UTC slot, holds a 20 minute lease and checkpoints ordered stages and stats', async () => {
    const visited: string[] = [];
    const cfg = await loadConfig(env.DB);
    let previous: string | null = null;
    await runPipeline(event, env, { ...options, stages: stages(async (name, ctx) => {
      expect(await row()).toMatchObject({ status: 'running', stage: previous, lease_until: now + 20 * 60_000 });
      expect(ctx).toMatchObject({ runId: '2026-10-25T09', now, cfg });
      expect(ctx.db).toBe(env.DB);
      expect(ctx.env).toBe(env);
      visited.push(name);
      ctx.stats.items = visited.length;
      previous = name;
    }) });
    expect(visited).toEqual(names);
    expect(await row()).toMatchObject({ scheduled_for: Date.parse('2026-10-25T09:00:00Z'), started_at: now,
      finished_at: now, status: 'completed', lease_until: 0, stage: 'alerted', config_version: cfg.version });
    expect(JSON.parse((await row())!.stats)).toEqual({ items: 7, stageMs: Object.fromEntries(names.map(name => [name, 0])) });
  });

  it.each(['2026-10-25T06', '2026-10-25T09'])('refuses an unexpired lease held by %s', async id => {
    await seedRun(id, 'running', now + 1);
    await runPipeline(event, env, { ...options, stages: stages(async () => { throw new Error('must not run'); }) });
    expect(await row(id)).toMatchObject({ status: 'running', lease_until: now + 1 });
    if (id !== '2026-10-25T09') expect(await row()).toBeNull();
  });

  it.each([scheduledTime, scheduledTime + 3 * 60 * 60_000])('allows exactly one concurrent invocation for competing scheduled time %s', async competingTime => {
    let visits = 0;
    const runOptions = { ...options, stages: stages(async () => { visits++; }) };
    await Promise.all([runPipeline(event, env, runOptions), runPipeline({ scheduledTime: competingTime }, env, runOptions)]);
    expect(visits).toBe(7);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM runs').first()).toEqual({ count: 1 });
  });

  it.each(['failed', 'running'])('resumes a %s slot after its checkpoint and retains accumulated stats', async status => {
    await seedRun('2026-10-25T09', status, now, 'scored');
    const visited: string[] = [];
    await runPipeline(event, env, { ...options, stages: stages(async (name, ctx) => {
      visited.push(name);
      expect(ctx.stats.items).toBe(3);
    }) });
    expect(visited).toEqual(['maintained', 'summarized', 'alerted']);
    expect(await row()).toMatchObject({ status: 'completed' });
    expect(JSON.parse((await row())!.stats)).toEqual({ items: 3, stageMs: { maintained: 0, summarized: 0, alerted: 0 } });
  });

  it('keeps checkpointed stage durations and adds elapsed time when a run resumes', async () => {
    let clockNow = now;
    const clock = () => clockNow;
    const error = new Error('retry embedding');
    await expect(runPipeline(event, env, { clock, stages: {
      fetched: async () => { clockNow += 1234; },
      embedded: async () => { throw error; },
    } })).rejects.toBe(error);
    await runPipeline(event, env, { clock, stages: stages(async name => {
      const checkpoint = await row();
      if (name === 'embedded') expect(JSON.parse(checkpoint!.stats).stageMs).toEqual({ fetched: 1234 });
      if (name === 'matched') expect(JSON.parse(checkpoint!.stats).stageMs).toEqual({ fetched: 1234, embedded: 567 });
      if (name === 'embedded') clockNow += 567;
    }) });
    expect(JSON.parse((await row())!.stats).stageMs).toEqual({
      fetched: 1234, embedded: 567, matched: 0, scored: 0, maintained: 0, summarized: 0, alerted: 0,
    });
  });

  it('retains another expired slot and its checkpoint while allowing a new slot', async () => {
    await seedRun('2026-10-25T06', 'running', now, 'matched');
    await runPipeline(event, env, options);
    expect(await row('2026-10-25T06')).toMatchObject({ status: 'running', lease_until: now, stage: 'matched' });
    expect(await row()).toMatchObject({ status: 'completed' });
  });

  it('leaves a completed slot untouched', async () => {
    await seedRun('2026-10-25T09', 'completed', 0, 'alerted');
    const before = await row();
    await runPipeline(event, env, { ...options, stages: stages(async () => { throw new Error('must not run'); }) });
    expect(await row()).toEqual(before);
  });

  it('releases a failed lease, rethrows the error and retries the unfinished stage', async () => {
    const error = new Error('embedding failed');
    await expect(runPipeline(event, env, { ...options, stages: {
      fetched: async ctx => { ctx.stats.items = 5; },
      embedded: async ctx => { ctx.stats.attempts = 1; throw error; },
    } })).rejects.toBe(error);
    expect(await row()).toMatchObject({ status: 'failed', lease_until: 0, finished_at: now, stage: 'fetched' });
    expect(JSON.parse((await row())!.stats)).toEqual({
      items: 5, attempts: 1, stageMs: { fetched: 0 }, error: 'embedded: Error: embedding failed',
    });
    const visited: string[] = [];
    await runPipeline(event, env, { ...options, stages: stages(async name => { visited.push(name); }) });
    expect(visited).toEqual(names.slice(1));
    expect(await row()).toMatchObject({ status: 'completed' });
    expect(JSON.parse(String((await row())!.stats))).not.toHaveProperty('error');
  });

  it('fences an expired invocation after the same slot has been taken over', async () => {
    let clockNow = now;
    await expect(runPipeline(event, env, { clock: () => clockNow, stages: {
      fetched: async () => {
        clockNow += 20 * 60_000;
        await runPipeline(event, env, { clock: () => clockNow });
      },
    } })).rejects.toThrow('lease lost');
    expect(await row()).toMatchObject({ status: 'completed', stage: 'alerted', finished_at: clockNow });
  });

  it('releases an expired lease when a stage throws without a takeover', async () => {
    let clockNow = now;
    const error = new Error('stage timed out');
    await expect(runPipeline(event, env, { clock: () => clockNow, stages: {
      fetched: async () => { clockNow += 20 * 60_000; throw error; },
    } })).rejects.toBe(error);
    expect(await row()).toMatchObject({ status: 'failed', lease_until: 0, stage: null, finished_at: clockNow });
  });

  it('dispatches the run cron to the real pipeline', async () => {
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: RUN_CRON, scheduledTime, noRetry() {} }, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await row()).toMatchObject({ status: 'completed', stage: 'alerted' });
  });
});

describe('main module', () => {
  it('exports only the default handler, because workerd loads every named export as an entrypoint', async () => {
    expect(Object.keys(await import('../../src/index.js'))).toEqual(['default']);
  });
});
