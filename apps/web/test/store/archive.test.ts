import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { parseDay } from '../../src/domain/feedPath.js';
import { listArchiveDay, listArchiveDays } from '../../src/store/readerStories.js';
import { putSource, putStory, resetReaderTables } from './storyRows.js';

const day = '2026-12-27';
const range = parseDay(day);
if (!range) throw new Error('test day must parse');
const startOfDay = range.start;
const endOfDay = range.end - 1;
const nextDay = range.end;

beforeEach(async () => {
  await resetReaderTables(env.DB);
  await putSource(env.DB, { id: 'hn', kind: 'hn', name: 'Hacker News' });
});

function ids(stories: { id: string }[]): string[] {
  return stories.map(story => story.id);
}

it('lists every UTC day with visible Stories, newest first, with its count', async () => {
  await putStory(env.DB, { id: 's_late', publishedAt: endOfDay });
  await putStory(env.DB, { id: 's_early', publishedAt: startOfDay });
  await putStory(env.DB, { id: 's_next', publishedAt: nextDay });
  await putStory(env.DB, { id: 's_prev', publishedAt: startOfDay - 1 });

  await expect(listArchiveDays(env.DB)).resolves.toEqual([
    { day: '2026-12-28', count: 1 },
    { day: '2026-12-27', count: 2 },
    { day: '2026-12-26', count: 1 },
  ]);
});

it('counts only visible Stories on each Archive day', async () => {
  await putStory(env.DB, { id: 's_shown', publishedAt: startOfDay + 10 });
  await putStory(env.DB, { id: 's_closed', state: 'closed', publishedAt: startOfDay + 20 });
  await putStory(env.DB, { id: 's_hidden', hidden: 1, publishedAt: startOfDay + 30 });
  await putStory(env.DB, { id: 's_unpublished', publishedAt: null });
  await putStory(env.DB, { id: 's_no_headline', headline: null, publishedAt: startOfDay + 40 });
  await putStory(env.DB, { id: 's_survivor', publishedAt: startOfDay + 50 });
  await putStory(env.DB, {
    id: 's_merged',
    publishedAt: startOfDay + 60,
    mergedInto: 's_survivor',
    state: 'closed',
  });

  await expect(listArchiveDays(env.DB)).resolves.toEqual([{ day, count: 3 }]);
});

it('lists a day\'s visible Stories in Latest order, including the UTC day bounds and closed Stories', async () => {
  await putStory(env.DB, { id: 's_end', publishedAt: endOfDay, hotScore: 1 });
  await putStory(env.DB, { id: 's_start', publishedAt: startOfDay, hotScore: 9, pinned: 1 });
  await putStory(env.DB, { id: 's_closed', state: 'closed', publishedAt: startOfDay + 1, hotScore: 8 });
  await putStory(env.DB, { id: 's_tie_b', publishedAt: startOfDay + 5 });
  await putStory(env.DB, { id: 's_tie_a', publishedAt: startOfDay + 5 });
  await putStory(env.DB, { id: 's_next', publishedAt: nextDay });
  await putStory(env.DB, { id: 's_prev', publishedAt: startOfDay - 1 });

  const stories = await listArchiveDay(env.DB, range);
  expect(ids(stories)).toEqual(['s_end', 's_tie_a', 's_tie_b', 's_closed', 's_start']);
});

it.each([
  ['unpublished', { id: 's_unpublished', publishedAt: null }],
  ['hidden', { id: 's_hidden', hidden: 1 as const, publishedAt: startOfDay + 30 }],
  ['without a Headline', { id: 's_no_headline', headline: null, publishedAt: startOfDay + 40 }],
] as const)('hides a %s Story from an Archive day', async (_kind, story) => {
  await putStory(env.DB, { id: 's_shown', publishedAt: startOfDay + 10 });
  await putStory(env.DB, story);

  expect(ids(await listArchiveDay(env.DB, range))).toEqual(['s_shown']);
});

it('hides a Merged Story from an Archive day', async () => {
  await putStory(env.DB, { id: 's_survivor', publishedAt: startOfDay + 10 });
  await putStory(env.DB, {
    id: 's_merged',
    publishedAt: startOfDay + 20,
    mergedInto: 's_survivor',
    state: 'closed',
  });

  expect(ids(await listArchiveDay(env.DB, range))).toEqual(['s_survivor']);
});

it('keeps only the chosen Topic on an Archive day', async () => {
  await putStory(env.DB, { id: 's_security', topic: 'Security', publishedAt: startOfDay + 20 });
  await putStory(env.DB, { id: 's_models', topic: 'Models', publishedAt: startOfDay + 30 });

  expect(ids(await listArchiveDay(env.DB, range, 'Security'))).toEqual(['s_security']);
});

it('returns every Story of a day and throws rather than cutting the list at 500', async () => {
  for (let index = 1; index <= 500; index += 1) {
    await putStory(env.DB, { id: `s_${String(index).padStart(3, '0')}`, publishedAt: startOfDay + index });
  }
  expect(await listArchiveDay(env.DB, range)).toHaveLength(500);

  await putStory(env.DB, { id: 's_501', publishedAt: startOfDay + 501 });
  await expect(listArchiveDay(env.DB, range)).rejects.toThrow(/500/);
});

it('uses the Latest index for Archive days and a day list, with or without a Topic', async () => {
  await putStory(env.DB, { id: 's_plan', topic: 'Security', publishedAt: startOfDay });

  const days = captureStatements(env.DB);
  await listArchiveDays(days.db);
  await expectIndex(days.queries, 'stories_latest_idx');

  for (const topic of [undefined, 'Security'] as const) {
    const listed = captureStatements(env.DB);
    await listArchiveDay(listed.db, range, topic);
    await expectIndex(listed.queries, 'stories_latest_idx');
    expect(listed.queries.length).toBeLessThanOrEqual(4);
  }
});

async function expectIndex(
  queries: { sql: string; binds: unknown[] }[],
  index: string,
): Promise<void> {
  const storyQuery = queries.find(query => /\bFROM stories\b/i.test(query.sql));
  if (!storyQuery) throw new Error('archive query did not read stories');
  expect(storyQuery.sql).not.toMatch(/excerpt/i);
  expect(storyQuery.sql).not.toMatch(/\btitle\b/i);

  const explained = storyQuery.binds.length === 0
    ? env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`)
    : env.DB.prepare(`EXPLAIN QUERY PLAN ${storyQuery.sql}`).bind(...storyQuery.binds);
  const { results } = await explained.all<{ detail: string }>();
  const plan = results.map(({ detail }) => detail).join('\n');
  expect(plan).toContain(`USING INDEX ${index}`);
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
