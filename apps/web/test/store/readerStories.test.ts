import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import type { FeedView } from '../../src/domain/feedPath.js';
import { listFeed } from '../../src/store/readerStories.js';
import { putItem, putSource, putStory, resetReaderTables } from './storyRows.js';

const hotFeed: FeedView = { tab: 'hot', page: 1 };
const latest: FeedView = { tab: 'latest', page: 1 };

beforeEach(async () => {
  await resetReaderTables(env.DB);
  await putSource(env.DB, { id: 'hn', kind: 'hn', name: 'Hacker News' });
});

function ids(stories: { id: string }[]): string[] {
  return stories.map(story => story.id);
}

it('orders the Hot feed by Pin, then Hot score, then Published time, then id', async () => {
  await putStory(env.DB, { id: 's_pin_low', pinned: 1, hotScore: 0.1, publishedAt: 10 });
  await putStory(env.DB, { id: 's_hot', hotScore: 9, publishedAt: 20 });
  await putStory(env.DB, { id: 's_tie_new', hotScore: 5, publishedAt: 40 });
  await putStory(env.DB, { id: 's_tie_old_b', hotScore: 5, publishedAt: 30 });
  await putStory(env.DB, { id: 's_tie_old_a', hotScore: 5, publishedAt: 30 });
  await putStory(env.DB, { id: 's_pin_high', pinned: 1, hotScore: 3, publishedAt: 5 });

  const page = await listFeed(env.DB, hotFeed);
  expect(ids(page.stories)).toEqual([
    's_pin_high',
    's_pin_low',
    's_hot',
    's_tie_new',
    's_tie_old_a',
    's_tie_old_b',
  ]);
});

it('orders Latest by Published time then id, and Pin does not change that order', async () => {
  await putStory(env.DB, { id: 's_old', publishedAt: 10, hotScore: 9, pinned: 1 });
  await putStory(env.DB, { id: 's_new_b', publishedAt: 30, hotScore: 1 });
  await putStory(env.DB, { id: 's_new_a', publishedAt: 30, hotScore: 8 });
  await putStory(env.DB, { id: 's_mid', publishedAt: 20, hotScore: 4 });

  const page = await listFeed(env.DB, latest);
  expect(ids(page.stories)).toEqual(['s_new_a', 's_new_b', 's_mid', 's_old']);
});

it.each([
  ['unpublished', { id: 's_unpublished', publishedAt: null, hotScore: 9 }],
  ['hidden', { id: 's_hidden', hidden: 1 as const, publishedAt: 30, hotScore: 9 }],
  ['hidden and Pinned', { id: 's_hidden_pin', hidden: 1 as const, pinned: 1 as const, publishedAt: 30, hotScore: 9 }],
  ['without a Headline', { id: 's_no_headline', headline: null, publishedAt: 30, hotScore: 9 }],
] as const)('hides a %s Story from the Hot feed and Latest', async (_kind, story) => {
  await putStory(env.DB, { id: 's_shown', publishedAt: 20, hotScore: 3 });
  await putStory(env.DB, story);

  expect(ids((await listFeed(env.DB, hotFeed)).stories)).toEqual(['s_shown']);
  expect(ids((await listFeed(env.DB, latest)).stories)).toEqual(['s_shown']);
});

it('hides a Merged Story from the Hot feed and Latest', async () => {
  await putStory(env.DB, { id: 's_survivor', publishedAt: 20, hotScore: 3 });
  await putStory(env.DB, { id: 's_merged', publishedAt: 30, hotScore: 9, mergedInto: 's_survivor' });

  expect(ids((await listFeed(env.DB, hotFeed)).stories)).toEqual(['s_survivor']);
  expect(ids((await listFeed(env.DB, latest)).stories)).toEqual(['s_survivor']);
});

