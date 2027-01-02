import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi, afterEach } from 'vitest';
import { isSummarizerUnavailable, summarizeStage } from '../../src/run/stages/summarize.js';
import { FALLBACK_SUMMARY_TIMEOUT_MS, SUMMARY_STAGE_BUDGET_MS, SUMMARY_TIMEOUT_MS } from '../../src/run/stages/summarize.js';
import { matchStage } from '../../src/run/stages/match.js';
import { Http } from '../../src/sources/http.js';
import { SUMMARY_REQUEST_VERSION } from '../../src/domain/summaryPrompt.js';
import { HaikuSummarizer, ModelError } from '../../src/ports/summarizer.js';
import { seededConfig } from '../domain/helpers/config.js';
import { context, now, reset, story, item } from '../fixtures/vectors/setup.js';

const raw = { headline: 'A new tool supports local development', summary: 'Developers can now run the tool on their own machines. The release adds support for offline work.', topic: 'Tools', key_names: [] };
const haiku = { mode: 'haiku' as const, async summarize() { return { raw, costUsd: 0.001 }; } };
beforeEach(reset);
afterEach(() => vi.useRealTimers());

it('excludes tracking-only GitHub Items from the Sources recorded at summary time', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE sources SET publisher = NULL WHERE kind != 'rss'").run();
  await item('tracked', { source: 'github' });
  await env.DB.prepare("UPDATE items SET story_id = 'a', tracked_only = 1 WHERE id = 'tracked'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku });
  expect(await env.DB.prepare("SELECT summary_sources FROM stories WHERE id = 'a'").first())
    .toEqual({ summary_sources: '["Lab"]' });
});

it('classifies model and transport failures without hiding programming errors', async () => {
  expect(isSummarizerUnavailable(Object.assign(new Error('model unavailable'), { name: 'AiError' }))).toBe(true);
  expect(isSummarizerUnavailable(new TypeError('bug'))).toBe(false);
  expect(isSummarizerUnavailable(new RangeError('bug'))).toBe(false);
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await expect(summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() { throw new TypeError('bug'); } } })).rejects.toThrow('bug');
});

it('writes a validated summary and its Source baseline, with actual spend and run counts', async () => {
  await story('a');
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku });
  expect(await env.DB.prepare('SELECT headline, summary, topic, key_names, summary_mode, summary_sources, summarized_at, summary_failures FROM stories').first())
    .toEqual({ ...raw, key_names: '[]', summary_mode: 'haiku', summary_sources: '["Lab"]', summarized_at: now, summary_failures: 0 });
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1 } }, spend: { haiku: 0.001, x: 0, workers_ai: 0 } });
});

it.each(['first', 'rewrite'] as const)('rejects invalid Haiku %s output and retries in a later run without same-run fallback', async need => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  if (need === 'rewrite') await env.DB.prepare("UPDATE stories SET summary_mode = 'haiku', headline = 'Previous headline', summary = 'Previous text.'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need }];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() { return { raw: { ...raw, topic: 'Invalid' }, costUsd: 0.001 }; } },
    fallback: { mode: 'fallback', async summarize() { throw new Error('Must wait until the next run'); } } });
  expect(await env.DB.prepare('SELECT summary_failures, summary FROM stories').first())
    .toEqual({ summary_failures: 1, summary: need === 'rewrite' ? 'Previous text.' : null });
  expect(ctx.stats).toMatchObject({ summaries: { rejected: { haiku: 1 }, written: { fallback: 0, links_only: need === 'first' ? 1 : 0 } } });
  const next = { ...ctx, runId: 'next', now: now + 3 * 3600000, stats: { summaryNeeds: ctx.stats.summaryNeeds! } };
  await summarizeStage(next, { haiku });
  expect(await env.DB.prepare('SELECT summary_failures, summarized_at FROM stories').first()).toEqual({ summary_failures: 0, summarized_at: next.now });
});

