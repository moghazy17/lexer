import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi, afterEach } from 'vitest';
import { isSummarizerUnavailable, summarizeStage } from '../../src/run/stages/summarize.js';
import { FALLBACK_SUMMARY_TIMEOUT_MS, SUMMARY_STAGE_BUDGET_MS, SUMMARY_TIMEOUT_MS } from '../../src/run/stages/summarize.js';
import { matchStage } from '../../src/run/stages/match.js';
import { Http } from '../../src/sources/http.js';
import { ModelError } from '../../src/ports/summarizer.js';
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
  expect(isSummarizerUnavailable(new Error('Summary deadline exceeded'))).toBe(true);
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
  await summarizeStage(ctx, { haiku: { mode: 'haiku', async summarize() { throw new SyntaxError('Invalid model JSON'); } },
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
    .toEqual([{ id: 'a', summary_mode: 'none' }, { id: 'b', summary_mode: 'haiku' }, { id: 'hidden', summary_mode: 'none' }]);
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
      return Response.json({ content: [{ type: 'text', text: JSON.stringify(raw) }], usage: { input_tokens: 1000, output_tokens: 200 } });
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
  expect(await env.DB.prepare('SELECT summary_mode, summary_failures FROM stories').first()).toEqual({ summary_mode: 'fallback', summary_failures: 0 });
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
  expect(calls).toHaveLength(3);

  const limited = { ...seededConfig, summary: { maxPerRun: 2 } };
  const resumed = { ...context(now + 60_000), cfg: limited }; resumed.stats.summaryNeeds = [...needs];
  await summarizeStage(resumed, { haiku: rejecting });
  expect(calls).toHaveLength(3);
  expect(await env.DB.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first()).toEqual({ spent: 0.003 });
});
