import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { findMergePair, listAdminStories } from '../../src/store/adminStories.js';
import { putItem, putRun, putSource, putStory, resetReaderTables } from './storyRows.js';

beforeEach(async () => {
  await resetReaderTables(env.DB);
  await putSource(env.DB, { id: 'hn', kind: 'hn', name: 'Hacker News' });
});

function ids(stories: { id: string }[]): string[] {
  return stories.map(story => story.id);
}

it('lists every Story that is not Merged, including unpublished and closed ones', async () => {
  await putStory(env.DB, { id: 's_published', publishedAt: 20, hotScore: 3 });
  await putStory(env.DB, { id: 's_unpublished', publishedAt: null, hotScore: 2 });
  await putStory(env.DB, { id: 's_closed', state: 'closed', publishedAt: 10, hotScore: 1 });
  await putStory(env.DB, { id: 's_hidden', hidden: 1, publishedAt: 30, hotScore: 9 });
  await putStory(env.DB, { id: 's_survivor', publishedAt: 40, hotScore: 4 });
  await putStory(env.DB, { id: 's_merged', publishedAt: 50, hotScore: 8, mergedInto: 's_survivor' });

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(ids(page.stories).sort()).toEqual([
    's_closed',
    's_hidden',
    's_published',
    's_survivor',
    's_unpublished',
  ]);
});

it.each([
  ['published', ['s_published', 's_pinned']],
  ['unpublished', ['s_unpublished']],
  ['hidden', ['s_hidden_published', 's_hidden']],
  ['pinned', ['s_pinned']],
] as const)('narrows the list to %s Stories', async (state, expected) => {
  await putStory(env.DB, { id: 's_published', publishedAt: 20 });
  await putStory(env.DB, { id: 's_unpublished', publishedAt: null });
  await putStory(env.DB, { id: 's_hidden', hidden: 1, publishedAt: 30 });
  await putStory(env.DB, { id: 's_pinned', pinned: 1, publishedAt: 10 });
  await putStory(env.DB, { id: 's_hidden_published', hidden: 1, publishedAt: 40 });

  const page = await listAdminStories(env.DB, { state, page: 1 });
  expect(ids(page.stories)).toEqual([...expected]);
});

it('orders active Stories before closed ones, then by Hot score, last activity and id', async () => {
  await putStory(env.DB, { id: 's_closed_hot', state: 'closed', hotScore: 9, lastActivityAt: 90, publishedAt: 1 });
  await putStory(env.DB, { id: 's_active_low', hotScore: 1, lastActivityAt: 10, publishedAt: 1 });
  await putStory(env.DB, { id: 's_tie_old', hotScore: 5, lastActivityAt: 20, publishedAt: 1 });
  await putStory(env.DB, { id: 's_tie_new_b', hotScore: 5, lastActivityAt: 40, publishedAt: 1 });
  await putStory(env.DB, { id: 's_tie_new_a', hotScore: 5, lastActivityAt: 40, publishedAt: 1 });
  await putStory(env.DB, { id: 's_active_high', hotScore: 8, lastActivityAt: 5, publishedAt: 1 });

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(ids(page.stories)).toEqual([
    's_active_high',
    's_tie_new_a',
    's_tie_new_b',
    's_tie_old',
    's_active_low',
    's_closed_hot',
  ]);
});

it('returns 50 Stories on page 1 and the rest on page 2', async () => {
  for (let index = 1; index <= 51; index += 1) {
    await putStory(env.DB, { id: `s_${String(index).padStart(2, '0')}`, hotScore: index, publishedAt: 1 });
  }

  const first = await listAdminStories(env.DB, { page: 1 });
  expect(first.stories).toHaveLength(50);
  expect(first.hasNext).toBe(true);
  expect(first.stories[0]?.id).toBe('s_51');
  expect(first.stories[49]?.id).toBe('s_02');

  const second = await listAdminStories(env.DB, { page: 2 });
  expect(ids(second.stories)).toEqual(['s_01']);
  expect(second.hasNext).toBe(false);
});

