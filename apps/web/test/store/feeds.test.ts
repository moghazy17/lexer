import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import {
  countSitemapFiles,
  listRecent,
  listSitemapStories,
  sitemapPageSize,
} from '../../src/store/readerStories.js';
import { putSource, putStory, resetReaderTables } from './storyRows.js';

beforeEach(async () => {
  await resetReaderTables(env.DB);
  await putSource(env.DB, { id: 'hn', kind: 'hn', name: 'Hacker News' });
});

function ids(stories: { id: string }[]): string[] {
  return stories.map(story => story.id);
}

it('returns empty results on an empty database', async () => {
  await expect(listRecent(env.DB, 50)).resolves.toEqual([]);
  await expect(countSitemapFiles(env.DB)).resolves.toBe(0);
  await expect(listSitemapStories(env.DB, 1)).resolves.toEqual([]);
});

it('lists recent visible Stories in Latest order up to the limit, without needing hot.badge', async () => {
  await env.DB.prepare("DELETE FROM settings WHERE key = 'hot.badge'").run();
  await putStory(env.DB, {
    id: 's_newest',
    headline: 'Newest',
    summary: 'Short summary',
    topic: 'Security',
    publishedAt: 3_000,
    hotScore: 1,
  });
  await putStory(env.DB, {
    id: 's_tie_b',
    headline: 'Tie B',
    summary: null,
    topic: 'Tools',
    publishedAt: 2_000,
    state: 'closed',
  });
  await putStory(env.DB, {
    id: 's_tie_a',
    headline: 'Tie A',
    summary: '',
    topic: 'Repos',
    publishedAt: 2_000,
  });
  await putStory(env.DB, {
    id: 's_oldest',
    headline: 'Oldest Pinned',
    topic: 'Models',
    publishedAt: 1_000,
    pinned: 1,
    hotScore: 99,
  });

  const recent = await listRecent(env.DB, 3);
  expect(recent).toEqual([
    {
      id: 's_newest',
      headline: 'Newest',
      summary: 'Short summary',
      topic: 'Security',
      publishedAt: 3_000,
    },
    {
      id: 's_tie_a',
      headline: 'Tie A',
      topic: 'Repos',
      publishedAt: 2_000,
    },
    {
      id: 's_tie_b',
      headline: 'Tie B',
      topic: 'Tools',
      publishedAt: 2_000,
    },
  ]);
});

it.each([
  ['unpublished', { id: 's_unpublished', publishedAt: null }],
  ['hidden', { id: 's_hidden', hidden: 1 as const, publishedAt: 2_000 }],
  ['without a Headline', { id: 's_no_headline', headline: null, publishedAt: 2_000 }],
] as const)('hides a %s Story from feeds and sitemaps', async (_kind, story) => {
  await putStory(env.DB, { id: 's_shown', publishedAt: 1_000 });
  await putStory(env.DB, story);

  expect(ids(await listRecent(env.DB, 50))).toEqual(['s_shown']);
  await expect(countSitemapFiles(env.DB)).resolves.toBe(1);
  expect(ids(await listSitemapStories(env.DB, 1))).toEqual(['s_shown']);
});

it('hides a Merged Story from feeds and sitemaps', async () => {
  await putStory(env.DB, { id: 's_survivor', publishedAt: 1_000 });
  await putStory(env.DB, {
    id: 's_merged',
    publishedAt: 2_000,
    mergedInto: 's_survivor',
    state: 'closed',
  });

  expect(ids(await listRecent(env.DB, 50))).toEqual(['s_survivor']);
  await expect(countSitemapFiles(env.DB)).resolves.toBe(1);
  expect(ids(await listSitemapStories(env.DB, 1))).toEqual(['s_survivor']);
});

it('counts sitemap files of 10,000 visible Stories and rounds up across file boundaries', async () => {
  expect(sitemapPageSize).toBe(10_000);
  await expect(countSitemapFiles(env.DB, 2)).resolves.toBe(0);

  await putStory(env.DB, { id: 's_1', publishedAt: 1_000 });
  await expect(countSitemapFiles(env.DB, 2)).resolves.toBe(1);

  await putStory(env.DB, { id: 's_2', publishedAt: 2_000, state: 'closed' });
  await expect(countSitemapFiles(env.DB, 2)).resolves.toBe(1);

  await putStory(env.DB, { id: 's_3', publishedAt: 3_000 });
  await expect(countSitemapFiles(env.DB, 2)).resolves.toBe(2);
});

