import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { SummaryDeadlineError } from '../../src/run/errors.js';
import { withHaikuBudget } from '../../src/run/haikuBudget.js';
import { context } from '../fixtures/vectors/setup.js';

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare('DELETE FROM spend'), env.DB.prepare('DELETE FROM alerts')]);
});

function deferred<T>() {
  let resolve!: (reply: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

it('reserves atomically for overlapping calls and queues one monthly cap alert', async () => {
  const ctx = context();
  const started = deferred<void>();
  const reply = deferred<{ costUsd: number }>();
  const first = withHaikuBudget(ctx, 2, () => {
    started.resolve();
    return reply.promise;
  });
  await started.promise;

  try {
    const blocked = () => withHaikuBudget(ctx, 2, async () => {
      throw new Error('A capped Haiku call was sent');
    });
    expect(await Promise.all([blocked(), blocked()])).toEqual([{ status: 'capped' }, { status: 'capped' }]);
    expect(await ctx.db.prepare("SELECT COUNT(*) AS count FROM alerts WHERE kind = 'cap_reached' AND resolved_at IS NULL")
      .first('count')).toBe(1);
  } finally {
    reply.resolve({ costUsd: 1 });
    await first;
  }
  expect(await ctx.db.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first('spent')).toBe(1);
});

it('keeps the reservation after the deadline even if a reply later supplies a cost', async () => {
  const ctx = context();
  const started = deferred<void>();
  const deadline = deferred<never>();
  const reply = deferred<{ costUsd: number }>();
  const attempt = withHaikuBudget(ctx, 1, () => {
    started.resolve();
    return Promise.race([reply.promise, deadline.promise]);
  });
  await started.promise;
  deadline.reject(new SummaryDeadlineError('Summary deadline exceeded'));
  await expect(attempt).rejects.toBeInstanceOf(SummaryDeadlineError);
  reply.resolve({ costUsd: 0 });
  await reply.promise;
  expect(await ctx.db.prepare("SELECT spent FROM spend WHERE service = 'haiku'").first('spent')).toBe(1);
});