it.each([50, 51] as const)('sets hasNext from whether a 51st Story exists when %i Stories match', async count => {
  for (let index = 1; index <= count; index += 1) {
    await putStory(env.DB, { id: `s_${String(index).padStart(2, '0')}`, publishedAt: 1 });
  }

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(page.stories).toHaveLength(50);
  expect(page.hasNext).toBe(count === 51);
});

it('maps an Admin Story and falls back from Headline to the anchor Item title, then the id', async () => {
  await putStory(env.DB, {
    id: 's_full',
    headline: 'A Headline',
    topic: 'Tools',
    hotScore: 4,
    pinned: 1,
    hidden: 0,
    publishedAt: 50,
    lastActivityAt: 80,
    verdictScore: 72,
  });
  await putStory(env.DB, {
    id: 's_anchor',
    headline: null,
    topic: null,
    publishedAt: null,
    lastActivityAt: 20,
    anchorTitle: 'Anchor Item title',
  });
  await putStory(env.DB, {
    id: 's_id_only',
    headline: null,
    publishedAt: null,
    lastActivityAt: 10,
    anchorTitle: '',
  });

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(page.stories[0]).toEqual({
    id: 's_full',
    label: 'A Headline',
    hasHeadline: true,
    lifecycle: 'active',
    isPublished: true,
    isPinned: true,
    isHidden: false,
    hotScore: 4,
    verdict: { score: 72, passes: true },
    topic: 'Tools',
    sourceCount: 1,
    itemCount: 1,
    lastActivityAt: 80,
    publishedAt: 50,
  });
  expect(page.stories[1]).toMatchObject({
    id: 's_anchor',
    label: 'Anchor Item title',
    hasHeadline: false,
    isPublished: false,
    verdict: undefined,
    topic: undefined,
    publishedAt: undefined,
  });
  expect(page.stories[2]).toMatchObject({
    id: 's_id_only',
    label: 's_id_only',
    hasHeadline: false,
  });
});

it('counts not-removed Items and distinct Sources, skipping tracking-only Items', async () => {
  await putSource(env.DB, { id: 'rss:verge', publisher: 'Verge' });
  await putSource(env.DB, { id: 'rss:vergecast', publisher: 'Verge' });
  await putSource(env.DB, { id: 'rss:ars', publisher: null });
  await putSource(env.DB, { id: 'github', kind: 'github', name: 'GitHub' });
  await putStory(env.DB, { id: 's_counts', publishedAt: 10 });
  await putItem(env.DB, { id: 'i_verge', storyId: 's_counts', sourceId: 'rss:verge' });
  await putItem(env.DB, { id: 'i_vergecast', storyId: 's_counts', sourceId: 'rss:vergecast' });
  await putItem(env.DB, { id: 'i_ars', storyId: 's_counts', sourceId: 'rss:ars' });
  await putItem(env.DB, { id: 'i_removed', storyId: 's_counts', sourceId: 'rss:ars', removedAt: 9 });
  await putItem(env.DB, { id: 'i_tracked', storyId: 's_counts', sourceId: 'github', trackedOnly: 1 });

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(page.stories[0]).toMatchObject({ sourceCount: 3, itemCount: 5 });
});

it('uses an X Item title as the label when the Story has no Headline', async () => {
  await putSource(env.DB, { id: 'x', kind: 'x', name: 'X' });
  await putStory(env.DB, { id: 's_x', headline: null, publishedAt: null, anchorTitle: '' });
  await env.DB.prepare("UPDATE items SET source_id = 'x', title = 'Lab shipped a new model today' WHERE id = 's_x-anchor'").run();

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(page.stories[0]?.label).toBe('Lab shipped a new model today');
});

