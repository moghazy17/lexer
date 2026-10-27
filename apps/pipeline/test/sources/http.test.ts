import { describe, expect, it, vi } from 'vitest';
import { Http, HttpError } from '../../src/sources/http.js';

describe('Http', () => {
  it('adds Lexer identity and retries one eligible response without waiting in tests', async () => {
    let calls = 0;
    const http = new Http(async (_input, init) => {
      calls += 1;
      expect(new Headers(init?.headers).get('user-agent')).toBe('LexerBot/1.0 (+https://lexer.news/about)');
      return new Response('', { status: calls === 1 ? 503 : 200 });
    }, { sleep: async () => undefined });

    await expect(http.fetch('https://example.com/items')).resolves.toMatchObject({ status: 200 });
    expect(calls).toBe(2);
  });

  it('does not retry a long retry-after response and redacts its URL in the error', async () => {
    let calls = 0;
    const http = new Http(async () => {
      calls += 1;
      return new Response('', { status: 429, headers: { 'Retry-After': '61' } });
    });

    await expect(http.fetch('https://example.com/items?token=secret')).rejects.toThrow('token=[redacted]');
    expect(calls).toBe(1);
  });

  it('limits requests to one active request per host when configured', async () => {
    let active = 0;
    let calls = 0;
    const releases: (() => void)[] = [];
    let secondStarted!: () => void;
    const secondStartedPromise = new Promise<void>((resolve) => { secondStarted = resolve; });
    const http = new Http(() => new Promise<Response>((resolve) => {
      active += 1;
      calls += 1;
      if (calls === 2) secondStarted!();
      releases.push(() => {
        active -= 1;
        resolve(new Response('', { status: 200 }));
      });
    }), { concurrency: 1 });

    const first = http.fetch('https://example.com/one');
    const second = http.fetch('https://example.com/two');
    await Promise.resolve();
    expect([calls, active]).toEqual([1, 1]);
    releases.shift()!();
    await secondStartedPromise;
    expect([calls, active]).toEqual([2, 1]);
    releases.shift()!();
    await Promise.all([first, second]);
  });

  it('fails requests that do not settle within twenty seconds', async () => {
    vi.useFakeTimers();
    const http = new Http((_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))), { sleep: async () => undefined });
    const request = http.fetch('https://example.com/slow');
    const rejected = expect(request).rejects.toThrow('request failed');

    await vi.advanceTimersByTimeAsync(40_000);
    await rejected;
    vi.useRealTimers();
  });
});

describe('Http responses that are not retried', () => {
  it('returns 304 so conditional requests can report nothing new', async () => {
    const http = new Http(async () => new Response(null, { status: 304 }));

    await expect(http.fetch('https://example.com/feed')).resolves.toMatchObject({ status: 304 });
  });

  it('throws an HttpError carrying the status for a 404, without retrying', async () => {
    let calls = 0;
    const http = new Http(async () => {
      calls += 1;
      return new Response('', { status: 404 });
    });

    const error = await http.fetch('https://example.com/gone').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(404);
    expect(calls).toBe(1);
  });
});

describe('Http fetch invocation', () => {
  it('calls the fetch implementation as a plain function, not as a method of Http', async () => {
    let calledWithoutReceiver = false;
    const http = new Http(function (this: unknown) {
      calledWithoutReceiver = this === undefined;
      return Promise.resolve(new Response('ok'));
    });

    await http.fetch('https://example.com/');

    expect(calledWithoutReceiver).toBe(true);
  });

  it('names the network failure in the error, with secrets redacted', async () => {
    const http = new Http(async () => { throw new TypeError('connection refused'); }, { sleep: async () => undefined });

    await expect(http.fetch('https://example.com/items?token=secret')).rejects.toThrow(/connection refused/);
    await expect(http.fetch('https://example.com/items?token=secret')).rejects.not.toThrow(/secret/);
  });
});