it('lists a closed Story on Latest, and on the Hot feed only when it is Pinned', async () => {
  await putStory(env.DB, { id: 's_active', publishedAt: 10, hotScore: 2 });
  await putStory(env.DB, { id: 's_closed', state: 'closed', publishedAt: 30, hotScore: 9 });
  await putStory(env.DB, { id: 's_closed_pin', state: 'closed', pinned: 1, publishedAt: 20, hotScore: 1 });

  expect(ids((await listFeed(env.DB, hotFeed)).stories)).toEqual(['s_closed_pin', 's_active']);
  expect(ids((await listFeed(env.DB, latest)).stories)).toEqual(['s_closed', 's_closed_pin', 's_active']);
});

it('marks a Story Hot only when it is active and its Hot score reaches the Hot level', async () => {
  await env.DB.prepare("UPDATE settings SET value = '2' WHERE key = 'hot.badge'").run();
  await putStory(env.DB, { id: 's_at_level', hotScore: 2, publishedAt: 40 });
  await putStory(env.DB, { id: 's_below', hotScore: 1.999, publishedAt: 30 });
  await putStory(env.DB, { id: 's_above', hotScore: 2.001, publishedAt: 20 });
  await putStory(env.DB, { id: 's_closed_hot', state: 'closed', pinned: 1, hotScore: 9, publishedAt: 10 });

  const hot = Object.fromEntries((await listFeed(env.DB, hotFeed)).stories.map(story => [story.id, story.isHot]));
  expect(hot).toEqual({
    s_closed_hot: false,
    s_at_level: true,
    s_below: false,
    s_above: true,
  });
});

it.each([
  ['missing', async () => { await env.DB.prepare("DELETE FROM settings WHERE key = 'hot.badge'").run(); }],
  ['a JSON string', async () => { await env.DB.prepare("UPDATE settings SET value = '\"2\"' WHERE key = 'hot.badge'").run(); }],
  ['not JSON', async () => { await env.DB.prepare("UPDATE settings SET value = 'hot' WHERE key = 'hot.badge'").run(); }],
] as const)('throws when hot.badge is %s', async (_kind, breakSetting) => {
  await putStory(env.DB, { id: 's_shown' });
  await breakSetting();
  await expect(listFeed(env.DB, hotFeed)).rejects.toThrow(/hot\.badge/);
});

it.each(['hot', 'latest'] as const)('keeps only the chosen Topic on the %s tab', async tab => {
  await putStory(env.DB, { id: 's_security', topic: 'Security', publishedAt: 20, hotScore: 3 });
  await putStory(env.DB, { id: 's_models', topic: 'Models', publishedAt: 30, hotScore: 9 });

  const page = await listFeed(env.DB, { tab, topic: 'Security', page: 1 });
  expect(ids(page.stories)).toEqual(['s_security']);
});

it('returns 30 Stories on page 1 and the rest on page 2', async () => {
  for (let index = 1; index <= 31; index += 1) {
    const id = `s_${String(index).padStart(2, '0')}`;
    await putStory(env.DB, { id, publishedAt: index, hotScore: index });
  }

  const first = await listFeed(env.DB, hotFeed);
  expect(first.stories).toHaveLength(30);
  expect(first.hasNext).toBe(true);
  expect(first.stories[0]?.id).toBe('s_31');
  expect(first.stories[29]?.id).toBe('s_02');

  const second = await listFeed(env.DB, { tab: 'hot', page: 2 });
  expect(ids(second.stories)).toEqual(['s_01']);
  expect(second.hasNext).toBe(false);
});

it.each([30, 31] as const)('sets hasNext from whether a 31st Story exists when %i Stories match', async count => {
  for (let index = 1; index <= count; index += 1) {
    await putStory(env.DB, { id: `s_${String(index).padStart(2, '0')}`, publishedAt: index });
  }

  const page = await listFeed(env.DB, latest);
  expect(page.stories).toHaveLength(30);
  expect(page.hasNext).toBe(count === 31);
});