it('requires every word in the Headline or in a not-removed Item title, ignoring case', async () => {
  await putStory(env.DB, { id: 's_headline', headline: 'OpenAI ships GPT', publishedAt: 20 });
  await putStory(env.DB, { id: 's_item', headline: 'Other news', publishedAt: 10 });
  await putItem(env.DB, { id: 'i_match', storyId: 's_item', sourceId: 'hn', title: 'Cloudflare Workers update' });
  await putStory(env.DB, { id: 's_split', headline: 'OpenAI model', publishedAt: 30 });
  await putItem(env.DB, { id: 'i_split', storyId: 's_split', sourceId: 'hn', title: 'release notes' });
  await putStory(env.DB, { id: 's_removed', headline: 'Unrelated', publishedAt: 40 });
  await putItem(env.DB, {
    id: 'i_removed_title',
    storyId: 's_removed',
    sourceId: 'hn',
    title: 'Cloudflare Workers update',
    removedAt: 9,
  });
  await putStory(env.DB, { id: 's_miss', headline: 'Something else', publishedAt: 50 });

  const page = await listAdminStories(env.DB, { words: '  openai  ', page: 1 });
  expect(ids(page.stories).sort()).toEqual(['s_headline', 's_split']);

  const both = await listAdminStories(env.DB, { words: 'OpenAI release', page: 1 });
  expect(ids(both.stories)).toEqual(['s_split']);

  const itemWord = await listAdminStories(env.DB, { words: 'workers', page: 1 });
  expect(ids(itemWord.stories)).toEqual(['s_item']);
});

it('searches X Item titles and treats an empty words string as no filter', async () => {
  await putSource(env.DB, { id: 'x', kind: 'x', name: 'X' });
  await putStory(env.DB, { id: 's_x', headline: 'Quiet Headline', publishedAt: 20 });
  await putItem(env.DB, {
    id: 'i_x',
    storyId: 's_x',
    sourceId: 'x',
    title: 'We just released the new compiler',
  });
  await putStory(env.DB, { id: 's_other', headline: 'Other', publishedAt: 10 });

  const found = await listAdminStories(env.DB, { words: 'compiler', page: 1 });
  expect(ids(found.stories)).toEqual(['s_x']);

  const unfiltered = await listAdminStories(env.DB, { words: '   ', page: 1 });
  expect(ids(unfiltered.stories).sort()).toEqual(['s_other', 's_x']);
});

it('escapes LIKE wildcards and keeps only the first five words', async () => {
  await putStory(env.DB, { id: 's_percent', headline: 'Score 100% today', publishedAt: 40 });
  await putStory(env.DB, { id: 's_plain', headline: 'Score 1000 today', publishedAt: 30 });
  await putStory(env.DB, { id: 's_under', headline: 'model_v2 released', publishedAt: 20 });
  await putStory(env.DB, { id: 's_under_wild', headline: 'modelXv2 released', publishedAt: 10 });
  await putStory(env.DB, { id: 's_slash', headline: 'path\\name here', publishedAt: 15 });
  await putStory(env.DB, { id: 's_slash_other', headline: 'pathname here', publishedAt: 12 });
  await putStory(env.DB, {
    id: 's_five',
    headline: 'one two three four five six',
    publishedAt: 50,
  });

  expect(ids((await listAdminStories(env.DB, { words: '100%', page: 1 })).stories)).toEqual(['s_percent']);
  expect(ids((await listAdminStories(env.DB, { words: 'model_v2', page: 1 })).stories)).toEqual(['s_under']);
  expect(ids((await listAdminStories(env.DB, { words: 'path\\name', page: 1 })).stories)).toEqual(['s_slash']);
  expect(ids((await listAdminStories(env.DB, { words: 'one two three four five missing', page: 1 })).stories))
    .toEqual(['s_five']);
});

it('restricts a words search to Stories that are active or Published', async () => {
  await putStory(env.DB, { id: 's_active_unpub', headline: 'Compiler news', publishedAt: null, state: 'active' });
  await putStory(env.DB, { id: 's_closed_pub', headline: 'Compiler news', publishedAt: 20, state: 'closed' });
  await putStory(env.DB, { id: 's_closed_unpub', headline: 'Compiler news', publishedAt: null, state: 'closed' });

  const searched = await listAdminStories(env.DB, { words: 'compiler', page: 1 });
  expect(ids(searched.stories).sort()).toEqual(['s_active_unpub', 's_closed_pub']);

  const unfiltered = await listAdminStories(env.DB, { page: 1 });
  expect(ids(unfiltered.stories)).toContain('s_closed_unpub');
});