it('defers malformed Haiku JSON instead of treating a parse failure as a model outage', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() { return { raw: '{', invalidJson: true }; } },
    fallback: { mode: 'fallback', async summarize() { return { raw, neurons: 100, costUsd: 0 }; } } });
  expect(await env.DB.prepare('SELECT summary_failures, summary_mode FROM stories').first()).toEqual({ summary_failures: 1, summary_mode: 'links_only' });
});

it('takes the hottest needs first, skips hidden Stories and leaves excess Stories for the next run', async () => {
  for (const id of ['a', 'b', 'hidden']) await story(id, { hidden: id === 'hidden' });
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET hot_score = CASE id WHEN 'hidden' THEN 100 WHEN 'b' THEN 10 ELSE 1 END").run();
  const ctx = context(); ctx.stats.summaryNeeds = ['a', 'hidden', 'b'].map(storyId => ({ storyId, need: 'first' }));
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, summary: { maxPerRun: 1 } } }, { haiku });
  expect((await env.DB.prepare('SELECT id, summary_mode FROM stories ORDER BY id').all()).results)
    .toEqual([{ id: 'a', summary_mode: 'links_only' }, { id: 'b', summary_mode: 'haiku' }, { id: 'hidden', summary_mode: 'none' }]);
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1 }, deferred: { haiku: 1 } } });
});

it.each([['same', ['rss:lab']], ['one new', ['x']], ['two new', ['x', 'github']]] as const)
('rewrites only for two new Sources when gaining %s Sources', async (_label, sources) => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE sources SET publisher = NULL WHERE kind != 'rss'").run();
  await env.DB.prepare('UPDATE stories SET published_at = ?').bind(now).run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku });
  for (const source of sources) {
    await item(`new-${source}`, { source });
    await env.DB.prepare("UPDATE items SET story_id = 'a' WHERE id = ?").bind(`new-${source}`).run();
  }
  const next = context(now + 3 * 3600000, 'next');
  await env.DB.prepare("INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version) VALUES ('next', ?, ?, 'running', 0, 'test')").bind(next.now, next.now).run();
  await matchStage(next); await summarizeStage(next, { haiku });
  expect(await env.DB.prepare('SELECT summarized_at FROM stories').first()).toEqual({ summarized_at: sources.length === 2 ? next.now : now });
  if (sources.length === 2) expect(await env.DB.prepare('SELECT summary_sources FROM stories').first()).toEqual({ summary_sources: '["Lab","github","x"]' });
});

it('builds bounded permitted model input through official APIs and removes unsupported key names', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET repo = 'org/tool', hf_model = 'org/model', excerpt = ?, title = 'Tool supports AI' ").bind('e'.repeat(1000)).run();
  const ctx = { ...context(), http: new Http(async url => {
    if (String(url).includes('readme')) return new Response('r'.repeat(2000));
    if (String(url).includes('README')) return new Response('m'.repeat(2000));
    if (String(url).endsWith('/a.json')) return Response.json({ kids: [1, 2, 3, 4] });
    return Response.json({ by: 'private-name', text: 'c'.repeat(400) });
  }) };
  ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize(input) {
    expect(input).toEqual({ items: [{ title: 'Tool supports AI', excerpt: 'e'.repeat(1000) }], readmeHead: 'r'.repeat(1500), modelCardHead: 'm'.repeat(1500), topComments: Array(3).fill('c'.repeat(300)) });
    return { raw: { ...raw, key_names: ['Tool', 'Invented'] }, costUsd: 0.001 };
  } } });
  expect(await env.DB.prepare('SELECT key_names FROM stories').first()).toEqual({ key_names: '["Tool"]' });
});

it('treats a timed-out Haiku as unavailable and completes with fallback', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  vi.useFakeTimers();
  const pending = summarizeStage(ctx, { haiku: { mode: 'haiku', summarize() { started(); return new Promise(() => {}); } },
    fallback: { mode: 'fallback', async summarize() { return { raw, costUsd: 0, neurons: 100 }; } } });
  await ready; await vi.advanceTimersByTimeAsync(SUMMARY_TIMEOUT_MS); vi.useRealTimers(); await pending;
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'fallback' });
});

