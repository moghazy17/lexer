import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Http } from '../../../apps/pipeline/src/sources/http.js';
import { parseTrialFlags, readTrialStories, runSummaryTrial, workersAiRest } from '../src/summaryTrial.js';
import { DumpFixture, START } from './fixture.js';

const answer = {
  headline: 'Copper Fern indexes local projects',
  summary: 'Copper Fern is a command-line search tool. Developers can search local projects with it. Install it from the package registry.',
  topic: 'Tools',
  key_names: ['Copper Fern'],
};
const token = 'invented-token';
const response = (result: unknown) => Response.json({ success: true, result, errors: [] });
const noSourceFetch = new Http(() => Promise.reject(new TypeError('Unexpected Source request')));

let fixture: DumpFixture;
beforeEach(() => {
  fixture = new DumpFixture();
});
afterEach(() => fixture.db.close());

function story(id: string, at: number, mode = 'haiku', kind = 'find') {
  const anchor = `${id}-anchor`;
  fixture.story({ id, at, anchor });
  fixture.db.prepare('UPDATE stories SET summary_mode = ?, verdict_kind = ?, headline = ?, summary = ?, topic = ?, key_names = ? WHERE id = ?')
    .run(mode, kind, 'Stored Copper Fern Headline', 'Stored Copper Fern summary.', 'Tools', '["Copper Fern"]', id);
}

function trial(fetchImpl: typeof fetch, maxNeurons: number, stories: string[]) {
  return runSummaryTrial(readTrialStories(fixture.db, { stories }), {
    ai: workersAiRest({ account: 'invented-account', token, fetch: fetchImpl }),
    http: noSourceFetch, maxNeurons, clock: () => START,
  });
}

describe('Story selection', () => {
  it('takes the newest Stories with Haiku summaries, including Private summaries', () => {
    story('old', 1);
    story('private', 2);
    story('fallback', 3, 'fallback');
    story('published', 4);
    story('missing-text', 5);
    fixture.db.exec("UPDATE stories SET published_at = 5 WHERE id = 'published'; UPDATE stories SET summary = NULL WHERE id = 'missing-text'");

    const selected = readTrialStories(fixture.db, { latest: 2 });
    expect(selected.stories.map(({ id }) => id)).toEqual(['published', 'private']);
    expect(selected.skipped).toEqual([]);
  });

  it('preserves the requested order, skips unusable ids, and loads only retained Items', () => {
    story('copper', 1);
    story('fern', 2);
    story('no-haiku', 3, 'links_only');
    for (const [id, at] of [['late', 2], ['b', 1], ['a', 1], ['cleared', 0], ['removed', 0]] as const) {
      fixture.item({ id, at, source: 'rss:openai', storyId: 'fern' });
      fixture.db.prepare('UPDATE items SET title = ? WHERE id = ?').run(id, id);
    }
    fixture.db.exec("UPDATE items SET text_cleared_at = 3 WHERE id = 'cleared'; UPDATE items SET removed_at = 3 WHERE id = 'removed'");
    const selected = readTrialStories(fixture.db, { stories: ['fern', 'absent', 'no-haiku', 'copper', 'fern'] });
    expect(selected.stories.map(({ id }) => id)).toEqual(['fern', 'copper']);
    expect(selected.stories[0]?.items.map(({ title }) => title)).toEqual(['a', 'b', 'late']);
    expect(selected.skipped).toEqual([{ id: 'absent', reason: 'unknown_story' }, { id: 'no-haiku', reason: 'no_haiku_summary' }]);
  });
});