it('maps a listed Story and treats a null or empty summary as absent', async () => {
  await putStory(env.DB, {
    id: 's_full',
    headline: 'A Headline',
    summary: 'Two sentences.',
    topic: 'Tools',
    hotScore: 4,
    pinned: 1,
    publishedAt: 50,
    lastActivityAt: 80,
  });
  await putStory(env.DB, { id: 's_null_summary', summary: null, publishedAt: 40 });
  await putStory(env.DB, { id: 's_empty_summary', summary: '', publishedAt: 30 });

  const page = await listFeed(env.DB, latest);
  expect(page.stories[0]).toEqual({
    id: 's_full',
    headline: 'A Headline',
    summary: 'Two sentences.',
    topic: 'Tools',
    isHot: true,
    isPinned: true,
    sourceCount: 1,
    publishedAt: 50,
    lastActivityAt: 80,
  });
  expect(page.stories[1]?.summary).toBeUndefined();
  expect(page.stories[2]?.summary).toBeUndefined();
});

it('counts distinct publishers, skipping removed and tracking-only Items', async () => {
  await putSource(env.DB, { id: 'rss:verge', publisher: 'Verge' });
  await putSource(env.DB, { id: 'rss:vergecast', publisher: 'Verge' });
  await putSource(env.DB, { id: 'rss:ars', publisher: null });
  await putSource(env.DB, { id: 'github', kind: 'github', name: 'GitHub' });
  await putStory(env.DB, { id: 's_sources', publishedAt: 10 });
  await putItem(env.DB, { id: 'i_verge', storyId: 's_sources', sourceId: 'rss:verge' });
  await putItem(env.DB, { id: 'i_vergecast', storyId: 's_sources', sourceId: 'rss:vergecast' });
  await putItem(env.DB, { id: 'i_ars', storyId: 's_sources', sourceId: 'rss:ars' });
  await putItem(env.DB, { id: 'i_hn', storyId: 's_sources', sourceId: 'hn' });
  await putItem(env.DB, { id: 'i_removed', storyId: 's_sources', sourceId: 'rss:ars', removedAt: 9 });
  await putItem(env.DB, { id: 'i_tracked', storyId: 's_sources', sourceId: 'github', trackedOnly: 1 });

  const page = await listFeed(env.DB, latest);
  expect(page.stories[0]?.sourceCount).toBe(3);
});

it('uses the Hot feed and Latest indexes and does not scan or sort every Story', async () => {
  await putStory(env.DB, { id: 's_plan', topic: 'Security' });
  const views: FeedView[] = [
    { tab: 'hot', page: 1 },
    { tab: 'hot', topic: 'Security', page: 1 },
    { tab: 'latest', page: 2 },
    { tab: 'latest', topic: 'Security', page: 1 },
  ];

  for (const view of views) {
    const captured = captureStatements(env.DB);
    await listFeed(captured.db, view);
    const storyQuery = captured.queries.find(query => /\bFROM stories\b/i.test(query.sql));
    if (!storyQuery) throw new Error('listFeed did not query stories');
    expect(storyQuery.sql).not.toMatch(/excerpt/i);
    expect(storyQuery.sql).not.toMatch(/\btitle\b/i);

    const explained = storyQuery.binds.length === 0
      ? env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`)
      : env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`).bind(...storyQuery.binds);
    const { results } = await explained.all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail).join('\n');
    const index = view.tab === 'hot' ? 'stories_hot_feed_idx' : 'stories_latest_idx';
    expect(plan).toContain(`USING INDEX ${index}`);
    expect(plan).not.toMatch(/SCAN (stories|items)(?! USING)/);
    expect(plan).not.toMatch(/TEMP B-TREE FOR (LAST TERM OF )?ORDER BY/);
    expect(captured.queries.length).toBeLessThanOrEqual(4);
  }
});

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
                const value = Reflect.get(statementTarget, statementProperty, statementReceiver);
                return typeof value === 'function' ? value.bind(statementTarget) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}