it('gives the slower Workers AI fallback its own longer deadline', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  vi.useFakeTimers();
  const pending = summarizeStage(ctx, { fallback: { mode: 'fallback', summarize() {
    started();
    return new Promise(resolve => setTimeout(() => resolve({ raw, costUsd: 0, neurons: 100 }), SUMMARY_TIMEOUT_MS + 10_000));
  } } });
  await ready; await vi.advanceTimersByTimeAsync(SUMMARY_TIMEOUT_MS + 10_000); vi.useRealTimers(); await pending;
  expect(SUMMARY_TIMEOUT_MS + 10_000).toBeLessThan(FALLBACK_SUMMARY_TIMEOUT_MS);
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: 'fallback' });
});

it.each([undefined, '0', '1'])('uses the production Haiku gateway only when explicitly enabled (%s)', async flag => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = { ...context(), env: { ...env, ANTHROPIC_API_KEY: 'fake-key', ANTHROPIC_VIA_GATEWAY: flag,
    AI_GATEWAY_ACCOUNT: 'account', AI_GATEWAY_ID: 'gateway', AI_GATEWAY_TOKEN: 'fake-gateway-token' },
    http: new Http(async (url, init) => {
      expect(String(url)).toBe('https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic/v1/messages');
      expect(new Headers(init?.headers).get('cf-aig-authorization')).toBe('Bearer fake-gateway-token');
      return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(raw) }], usage: { input_tokens: 1000, output_tokens: 200 } });
    }),
  };
  ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { fallback: { mode: 'fallback', async summarize() { return { raw, costUsd: 0, neurons: 100 }; } } });
  expect(await env.DB.prepare('SELECT summary_mode FROM stories').first()).toEqual({ summary_mode: flag === '1' ? 'haiku' : 'fallback' });
  expect(ctx.stats.spend).toMatchObject({ haiku: expect.closeTo(flag === '1' ? 0.0002 : 0, 10), workers_ai: flag === '1' ? 0 : 100 });
});

it('stops requesting summaries once the stage budget is spent and defers the rest to the next run', async () => {
  await story('a'); await story('b');
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }, { storyId: 'b', need: 'first' }];
  let time = 0;
  const slowHaiku = { mode: 'haiku' as const, async summarize() { time += SUMMARY_STAGE_BUDGET_MS; return { raw, costUsd: 0.001 }; } };
  await summarizeStage(ctx, { haiku: slowHaiku, clock: () => time });
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM stories WHERE summary_mode = 'haiku'").first())).toEqual({ n: 1 });
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1 }, deferred: { haiku: 1 } } });
});

it('preserves an existing summary when a rewrite has no usable model', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET summary_mode = 'haiku', headline = 'Previous', summary = 'Previous text.'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'rewrite' }];
  await summarizeStage(ctx, { fallback: { mode: 'fallback', async summarize() { return { raw: {}, costUsd: 0, neurons: 1 }; } } });
  expect(await env.DB.prepare('SELECT headline, summary, summary_mode FROM stories').first()).toEqual({ headline: 'Previous', summary: 'Previous text.', summary_mode: 'haiku' });
});

it('defers the links-only Headline for an X-only Story when no model is available', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'x'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { fallback: { mode: 'fallback', async summarize() { throw new ModelError('offline in tests'); } } });
  expect(await env.DB.prepare('SELECT headline, summary_mode, summarized_at FROM stories').first())
    .toEqual({ headline: null, summary_mode: 'none', summarized_at: null });
  expect(ctx.stats.summaries).toMatchObject({ written: { links_only: 0 }, deferred: { links_only: 1 } });
});

it('counts a rejected answer for an X-only Story, so its retries end', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'x'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() { return { raw: {}, costUsd: 0 }; } } });
  expect(await env.DB.prepare('SELECT headline, summary_failures FROM stories').first()).toEqual({ headline: null, summary_failures: 1 });
});

