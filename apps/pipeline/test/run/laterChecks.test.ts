import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, vi } from 'vitest';
import type { readRepoFacts } from '../../src/ports/repoFacts.js';
import { maintainStage } from '../../src/run/stages/maintain.js';
import { context, day, now, reset, story } from '../fixtures/vectors/setup.js';

beforeEach(async () => {
  await reset();
  await env.DB.prepare('DELETE FROM alerts').run();
});

async function publishedRepo(id: string) {
  await story(id);
  await env.DB.batch([
    env.DB.prepare('UPDATE stories SET published_at = ?, headline = ?, safety_at = ?, safety_signs = 0 WHERE id = ?')
      .bind(now, 'A useful tool', now, id),
    env.DB.prepare('UPDATE items SET repo = ? WHERE id = ?').bind('owner/' + id, id),
  ]);
}

const safe = { kind: 'facts', stars: 660, forks: 70, ownerCreatedAt: now - 200 * day, ownerFollowers: 40, readme: undefined } as const;
const unsafe = { ...safe, forks: 0, ownerCreatedAt: now - day, ownerFollowers: 3 };

async function checkAt(at: number, reader: typeof readRepoFacts) {
  const id = String(at);
  await env.DB.prepare(`INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, stage, config_version)
    VALUES (?, ?, ?, 'running', 0, 'scored', 'test') ON CONFLICT DO NOTHING`).bind(id, at, at).run();
  await maintainStage(context(at, id), { readRepoFacts: reader });
}

it('checks at days 3 and 7, hides on failure, and honors Admin restoration after a resume', async () => {
  await publishedRepo('repo');
  const reader = vi.fn<typeof readRepoFacts>().mockResolvedValueOnce(safe).mockResolvedValue(unsafe);
  await checkAt(now + 3 * day - 1, reader);
  expect(reader).not.toHaveBeenCalled();
  await checkAt(now + 3 * day, reader);
  await checkAt(now + 7 * day - 1, reader);
  expect(reader).toHaveBeenCalledTimes(1);
  const seventhDay = now + 7 * day;
  await checkAt(seventhDay, reader);
  await checkAt(seventhDay, reader);
  expect(reader).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT hidden, safety_signs, safety_at FROM stories WHERE id = 'repo'").first())
    .toEqual({ hidden: 1, safety_signs: 3, safety_at: seventhDay });
  const alerts = await env.DB.prepare("SELECT subject, resolved_at, payload FROM alerts WHERE kind = 'repo_unsafe'").all();
  expect(alerts.results).toEqual([{ subject: 'repo', resolved_at: seventhDay, payload: expect.any(String) }]);
  expect(JSON.parse(String(alerts.results[0]!.payload))).toEqual({ kind: 'repo_unsafe', subject: 'repo', headline: 'A useful tool', openedAt: seventhDay });
  await env.DB.prepare("UPDATE stories SET hidden = 0, safety_at = ? WHERE id = 'repo'").bind(now + 3 * day).run();
  await checkAt(seventhDay + day, reader);
  expect(reader).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT hidden FROM stories WHERE id = 'repo'").first('hidden')).toBe(0);
});

it.each(['gone', 'no_answer'] as const)('leaves a Published Story unchanged for %s and retries next run', async kind => {
  await publishedRepo('repo');
  const reader = vi.fn<typeof readRepoFacts>().mockResolvedValueOnce({ kind }).mockResolvedValue(safe);
  await checkAt(now + 3 * day, reader);
  expect(await env.DB.prepare("SELECT hidden, safety_at, safety_signs FROM stories WHERE id = 'repo'").first())
    .toEqual({ hidden: 0, safety_at: now, safety_signs: 0 });
  await checkAt(now + 3 * day + 1, reader);
  expect(reader).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT safety_at FROM stories WHERE id = 'repo'").first('safety_at')).toBe(now + 3 * day + 1);
  expect((await env.DB.prepare('SELECT id FROM alerts').all()).results).toEqual([]);
});

it('rolls the alert back if hiding fails, then hides and alerts once on retry', async () => {
  await publishedRepo('repo');
  const reader = vi.fn<typeof readRepoFacts>().mockResolvedValue(unsafe);
  const checkTime = now + 3 * day;
  await env.DB.prepare(`CREATE TRIGGER fail_hide BEFORE UPDATE OF hidden ON stories WHEN NEW.hidden = 1
    BEGIN SELECT RAISE(ABORT, 'Could not hide'); END`).run();
  await expect(checkAt(checkTime, reader)).rejects.toThrow('Could not hide');
  expect((await env.DB.prepare('SELECT id FROM alerts').all()).results).toEqual([]);
  expect(await env.DB.prepare("SELECT hidden, safety_at FROM stories WHERE id = 'repo'").first())
    .toEqual({ hidden: 0, safety_at: now });
  await env.DB.prepare('DROP TRIGGER fail_hide').run();
  await checkAt(checkTime, reader);
  await checkAt(checkTime, reader);
  expect(reader).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare('SELECT count(*) AS total FROM alerts').first('total')).toBe(1);
});

it('checks at most 20 Stories per run, four at once, including on resume', async () => {
  for (let index = 0; index < 21; index++) await publishedRepo('repo-' + index);
  let active = 0;
  let peak = 0;
  const reader = vi.fn<typeof readRepoFacts>(async () => {
    peak = Math.max(peak, ++active);
    await scheduler.wait(1);
    active--;
    return { kind: 'no_answer' };
  });
  await checkAt(now + 3 * day, reader);
  await checkAt(now + 3 * day, reader);
  expect(peak).toBe(4);
  expect(reader).toHaveBeenCalledTimes(20);
});

it('leaves the next wave for another run when the 60-second budget expires', async () => {
  for (let index = 0; index < 5; index++) await publishedRepo('repo-' + index);
  let elapsed = 0;
  let started = 0;
  const reader = vi.fn<typeof readRepoFacts>(async () => {
    if (++started === 4) elapsed = 60_000;
    return safe;
  });
  await maintainStage(context(now + 3 * day), { readRepoFacts: reader, clock: () => elapsed });
  expect(reader).toHaveBeenCalledTimes(4);
});

it('gives up on a repo that has not answered 14 days after Publishing', async () => {
  await publishedRepo('repo');
  const reader = vi.fn<typeof readRepoFacts>().mockResolvedValue({ kind: 'gone' });
  await checkAt(now + 14 * day - 1, reader);
  expect(reader).toHaveBeenCalledTimes(1);
  await checkAt(now + 14 * day, reader);
  expect(reader).toHaveBeenCalledTimes(1);
});

it('checks a fourth repo from Items and ignores removed Items and duplicate casing', async () => {
  await publishedRepo('repo');
  await env.DB.prepare(`INSERT INTO items (id, source_id, source_key, title, first_seen_at, story_id, repo, removed_at)
    SELECT value, 'hn', value, 'Item', ?, 'repo', 'owner/' || value, CASE WHEN value = 'removed' THEN ? END
    FROM json_each('["A","a","b","z","removed"]')`).bind(now, now).run();
  const reader = vi.fn<typeof readRepoFacts>(async repo => repo === 'owner/z' ? unsafe : safe);
  await checkAt(now + 3 * day, reader);
  expect(reader.mock.calls.map(([repo]) => repo)).toEqual(['owner/a', 'owner/b', 'owner/repo', 'owner/z']);
  expect(await env.DB.prepare("SELECT hidden FROM stories WHERE id = 'repo'").first('hidden')).toBe(1);
});