it('does not read Item excerpts', async () => {
  await putStory(env.DB, { id: 's_excerpt', publishedAt: 10 });
  const captured = captureStatements(env.DB);
  await listAdminStories(captured.db, { page: 1 });
  await listAdminStories(captured.db, { words: 'Headline', page: 1 });
  await findMergePair(captured.db, 's_excerpt', 's_excerpt', 1);
  expect(captured.queries.every(query => !/excerpt/i.test(query.sql))).toBe(true);
});

it('uses indexes for Item lookups and does not scan every Item', async () => {
  await putStory(env.DB, { id: 's_plan', headline: 'Plan Headline', publishedAt: 10 });
  const variants: { state?: 'published' | 'unpublished' | 'hidden' | 'pinned'; words?: string; page: number }[] = [
    { page: 1 },
    { state: 'published', page: 1 },
    { state: 'unpublished', page: 1 },
    { state: 'hidden', page: 1 },
    { state: 'pinned', page: 1 },
    { words: 'Plan', page: 1 },
    { state: 'published', words: 'Plan', page: 2 },
  ];

  for (const query of variants) {
    const captured = captureStatements(env.DB);
    await listAdminStories(captured.db, query);
    for (const statement of captured.queries) {
      const explained = statement.binds.length === 0
        ? env.DB.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
        : env.DB.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).bind(...statement.binds);
      const { results } = await explained.all<{ detail: string }>();
      const plan = results.map(({ detail }) => detail).join('\n');
      expect(plan).not.toMatch(/SCAN items(?! USING)/);
    }
  }
});

it('returns both Merge sides with Items, and undefined when either Story is missing', async () => {
  await putSource(env.DB, { id: 'rss:ars', name: 'Ars Technica' });
  await putStory(env.DB, {
    id: 's_closing',
    headline: 'Closing Headline',
    summary: 'Closing summary.',
    publishedAt: 10,
    lastActivityAt: 20,
  });
  await putStory(env.DB, {
    id: 's_survivor',
    headline: null,
    summary: null,
    publishedAt: 30,
    lastActivityAt: 40,
    anchorTitle: 'Survivor anchor',
  });
  await putItem(env.DB, {
    id: 'i_old',
    storyId: 's_closing',
    sourceId: 'hn',
    title: 'Older Item',
    url: 'https://example.com/old',
    firstSeenAt: 5,
  });
  await putItem(env.DB, {
    id: 'i_new',
    storyId: 's_closing',
    sourceId: 'rss:ars',
    title: '',
    url: 'https://example.com/new',
    firstSeenAt: 15,
  });
  await putItem(env.DB, {
    id: 'i_removed',
    storyId: 's_closing',
    sourceId: 'hn',
    title: 'Gone',
    url: 'https://example.com/gone',
    firstSeenAt: 1,
    removedAt: 9,
  });

  const pair = await findMergePair(env.DB, 's_closing', 's_survivor', 100);
  expect(pair?.runInProgress).toBe(false);
  expect(pair?.closing).toMatchObject({
    id: 's_closing',
    label: 'Closing Headline',
    summary: 'Closing summary.',
    isMerged: false,
  });
  expect(pair?.survivor).toMatchObject({
    id: 's_survivor',
    label: 'Survivor anchor',
    summary: undefined,
    isMerged: false,
  });
  expect(pair?.closing.items).toEqual([
    { label: 'Older Item', sourceName: 'Hacker News', href: 'https://example.com/old' },
    { label: 'https://example.com/new', sourceName: 'Ars Technica', href: 'https://example.com/new' },
    { label: 'Anchor', sourceName: 'Hacker News', href: undefined },
  ]);

  await expect(findMergePair(env.DB, 's_closing', 's_missing', 100)).resolves.toBeUndefined();
  await expect(findMergePair(env.DB, 's_missing', 's_survivor', 100)).resolves.toBeUndefined();
});