it('keeps Stories in the same sitemap file when newer Stories are Published', async () => {
  await putStory(env.DB, { id: 's_1', publishedAt: 1_000, lastActivityAt: 1_500 });
  await putStory(env.DB, { id: 's_2', publishedAt: 2_000, lastActivityAt: 2_500, state: 'closed' });
  await putStory(env.DB, { id: 's_3', publishedAt: 3_000, lastActivityAt: 3_500 });

  const file1Before = await listSitemapStories(env.DB, 1, 2);
  expect(file1Before).toEqual([
    { id: 's_1', publishedAt: 1_000, lastActivityAt: 1_500 },
    { id: 's_2', publishedAt: 2_000, lastActivityAt: 2_500 },
  ]);
  expect(ids(await listSitemapStories(env.DB, 2, 2))).toEqual(['s_3']);
  expect(await listSitemapStories(env.DB, 3, 2)).toEqual([]);

  await putStory(env.DB, { id: 's_4', publishedAt: 4_000, lastActivityAt: 4_500 });

  expect(await listSitemapStories(env.DB, 1, 2)).toEqual(file1Before);
  expect(ids(await listSitemapStories(env.DB, 2, 2))).toEqual(['s_3', 's_4']);
});

it('returns an empty list for non-existent sitemap file numbers', async () => {
  await putStory(env.DB, { id: 's_1', publishedAt: 1_000 });

  await expect(listSitemapStories(env.DB, 0)).resolves.toEqual([]);
  await expect(listSitemapStories(env.DB, -1)).resolves.toEqual([]);
  await expect(listSitemapStories(env.DB, 1.5)).resolves.toEqual([]);
  await expect(listSitemapStories(env.DB, 2)).resolves.toEqual([]);
});

it('uses stories_latest_idx without temp B-trees for feed and sitemap queries', async () => {
  await putStory(env.DB, { id: 's_plan', publishedAt: 1_000 });

  const recent = captureStatements(env.DB);
  await listRecent(recent.db, 50);
  expect(recent.queries).toHaveLength(1);
  await expectIndex(recent.queries, 'stories_latest_idx');

  const count = captureStatements(env.DB);
  await countSitemapFiles(count.db);
  expect(count.queries).toHaveLength(1);
  await expectIndex(count.queries, 'stories_latest_idx');

  const sitemap = captureStatements(env.DB);
  await listSitemapStories(sitemap.db, 1);
  expect(sitemap.queries).toHaveLength(1);
  await expectIndex(sitemap.queries, 'stories_latest_idx');
});

async function expectIndex(
  queries: { sql: string; binds: unknown[] }[],
  index: string,
): Promise<void> {
  const storyQuery = queries.find(query => /\bFROM stories\b/i.test(query.sql));
  if (!storyQuery) throw new Error('query did not read stories');
  expect(storyQuery.sql).not.toMatch(/excerpt/i);
  expect(storyQuery.sql).not.toMatch(/\btitle\b/i);

  const explained = storyQuery.binds.length === 0
    ? env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`)
    : env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`).bind(...storyQuery.binds);
  const { results } = await explained.all<{ detail: string }>();
  const plan = results.map(({ detail }) => detail).join('\n');
  expect(plan).toMatch(new RegExp(`USING (?:COVERING )?INDEX ${index}`));
  expect(plan).not.toMatch(/SCAN (stories|items)(?! USING)/);
  expect(plan).not.toMatch(/TEMP B-TREE FOR (LAST TERM OF )?ORDER BY/);
}

function captureStatements(db: D1Database): {
  db: D1Database;
  queries: { sql: string; binds: unknown[] }[];
} {
  const queries: { sql: string; binds: unknown[] }[] = [];
  return {
    queries,
    db: new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql: string) => {
            const query = { sql, binds: [] as unknown[] };
            queries.push(query);
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(statementTarget, statementProperty, statementReceiver) {
                if (statementProperty === 'bind') {
                  return (...binds: unknown[]) => {
                    query.binds = binds;
                    return statementTarget.bind(...binds);
                  };
                }
                const captured = Reflect.get(statementTarget, statementProperty, statementReceiver);
                return typeof captured === 'function' ? captured.bind(statementTarget) : captured;
              },
            });
          };
        }
        const captured = Reflect.get(target, property, receiver);
        return typeof captured === 'function' ? captured.bind(target) : captured;
      },
    }),
  };
}
