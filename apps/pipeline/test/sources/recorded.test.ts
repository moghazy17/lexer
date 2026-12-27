import { describe, expect, it } from 'vitest';
import githubSearch from '../fixtures/github/recorded.json';
import hfModels from '../fixtures/hf-models/recorded.json';
import hfPapers from '../fixtures/hf-papers/recorded.json';
import hn from '../fixtures/hn/recorded.json';
import cloudflare from '../fixtures/rss-cloudflare/recorded.json';
import deepmind from '../fixtures/rss-deepmind/recorded.json';
import githubBlog from '../fixtures/rss-github/recorded.json';
import huggingface from '../fixtures/rss-huggingface/recorded.json';
import openai from '../fixtures/rss-openai/recorded.json';
import type { RecordedFixture } from '../../scripts/sanitizeFixture.js';
import { GithubSource } from '../../src/sources/github.js';
import { HfModelsSource } from '../../src/sources/hfModels.js';
import { HfPapersSource } from '../../src/sources/hfPapers.js';
import { HnSource } from '../../src/sources/hn.js';
import { RssSource } from '../../src/sources/rss.js';
import type { Source } from '../../src/sources/source.js';
import { context, fakeHttp } from './helpers.js';

interface Recorded {
  readonly folder: string;
  readonly fixture: RecordedFixture;
  readonly source: Source;
  /** The records the fixture holds. The responses are real, so the adapter must turn every one into an Item. */
  readonly items: number;
  /** Whether the Source always gives an Item a link; Hacker News Items without one are text posts. */
  readonly link: 'always' | 'optional';
}

/** A feed's adapter, reading the feed's own URL from its fixture. */
function feed(name: string, fixture: RecordedFixture): RssSource {
  return new RssSource({ id: `rss:${name}`, url: Object.keys(fixture.responses)[0]! });
}

const recorded: readonly Recorded[] = [
  { folder: 'hn', fixture: hn, source: new HnSource(0), items: 5, link: 'optional' },
  { folder: 'hf-models', fixture: hfModels, source: new HfModelsSource('token'), items: 3, link: 'always' },
  { folder: 'hf-papers', fixture: hfPapers, source: new HfPapersSource('token'), items: 3, link: 'always' },
  { folder: 'github', fixture: githubSearch, source: new GithubSource('token'), items: 3, link: 'always' },
  { folder: 'rss-openai', fixture: openai, source: feed('openai', openai), items: 3, link: 'always' },
  { folder: 'rss-deepmind', fixture: deepmind, source: feed('deepmind', deepmind), items: 3, link: 'always' },
  { folder: 'rss-huggingface', fixture: huggingface, source: feed('huggingface', huggingface), items: 3, link: 'always' },
  { folder: 'rss-github', fixture: githubBlog, source: feed('github', githubBlog), items: 3, link: 'always' },
  { folder: 'rss-cloudflare', fixture: cloudflare, source: feed('cloudflare', cloudflare), items: 3, link: 'always' },
];

/** Serves every response of a fixture under its URL, and nothing else: a URL the adapter asks for that is missing fails. */
function routes(fixture: RecordedFixture): Record<string, string> {
  return Object.fromEntries(Object.entries(fixture.responses).map(([url, body]) => [url, typeof body === 'string' ? body : JSON.stringify(body)]));
}

// Real, sanitized responses recorded from each free Source (npm run record), replayed at the moment they were
// recorded. A handwritten fixture covers what the adapter must reject; this shows it accepts what is really sent.
describe.each(recorded)('$folder', ({ fixture, source, items, link }) => {
  it(`turns its ${items} records into well-formed Items`, async () => {
    const result = await source.fetch(context(fakeHttp(routes(fixture)), { now: Date.parse(fixture.recordedAt) }));
    expect(result.malformed).toBe(0);
    expect(result.items).toHaveLength(items);
    for (const item of result.items) {
      expect(item.title, item.sourceKey).toBeTruthy();
      if (item.url !== undefined) expect(item.url, item.sourceKey).toMatch(/^https?:\/\//);
      else expect(link, `${item.sourceKey} has no link`).toBe('optional');
      expect(item.publishedAt, item.sourceKey).toBeTypeOf('number');
      expect(Number.isFinite(item.publishedAt), `${item.sourceKey} publishedAt`).toBe(true);
    }
  });
});