it('writes a links-only Headline after a rejected first attempt and falls back after two failures', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  const invalid = { mode: 'haiku' as const, async summarize() { return { raw: {}, costUsd: 0.001 }; } };
  const fallback = { mode: 'fallback' as const, async summarize() { return { raw, costUsd: 0, neurons: 10 }; } };
  await summarizeStage(ctx, { haiku: invalid, fallback });
  expect(await env.DB.prepare('SELECT headline, summary_mode, summary_failures FROM stories').first()).toMatchObject({ headline: expect.any(String), summary_mode: 'links_only', summary_failures: 1 });
  await summarizeStage({ ...ctx, runId: 'second', now: now + 1 }, { haiku: invalid, fallback });
  await summarizeStage({ ...ctx, runId: 'third', now: now + 2 }, { haiku: invalid, fallback });
  expect(await env.DB.prepare('SELECT summary_mode, summary_failures FROM stories').first()).toEqual({ summary_mode: 'fallback', summary_failures: 2 });
});

it('does not repeat a summary already written in the same run', async () => {
  await story('a'); await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku });
  await summarizeStage({ ...ctx, now: now + 1000 }, { haiku });
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first()).toEqual({ spent: 0.001 });
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1 } } });
});

it('on resume, skips Stories already attempted in this run, including a rejected one, and counts them toward the limit', async () => {
  await story('a'); await story('b'); await story('c');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET hot_score = CASE id WHEN 'a' THEN 3 WHEN 'b' THEN 2 ELSE 1 END").run();
  const needs = [{ storyId: 'a', need: 'first' }, { storyId: 'b', need: 'first' }, { storyId: 'c', need: 'first' }] as const;
  const calls: string[] = [];
  const rejecting = { mode: 'haiku' as const, async summarize(input: { items: readonly { title: string }[] }) {
    calls.push(input.items[0]!.title);
    return { raw: { ...raw, topic: 'Invalid' }, costUsd: 0.001 };
  } };
  const first = context(); first.stats.summaryNeeds = [...needs];
  await summarizeStage(first, { haiku: rejecting, fallback: { mode: 'fallback', async summarize() { throw new ModelError('down'); } } });
  expect(calls).toHaveLength(6);

  const limited = { ...seededConfig, summary: { maxPerRun: 2 } };
  const resumed = { ...context(now + 60_000), cfg: limited }; resumed.stats.summaryNeeds = [...needs];
  await summarizeStage(resumed, { haiku: rejecting });
  expect(calls).toHaveLength(6);
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first()).toEqual({ spent: 0.006 });
});
it('retries a previously selected Private Story and never uses fallback for it', async () => {
  await story('private');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("UPDATE stories SET selected_at = ?, selected_as = 'find', hot_score = 5").bind(now - 1).run();
  const unavailable = vi.fn(async () => { throw new ModelError('offline'); });
  const fallback = vi.fn(async () => ({ raw }));
  const ctx = context();
  await summarizeStage(ctx, { haiku: { mode: 'haiku', summarize: unavailable }, fallback: { mode: 'fallback', summarize: fallback } });
  expect(unavailable).toHaveBeenCalledTimes(1);
  await summarizeStage(ctx, { haiku, fallback: { mode: 'fallback', summarize: fallback } });
  expect(await env.DB.prepare('SELECT summary FROM stories').first('summary')).toBeNull();
  await summarizeStage(context(now + 10, 'next'), { haiku });
  expect(fallback).not.toHaveBeenCalled();
  expect(await env.DB.prepare('SELECT summary, published_at, selected_at, selected_as, hot_score FROM stories').first())
    .toEqual({ summary: raw.summary, published_at: null, selected_at: now - 1, selected_as: 'find', hot_score: 5 });
});