it('returns a Merged Story with isMerged true so the page can explain the refusal', async () => {
  await putStory(env.DB, { id: 's_survivor', publishedAt: 20 });
  await putStory(env.DB, { id: 's_merged', publishedAt: 10, mergedInto: 's_survivor', state: 'closed' });

  const pair = await findMergePair(env.DB, 's_merged', 's_survivor', 1);
  expect(pair?.closing.isMerged).toBe(true);
  expect(pair?.survivor.isMerged).toBe(false);
});

it('lists at most 50 not-removed Items, oldest first', async () => {
  await putStory(env.DB, { id: 's_many', publishedAt: 1, lastActivityAt: 1 });
  await putStory(env.DB, { id: 's_other', publishedAt: 1 });
  for (let index = 1; index <= 51; index += 1) {
    await putItem(env.DB, {
      id: `i_${String(index).padStart(2, '0')}`,
      storyId: 's_many',
      sourceId: 'hn',
      title: `Item ${index}`,
      url: `https://example.com/${index}`,
      firstSeenAt: index + 10,
    });
  }

  const pair = await findMergePair(env.DB, 's_many', 's_other', 1);
  expect(pair?.closing.items).toHaveLength(50);
  expect(pair?.closing.items[0]?.label).toBe('Anchor');
  expect(pair?.closing.items[49]?.label).toBe('Item 49');
});

it.each([
  ['a running lease', { id: 'r_live', status: 'running' as const, leaseUntil: 200 }, 100, true],
  ['an expired lease', { id: 'r_expired', status: 'running' as const, leaseUntil: 100 }, 100, false],
  ['a completed run', { id: 'r_done', status: 'completed' as const, leaseUntil: 200 }, 100, false],
] as const)('sets runInProgress from %s', async (_kind, run, now, expected) => {
  await putStory(env.DB, { id: 's_a', publishedAt: 1 });
  await putStory(env.DB, { id: 's_b', publishedAt: 1 });
  await putRun(env.DB, run);

  const pair = await findMergePair(env.DB, 's_a', 's_b', now);
  expect(pair?.runInProgress).toBe(expected);
});

it('judges stored verdict_score against relevance.pass_mark in list and Merge pair', async () => {
  await putStory(env.DB, { id: 's_pass', hotScore: 3, verdictScore: 50 });
  await putStory(env.DB, { id: 's_fail', hotScore: 2, verdictScore: 12 });
  await putStory(env.DB, { id: 's_none', hotScore: 1, verdictScore: null });

  const page = await listAdminStories(env.DB, { page: 1 });
  expect(page.stories.map(story => [story.id, story.verdict])).toEqual([
    ['s_pass', { score: 50, passes: true }],
    ['s_fail', { score: 12, passes: false }],
    ['s_none', undefined],
  ]);

  const pair = await findMergePair(env.DB, 's_fail', 's_pass', 1);
  expect(pair?.closing.verdict).toEqual({ score: 12, passes: false });
  expect(pair?.survivor.verdict).toEqual({ score: 50, passes: true });
});

it.each([
  ['missing', null, /missing setting: relevance\.pass_mark/],
  ['not JSON', 'nope', /relevance\.pass_mark must be a JSON number/],
  ['a string', '"50"', /relevance\.pass_mark must be a JSON number/],
] as const)('throws when relevance.pass_mark is %s', async (_kind, value, message) => {
  await putStory(env.DB, { id: 's_a', verdictScore: 70 });
  await putStory(env.DB, { id: 's_b', verdictScore: 30 });
  if (value === null) {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'relevance.pass_mark'").run();
  } else {
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'relevance.pass_mark'").bind(value).run();
  }

  await expect(listAdminStories(env.DB, { page: 1 })).rejects.toThrow(message);
  await expect(findMergePair(env.DB, 's_a', 's_b', 1)).rejects.toThrow(message);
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
