import { expect, it, vi } from 'vitest';
import { DiscordAlerter, type AlertMessage } from '../../src/ports/alerter.js';

it('sends all alert kinds as plain content in the contract format', async () => {
  const bodies: unknown[] = [];
  const alerter = new DiscordAlerter('https://example.com/webhook', async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  await alerter.send([
    { kind: 'source_failing', subject: 'hn', openedAt: 0, sourceName: 'HN', failedRuns: 3, lastError: 'timeout', lastSuccessAt: undefined },
    { kind: 'source_recovered', subject: 'hn', openedAt: 0, sourceName: 'HN', failedRuns: 4 },
    { kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 0, stalledSince: 0, hours: 9 },
    { kind: 'pipeline_recovered', subject: 'pipeline', openedAt: 0, lastCompletedAt: 0, runId: 'run-1' },
    { kind: 'cap_reached', subject: 'x', openedAt: 0, service: 'x', cap: 5, period: '2026-10' },
    { kind: 'cap_reached', subject: 'haiku', openedAt: 0, service: 'haiku', cap: 3, period: '2026-10' },
    { kind: 'run_failed', subject: '2026-10-25T09', openedAt: 0, runId: '2026-10-25T09', stage: 'matched', error: 'matched: boom' },
    { kind: 'paid_source_empty', subject: 'x', openedAt: 0, sourceName: 'X', spentUsd: 0.015, runId: '2026-10-25T09' },
    { kind: 'relevance_unavailable', subject: 'haiku', openedAt: 0 },
    { kind: 'relevance_recovered', subject: 'haiku', openedAt: 0 },
    { kind: 'repo_unsafe', subject: 'story', openedAt: 0, headline: 'A developer tool' },
  ]);
  expect(bodies).toEqual([{ allowed_mentions: { parse: [] }, content: '⚠️ Source failing: HN has failed 3 runs in a row. Last error: timeout. Last success: never.\n✅ Source recovered: HN succeeded after 4 failed runs.\n⚠️ Pipeline stalled: no run has completed since 1970-01-01T00:00:00.000Z (9h).\n✅ Pipeline recovered: run run-1 completed.\n💸 Budget cap reached: X reads hit $5 for 2026-10. X skipped until next month.\n💸 Budget cap reached: Haiku hit $3 for 2026-10. Summaries use the fallback model. Until next month, only Pinned Stories can be Published.\n⚠️ Run failed: run 2026-10-25T09 failed at matched. Error: matched: boom.\n⚠️ Paid Source empty: X spent $0.015 in run 2026-10-25T09 and stored 0 new Items.\n⚠️ Relevance check down: Haiku gave no answer in 3 runs in a row. New Stories are held.\n✅ Relevance check recovered: Haiku is answering again.\n⚠️ Safety check failed: A developer tool was hidden. You can unhide it on the admin page.' }]);
});

it('packs lines into the fewest messages and splits an oversized line', async () => {
  const contents: string[] = [];
  const alerter = new DiscordAlerter('https://example.com', async (_url, init) => {
    contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
    return new Response(null, { status: 204 });
  });
  const alert: AlertMessage = { kind: 'source_recovered', subject: 'hn', openedAt: 0, sourceName: 'A'.repeat(1950), failedRuns: 3 };
  await alerter.send([alert, alert]);
  expect(contents).toHaveLength(3);
  expect(contents.every((content) => content.length <= 2000)).toBe(true);
});

it.each([304, 400, 500])('rejects Discord status %s', async (status) => {
  const alerter = new DiscordAlerter('https://example.com', async () => new Response(null, { status }));
  await expect(alerter.send([{ kind: 'source_recovered', subject: 'hn', sourceName: 'HN', failedRuns: 3, openedAt: 0 }])).rejects.toThrow(`HTTP ${status}`);
});

it.each([
  { stalledSince: 0, hours: 9.9, expected: '1970-01-01T00:00:00.000Z (9h)' },
  { stalledSince: undefined, hours: undefined, expected: 'never' },
])('formats stalled timing as $expected', async ({ stalledSince, hours, expected }) => {
  const contents: string[] = [];
  const alerter = new DiscordAlerter('https://example.com', async (_url, init) => {
    contents.push((JSON.parse(String(init?.body)) as { content: string }).content);
    return new Response(null, { status: 204 });
  });
  await alerter.send([{ kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 0, stalledSince, hours }]);
  expect(contents).toEqual([`⚠️ Pipeline stalled: no run has completed since ${expected}.`]);
});

it('calls the global fetch with a valid receiver when no fetch is injected', async () => {
  // workerd throws "Illegal invocation" when fetch is called as a method of another object.
  vi.stubGlobal('fetch', function (this: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  try {
    await new DiscordAlerter('https://example.com/webhook').send([
      { kind: 'pipeline_stalled', subject: 'pipeline', openedAt: 0, stalledSince: 0, hours: 9 },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