it('reserves and reconciles a correction separately and writes the corrected summary', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  const reservations: number[] = [];
  const summarize = vi.fn(async () => {
    const spend = await env.DB.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first<number>('spent');
    reservations.push(spend!);
    return reservations.length === 1 ? { raw: 'invalid', costUsd: 0.001 } : { raw, costUsd: 0.002 };
  });
  await summarizeStage(ctx, { haiku: { mode: 'haiku', summarize } });
  expect(summarize).toHaveBeenCalledTimes(2);
  expect(reservations[0]).toBeGreaterThan(0);
  expect(reservations[1]! - 0.001).toBeGreaterThan(reservations[0]!);
  expect(ctx.stats).toMatchObject({ summaries: { written: { haiku: 1 }, corrections: { asked: 1, succeeded: 1 } },
    spend: { haiku: 0.003 } });
  expect(await env.DB.prepare('SELECT summary_failures FROM stories').first('summary_failures')).toBe(0);
});

it('stops each model after three consecutive calls without an answer', async () => {
  for (const id of ['a', 'b', 'c', 'd']) await story(id);
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = ['a', 'b', 'c', 'd'].map(storyId => ({ storyId, need: 'first' }));
  const failed = () => vi.fn(async () => { throw new ModelError('offline'); });
  const primary = failed(); const fallback = failed();
  await summarizeStage(ctx, { haiku: { mode: 'haiku', summarize: primary }, fallback: { mode: 'fallback', summarize: fallback } });
  expect(primary).toHaveBeenCalledTimes(3);
  expect(fallback).toHaveBeenCalledTimes(3);
  expect(await env.DB.prepare('SELECT sum(summary_failures + summary_fallback_failures) FROM stories').first()).toEqual({
    'sum(summary_failures + summary_fallback_failures)': 0,
  });
});
it('asks for Published Stories first, then held Stories, then the Private backlog, ordered by Hot score', async () => {
  const order = ['published-hot', 'published-cool', 'held', 'private-hot', 'private-cool'];
  for (const id of order) await story(id);
  await env.DB.prepare("UPDATE items SET title = id, source_id = 'rss:lab'").run();
  await env.DB.prepare(`UPDATE stories SET hot_score = CASE id
      WHEN 'private-hot' THEN 50 WHEN 'held' THEN 40 WHEN 'private-cool' THEN 30 WHEN 'published-hot' THEN 20 ELSE 10 END,
    selected_at = CASE WHEN id LIKE 'private-%' THEN ? END,
    published_at = CASE WHEN id LIKE 'published-%' THEN ? END`).bind(now - 1, now - 1).run();
  const ctx = context();
  ctx.stats.summaryNeeds = [
    { storyId: 'held', need: 'held', reason: 'find' },
    { storyId: 'published-cool', need: 'first' }, { storyId: 'published-hot', need: 'first' },
  ];
  const calls: string[] = [];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize(input) {
    calls.push(input.items[0]!.title);
    return { raw, costUsd: 0 };
  } } });
  expect(calls).toEqual(order);
  expect(ctx.stats.summaries).toMatchObject({ private: { written: 2 }, written: { haiku: 3 } });
});

it.each(['cap', 'stage budget', 'model error'] as const)('counts a single unusable answer when a correction runs into the %s', async reason => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context();
  ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  let time = 0;
  const summarize = vi.fn().mockImplementationOnce(async () => {
    if (reason === 'stage budget') time += SUMMARY_STAGE_BUDGET_MS;
    return { raw: 'invalid', invalidJson: true, costUsd: 0.001 };
  }).mockRejectedValueOnce(new ModelError('offline', { costUsd: 0 }));
  const fallback = vi.fn(async () => ({ raw }));
  const budget = reason === 'cap' ? { ...ctx.cfg.budget, haikuUsd: 0.0015 } : ctx.cfg.budget;
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, budget } },
    { haiku: { mode: 'haiku', summarize }, fallback: { mode: 'fallback', summarize: fallback }, clock: () => time });
  expect(summarize).toHaveBeenCalledTimes(reason === 'model error' ? 2 : 1);
  expect(fallback).not.toHaveBeenCalled();
  expect(ctx.stats.summaries).toMatchObject({ rejected: { haiku: 1 }, corrections: { asked: Number(reason === 'model error'), succeeded: 0 },
    unusable: { invalid_json: 1 } });
  expect(await env.DB.prepare('SELECT summary_failures, summary_fallback_failures, summary_failure_sources FROM stories').first())
    .toEqual({ summary_failures: 1, summary_fallback_failures: 0, summary_failure_sources: '["Lab"]' });
});