describe('summary trial', () => {
  it('compares all three versions, validates by Story kind and records confirmed usage', async () => {
    story('find', 1);
    story('news', 2, 'haiku', 'news');
    fixture.item({ id: 'release', at: 1, source: 'rss:openai', storyId: 'find' });
    fixture.db.exec("UPDATE items SET title = 'Copper Fern release notes', excerpt = 'An invented excerpt' WHERE id = 'release'");
    const prompts: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(request.url).toBe('https://api.cloudflare.com/client/v4/accounts/invented-account/ai/run/@cf/google/gemma-4-26b-a4b-it');
      expect(request.method).toBe('POST');
      expect(request.headers.get('Authorization')).toBe(`Bearer ${token}`);
      expect(request.headers.get('Content-Type')).toBe('application/json');
      expect(request.signal.aborted).toBe(false);
      const body = await request.json() as { response_format: { type: string }; messages: { content: string }[] };
      expect(body.response_format.type).toBe('json_schema');
      prompts.push(body.messages[1]!.content);
      return response({ response: answer, usage: { neurons: 17 } });
    });
    const report = await trial(fetchImpl, 500, ['find', 'news']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(prompts[0]).toContain('Copper Fern release notes');
    expect(prompts[0]).toContain('An invented excerpt');
    expect(report.stories[0]).toMatchObject({
      id: 'find', haiku: { headline: 'Stored Copper Fern Headline', summary: 'Stored Copper Fern summary.', topic: 'Tools', key_names: ['Copper Fern'] },
      fallback: { raw: answer, status: 'valid', neurons: 17 }, linksOnly: { headline: 'Copper Fern release notes' },
    });
    expect(report.stories[1]).toMatchObject({
      id: 'news', fallback: { raw: answer, status: 'sentence_count' }, linksOnly: { headline: null },
    });
    expect(report.counts).toMatchObject({ stories: 2, valid: 1, invalid: 1, linksOnly: 1, neurons: 34 });
    expect(report.spendSql).toHaveLength(1);
    const sql = report.spendSql[0]!;
    fixture.db.exec(sql);
    expect(fixture.db.prepare('SELECT * FROM spend').get()).toMatchObject({ period: '2026-12-12', service: 'workers_ai', spent: 34, cap: 10_000 });
    fixture.db.exec('UPDATE spend SET cap = 9000, cap_alerted = 1');
    fixture.db.exec(sql);
    expect(fixture.db.prepare('SELECT * FROM spend').get()).toMatchObject({ spent: 68, cap: 9000, cap_alerted: 1 });
  });

  it.each([
    ['an unsuccessful envelope', () => Response.json({ success: false, errors: [{ message: token }] })],
    ['an HTTP error', () => new Response(token, { status: 503 })],
    ['a transport error', () => { throw new Error(token); }],
  ])('charges the estimate for %s, without retrying or exposing the error', async (_case, reply) => {
    story('first', 1);
    story('next', 2);
    const fetchImpl = vi.fn(async () => reply());
    const report = await trial(fetchImpl, 150, ['first', 'next']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(report.stories.map(({ fallback }) => fallback.status)).toEqual(['call_failed', 'spend_stop']);
    expect(report.counts).toMatchObject({ failed: 1, stopped: 1, atEstimate: 1, neurons: 150 });
    expect(JSON.stringify(report)).not.toContain(token);
  });

  it('charges the pre-call estimate when usage is missing and emits no SQL for zero spend', async () => {
    story('fern', 1);
    const fetchImpl = vi.fn(async () => response({ response: 'invalid JSON' }));
    const stopped = await trial(fetchImpl, 149, ['fern']);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stopped.spendSql).toEqual([]);
    const report = await trial(fetchImpl, 150, ['fern']);
    expect(report.stories[0]?.fallback).toMatchObject({ raw: 'invalid JSON', status: 'invalid_json', neurons: 150 });
  });

  it('makes no call when nothing is eligible', async () => {
    const fetchImpl = vi.fn();
    await expect(trial(fetchImpl, 150, ['absent'])).rejects.toThrow('No Stories with a Haiku summary');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('flags', () => {
  it('requires exactly one selection and a positive whole Neuron limit', () => {
    expect(parseTrialFlags(['--latest', '2', '--max-neurons', '300'])).toMatchObject({ selection: { latest: 2 }, maxNeurons: 300 });
    expect(parseTrialFlags(['--stories', 'fern,copper', '--max-neurons', '300', '--db', 'export.sqlite', '--out', 'trial.json']))
      .toMatchObject({ selection: { stories: ['fern', 'copper'] }, db: 'export.sqlite', out: 'trial.json' });
    expect(() => parseTrialFlags(['--max-neurons', '300'])).toThrow('--stories or --latest');
    expect(() => parseTrialFlags(['--latest', '2', '--stories', 'fern', '--max-neurons', '300'])).toThrow('--stories or --latest');
    expect(() => parseTrialFlags(['--latest', '2'])).toThrow('--max-neurons');
    expect(() => parseTrialFlags(['--latest', '2', '--max-neurons', '0'])).toThrow('--max-neurons');
    expect(() => parseTrialFlags(['--latest', '2', '--max-neurons', '300', '--db', 'export.sqlite', '--dump', 'dump.sql'])).toThrow('--db or --dump');
  });
});