it('does not spend the Story limit on a stopped Story and still gives it a links-only Headline', async () => {
  await story('stopped'); await story('waiting');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare(`UPDATE stories SET hot_score = 100, summary_failures = 2, summary_fallback_failures = 2,
    summary_failure_sources = '["Lab"]', summary_failure_version = ? WHERE id = 'stopped'`).bind(SUMMARY_REQUEST_VERSION).run();
  const ctx = context();
  ctx.stats.summaryNeeds = ['stopped', 'waiting'].map(storyId => ({ storyId, need: 'first' }));
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, summary: { maxPerRun: 1 } } }, { haiku });
  expect(ctx.stats.summaries).toMatchObject({ stopped: 1, written: { haiku: 1, links_only: 1 } });
  expect((await env.DB.prepare('SELECT id, summary_mode FROM stories ORDER BY id').all()).results)
    .toEqual([{ id: 'stopped', summary_mode: 'links_only' }, { id: 'waiting', summary_mode: 'haiku' }]);
});

it.each(['stop', 'limit', 'unusable'] as const)('gives a Published Story that already has a Headline links-only mode and a Topic (%s)', async reason => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare(`UPDATE stories SET headline = 'Headline from Publishing', summary_failures = ?, summary_fallback_failures = ?,
    summary_failure_sources = '["Lab"]', summary_failure_version = ?`).bind(...(reason === 'stop' ? [2, 2] : [0, 0]), SUMMARY_REQUEST_VERSION).run();
  const ctx = context();
  ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage({ ...ctx, cfg: { ...ctx.cfg, summary: { maxPerRun: reason === 'limit' ? 0 : 40 } } },
    { haiku: { mode: 'haiku', async summarize() { return { raw: undefined, unusable: 'refusal', costUsd: 0 }; } } });
  expect(await env.DB.prepare('SELECT headline, summary_mode, topic FROM stories').first())
    .toEqual({ headline: 'Headline from Publishing', summary_mode: 'links_only', topic: 'Tools' });
  expect(ctx.stats.summaries).toMatchObject({ written: { links_only: 1 } });
});

it('asks no model about a Story whose Items were all removed', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab', removed_at = ?").bind(now).run();
  await env.DB.prepare("UPDATE stories SET selected_at = ?, selected_as = 'find'").bind(now - 1).run();
  const summarize = vi.fn(async () => ({ raw, costUsd: 0 }));
  const ctx = context();
  await summarizeStage(ctx, { haiku: { mode: 'haiku', summarize }, fallback: { mode: 'fallback', summarize } });
  expect(summarize).not.toHaveBeenCalled();
  expect(ctx.stats.summaries).toMatchObject({ private: { deferred: 1 } });
});

it('charges fallback Neurons for unusable answers and stops retrying after two', async () => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const fallback = vi.fn(async () => ({ raw: undefined, unusable: 'length', neurons: 13 }));
  for (let offset = 0; offset < 3; offset++) {
    const ctx = context(now + offset, `fallback-${offset}`);
    ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
    await summarizeStage(ctx, { fallback: { mode: 'fallback', summarize: fallback } });
  }
  expect(fallback).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'workers_ai'").first('spent')).toBe(26);
  expect(await env.DB.prepare('SELECT summary_failures, summary_fallback_failures FROM stories').first())
    .toEqual({ summary_failures: 0, summary_fallback_failures: 2 });
});

it.each(['hidden', 'closed', 'merged'] as const)('guards a late summary save when the Story is %s', async change => {
  await story('a');
  await story('other');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context(); ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() {
    const changes = { hidden: 'hidden = 1', closed: "state = 'closed'", merged: "merged_into = 'other'" };
    await env.DB.prepare(`UPDATE stories SET ${changes[change]} WHERE id = 'a'`).run();
    return { raw, costUsd: 0 };
  } } });
  expect(await env.DB.prepare("SELECT headline, summary, summarized_at FROM stories WHERE id = 'a'").first())
    .toEqual({ headline: null, summary: null, summarized_at: null });
  expect(ctx.stats.summaries).toMatchObject({ written: { haiku: 0 } });
});

it('an unusable answer resets the Haiku outage count without triggering a correction', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  for (const id of ids) await story(id);
  await env.DB.prepare("UPDATE items SET title = id, source_id = 'rss:lab'").run();
  const ctx = context();
  ctx.stats.summaryNeeds = ids.map(storyId => ({ storyId, need: 'first' }));
  const asked: string[] = [];
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize(input) {
    const id = input.items[0]!.title;
    asked.push(id);
    if (id === 'c') return { raw: undefined, unusable: 'refusal', costUsd: 0 };
    throw new ModelError('offline', { costUsd: 0 });
  } }, fallback: { mode: 'fallback', async summarize() { return { raw, neurons: 1 }; } } });
  expect(asked).toEqual(ids.slice(0, 6));
  expect(ctx.stats.summaries).toMatchObject({ written: { fallback: 6 }, corrections: { asked: 0 }, unusable: { refusal: 1 } });
});

it('keeps a held summary unpublished after three changes to the daily selections', async () => {
  await story('held'); await story('selected');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('publish.live', '1', ?)").bind(now).run();
  await env.DB.prepare("UPDATE stories SET selected_at = ?, selected_as = 'find' WHERE id = 'selected'").bind(now).run();
  let attempts = 0;
  let heldWrite = false;
  const db = new Proxy(env.DB, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      if (sql.includes('WITH choice AS MATERIALIZED')) heldWrite = true;
      return target.prepare(sql);
    };
    if (key === 'batch') return async (statements: D1PreparedStatement[]) => {
      if (heldWrite) {
        heldWrite = false;
        if (++attempts > 3) throw new Error('Too many held Publishing attempts');
        await target.prepare("UPDATE stories SET selected_as = ? WHERE id = 'selected'")
          .bind(attempts % 2 ? 'news' : 'find').run();
      }
      return target.batch(statements);
    };
    const member: unknown = Reflect.get(target, key);
    return typeof member === 'function' ? member.bind(target) : member;
  } });
  const ctx = { ...context(), db };
  ctx.stats.summaryNeeds = [{ storyId: 'held', need: 'held', reason: 'find' }];
  await summarizeStage(ctx, { haiku });
  expect(attempts).toBe(3);
  expect(await env.DB.prepare("SELECT headline, summary, published_at, selected_at, selected_as FROM stories WHERE id = 'held'").first())
    .toEqual({ headline: raw.headline, summary: raw.summary, published_at: null, selected_at: null, selected_as: null });
  expect(ctx.stats.summaries).toMatchObject({ written: { haiku: 1 } });
});

it.each([
  { status: 503, body: 'private response detail', reason: 'Haiku returned HTTP 503' },
  { status: 200, body: 'private response detail', reason: 'Haiku response was invalid JSON' },
])('logs a safe reason for a gateway failure (HTTP $status)', async ({ status, body, reason }) => {
  await story('a');
  await env.DB.prepare("UPDATE items SET source_id = 'rss:lab'").run();
  const ctx = context();
  ctx.stats.summaryNeeds = [{ storyId: 'a', need: 'first' }];
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const adapter = new HaikuSummarizer({ account: 'a', gatewayId: 'g', apiKey: 'invented-key',
      fetch: async (url, init) => {
        const request = new Request(url, init);
        expect(request.method).toBe('POST');
        return new Response(body, { status });
      } });
    await summarizeStage(ctx, { haiku: adapter, fallback: { mode: 'fallback', async summarize() { return { raw, neurons: 1 }; } } });
    expect(logged).toHaveBeenCalledWith('Summarizer unavailable', { runId: ctx.runId, mode: 'haiku', reason });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(body);
    expect(ctx.stats.summaries).toMatchObject({ written: { fallback: 1 }, rejected: { haiku: 0 } });
  } finally {
    logged.mockRestore();
  }
});
