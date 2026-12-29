import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { findStoryPage } from '../../src/store/readerStories.js';
import { queryPlan } from './statements.js';
import { putBump, putItem, putSource, putStory, resetReaderTables } from './storyRows.js';

const shown = 's_01JG3Q6V8ZK4T0M2R9XW5BHDN1';
const other = 's_01JG3Q6V8ZK4T0M2R9XW5BHDN2';
const third = 's_01JG3Q6V8ZK4T0M2R9XW5BHDN3';
const fourth = 's_01JG3Q6V8ZK4T0M2R9XW5BHDN4';
const unknown = 's_01JG3Q6V8ZK4T0M2R9XW5BHDN5';

beforeEach(async () => {
  await resetReaderTables(env.DB);
  await putSource(env.DB, { id: 'hn', kind: 'hn', name: 'Hacker News' });
});

it('returns missing for an id that is not a Story id without querying', async () => {
  const captured = captureDb(env.DB);
  await expect(findStoryPage(captured.db, 's_shown')).resolves.toEqual({ kind: 'missing' });
  expect(captured.queries).toEqual([]);
  expect(captured.roundTrips).toBe(0);
});

it('returns missing for an unknown Story id', async () => {
  await expect(findStoryPage(env.DB, unknown)).resolves.toEqual({ kind: 'missing' });
});

it.each([
  ['unpublished', { publishedAt: null }],
  ['hidden', { hidden: 1 as const }],
  ['without a Headline', { headline: null }],
] as const)('returns missing for a %s Story, the same as an unknown id', async (_kind, fields) => {
  await putStory(env.DB, { id: shown, ...fields });
  await expect(findStoryPage(env.DB, shown)).resolves.toEqual({ kind: 'missing' });
});

it('returns a readable Story with listed fields, Items and Bumps', async () => {
  await putSource(env.DB, { id: 'x', kind: 'x', name: 'X' });
  await putSource(env.DB, { id: 'github', kind: 'github', name: 'GitHub' });
  await putStory(env.DB, {
    id: shown,
    headline: 'A Headline',
    summary: 'Two sentences.',
    topic: 'Tools',
    hotScore: 4,
    pinned: 1,
    publishedAt: 50,
    lastActivityAt: 80,
  });
  await putItem(env.DB, {
    id: 'i_old',
    storyId: shown,
    sourceId: 'hn',
    sourceKey: '11',
    title: 'Older Item',
    url: 'https://example.com/old',
    firstSeenAt: 5,
  });
  await putItem(env.DB, {
    id: 'i_x',
    storyId: shown,
    sourceId: 'x',
    sourceKey: '99',
    title: 'SECRET POST TEXT',
    url: 'https://x.com/OpenAI/status/99',
    author: 'OpenAI',
    firstSeenAt: 6,
  });
  await putItem(env.DB, {
    id: 'i_removed',
    storyId: shown,
    sourceId: 'hn',
    title: 'Gone',
    firstSeenAt: 7,
    removedAt: 9,
  });
  await putItem(env.DB, {
    id: 'i_tracked',
    storyId: shown,
    sourceId: 'github',
    sourceKey: 'org/repo',
    title: 'org/repo',
    url: 'https://github.com/org/repo',
    firstSeenAt: 8,
    trackedOnly: 1,
  });
  await putBump(env.DB, {
    storyId: shown,
    runId: 'r_old',
    at: 20,
    reason: 'activity',
    sources: ['hn'],
  });
  await putBump(env.DB, {
    storyId: shown,
    runId: 'r_new',
    at: 40,
    reason: 'new_item',
    sources: ['x', 'missing-source', 'github'],
  });

  await expect(findStoryPage(env.DB, shown)).resolves.toEqual({
    kind: 'story',
    story: {
      id: shown,
      headline: 'A Headline',
      summary: 'Two sentences.',
      topic: 'Tools',
      isHot: true,
      isPinned: true,
      sourceCount: 2,
      publishedAt: 50,
      lastActivityAt: 80,
      items: [
        {
          sourceKind: 'hn',
          sourceKey: '11',
          sourceName: 'Hacker News',
          title: 'Older Item',
          url: 'https://example.com/old',
        },
        {
          sourceKind: 'x',
          sourceKey: '99',
          sourceName: 'X',
          title: '',
          url: 'https://x.com/OpenAI/status/99',
          author: 'OpenAI',
        },
        {
          sourceKind: 'github',
          sourceKey: 'org/repo',
          sourceName: 'GitHub',
          title: 'org/repo',
          url: 'https://github.com/org/repo',
        },
        {
          sourceKind: 'hn',
          sourceKey: `${shown}-anchor`,
          sourceName: 'Hacker News',
          title: 'Anchor',
        },
      ],
      bumps: [
        { at: 40, reason: 'new_item', sources: ['X', 'GitHub'] },
        { at: 20, reason: 'activity', sources: ['Hacker News'] },
      ],
    },
  });
});

it('keeps a Story readable when every Item was removed', async () => {
  await putStory(env.DB, { id: shown, lastActivityAt: 10 });
  await env.DB.prepare('UPDATE items SET removed_at = 9 WHERE story_id = ?').bind(shown).run();

  const page = await findStoryPage(env.DB, shown);
  expect(page).toMatchObject({ kind: 'story', story: { id: shown, items: [] } });
});

it('orders Items by first_seen_at then id', async () => {
  await putStory(env.DB, { id: shown, lastActivityAt: 30 });
  await putItem(env.DB, { id: 'i_b', storyId: shown, sourceId: 'hn', title: 'B', firstSeenAt: 10 });
  await putItem(env.DB, { id: 'i_a', storyId: shown, sourceId: 'hn', title: 'A', firstSeenAt: 10 });
  await putItem(env.DB, { id: 'i_c', storyId: shown, sourceId: 'hn', title: 'C', firstSeenAt: 20 });

  const page = await findStoryPage(env.DB, shown);
  expect(page.kind).toBe('story');
  if (page.kind !== 'story') return;
  expect(page.story.items.map(item => item.title)).toEqual(['A', 'B', 'C', 'Anchor']);
});

it('follows a Merge chain to the final readable survivor', async () => {
  await putStory(env.DB, { id: third, publishedAt: 30 });
  await putStory(env.DB, { id: other, publishedAt: 20, mergedInto: third, state: 'closed' });
  await putStory(env.DB, { id: shown, publishedAt: 10, mergedInto: other, state: 'closed' });

  await expect(findStoryPage(env.DB, shown)).resolves.toEqual({ kind: 'moved', id: third });
  await expect(findStoryPage(env.DB, other)).resolves.toEqual({ kind: 'moved', id: third });
});

it('follows a chain of 40 Merges, because a shared address must keep working (ADR-0012)', async () => {
  const chain = Array.from({ length: 41 }, (_, index) => `s_01JG3Q6V8ZK4T0M2R9XW5BHE${String(index).padStart(2, '0')}`);
  for (const [index, id] of chain.entries()) {
    const survivor = index === 0 ? {} : { mergedInto: chain[index - 1]!, state: 'closed' as const };
    await putStory(env.DB, { id, publishedAt: 10, ...survivor });
  }

  await expect(findStoryPage(env.DB, chain.at(-1)!)).resolves.toEqual({ kind: 'moved', id: chain[0] });
});

it('returns missing when the Merge survivor is not readable', async () => {
  await putStory(env.DB, { id: other, hidden: 1, publishedAt: 20 });
  await putStory(env.DB, { id: shown, publishedAt: 10, mergedInto: other, state: 'closed' });

  await expect(findStoryPage(env.DB, shown)).resolves.toEqual({ kind: 'missing' });
});

it('returns missing when Merge links form a cycle', async () => {
  await putStory(env.DB, { id: other, publishedAt: 20, state: 'closed' });
  await putStory(env.DB, { id: shown, publishedAt: 10, mergedInto: other, state: 'closed' });
  await env.DB.prepare('UPDATE stories SET merged_into = ? WHERE id = ?').bind(shown, other).run();

  await expect(findStoryPage(env.DB, shown)).resolves.toEqual({ kind: 'missing' });
});

it('links Previously to a readable older Story', async () => {
  await putStory(env.DB, { id: other, headline: 'Older Headline', publishedAt: 10 });
  await putStory(env.DB, { id: shown, publishedAt: 20, previousStoryId: other });

  const page = await findStoryPage(env.DB, shown);
  expect(page).toMatchObject({
    kind: 'story',
    story: { previous: { id: other, headline: 'Older Headline' } },
  });
});

it.each([
  ['hidden', { hidden: 1 as const, publishedAt: 10 }],
  ['unpublished', { publishedAt: null }],
  ['without a Headline', { headline: null, publishedAt: 10 }],
] as const)('omits Previously when the older Story is %s', async (_kind, fields) => {
  await putStory(env.DB, { id: other, ...fields });
  await putStory(env.DB, { id: shown, publishedAt: 20, previousStoryId: other });

  const page = await findStoryPage(env.DB, shown);
  expect(page.kind).toBe('story');
  if (page.kind !== 'story') return;
  expect(page.story.previous).toBeUndefined();
});

it('follows a Merged previous Story to its readable survivor', async () => {
  await putStory(env.DB, { id: third, headline: 'Survivor Headline', publishedAt: 5 });
  await putStory(env.DB, { id: other, publishedAt: 10, mergedInto: third, state: 'closed' });
  await putStory(env.DB, { id: shown, publishedAt: 20, previousStoryId: other });

  const page = await findStoryPage(env.DB, shown);
  expect(page).toMatchObject({
    kind: 'story',
    story: { previous: { id: third, headline: 'Survivor Headline' } },
  });
});

it('omits Previously when the older Story Merged into this Story', async () => {
  await putStory(env.DB, { id: shown, publishedAt: 20 });
  await putStory(env.DB, { id: other, publishedAt: 10, mergedInto: shown, state: 'closed' });
  await env.DB.prepare('UPDATE stories SET previous_story_id = ? WHERE id = ?').bind(other, shown).run();

  const page = await findStoryPage(env.DB, shown);
  expect(page.kind).toBe('story');
  if (page.kind !== 'story') return;
  expect(page.story.previous).toBeUndefined();
});

it('does not select Item excerpts or X titles', async () => {
  await putSource(env.DB, { id: 'x', kind: 'x', name: 'X' });
  await putStory(env.DB, { id: shown });
  await putItem(env.DB, {
    id: 'i_x',
    storyId: shown,
    sourceId: 'x',
    title: 'SECRET POST TEXT',
    author: 'OpenAI',
    sourceKey: '99',
  });

  const captured = captureDb(env.DB);
  await findStoryPage(captured.db, shown);
  expect(captured.queries.every(query => !/excerpt/i.test(query.sql))).toBe(true);
  const itemQuery = captured.queries.find(query => /items\.source_key/.test(query.sql));
  if (!itemQuery) throw new Error('findStoryPage did not query items');
  expect(itemQuery.sql).toMatch(/sources\.kind != 'x'/);
  expect(itemQuery.sql).toMatch(/sources\.kind = 'x'/);
  expect(itemQuery.sql).toMatch(/'', items\.url/);
  const page = await findStoryPage(env.DB, shown);
  expect(page.kind).toBe('story');
  if (page.kind !== 'story') return;
  expect(page.story.items.find(item => item.sourceKind === 'x')?.title).toBe('');
  expect(JSON.stringify(page)).not.toContain('SECRET POST TEXT');
});

it('uses at most 4 statements in at most 2 round trips, each lookup by index', async () => {
  await putStory(env.DB, { id: other, publishedAt: 10 });
  await putStory(env.DB, { id: shown, publishedAt: 20, previousStoryId: other });
  await putStory(env.DB, { id: fourth, publishedAt: 5, mergedInto: other, state: 'closed' });
  await putItem(env.DB, { id: 'i_plan', storyId: shown, sourceId: 'hn', firstSeenAt: 2 });
  await putBump(env.DB, { storyId: shown, runId: 'r_plan', at: 3, sources: ['hn'] });

  for (const id of [shown, fourth, unknown]) {
    const captured = captureDb(env.DB);
    await findStoryPage(captured.db, id);
    expect(captured.queries.length).toBeLessThanOrEqual(4);
    expect(captured.roundTrips).toBeLessThanOrEqual(2);
    expect(captured.queries.length).toBeGreaterThan(0);

    for (const query of captured.queries) {
      const plan = await queryPlan(env.DB, query);
      expect(plan).not.toMatch(/SCAN (stories|items|bumps|sources)(?! USING)/);
    }
  }
});

function captureDb(db: D1Database): {
  db: D1Database;
  queries: { sql: string; binds: unknown[] }[];
  roundTrips: number;
} {
  const queries: { sql: string; binds: unknown[] }[] = [];
  const captured = {
    queries,
    roundTrips: 0,
    db: undefined as unknown as D1Database,
  };
  captured.db = new Proxy(db, {
    get(target, property, receiver) {
      if (property === 'prepare') {
        return (sql: string) => {
          const query = { sql, binds: [] as unknown[] };
          queries.push(query);
          const statement = target.prepare(sql);
          return wrapStatement(statement, query, () => {
            captured.roundTrips += 1;
          });
        };
      }
      if (property === 'batch') {
        return (statements: D1PreparedStatement[]) => {
          captured.roundTrips += 1;
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return captured;
}

function wrapStatement(
  statement: D1PreparedStatement,
  query: { sql: string; binds: unknown[] },
  countDirect: () => void,
): D1PreparedStatement {
  return new Proxy(statement, {
    get(statementTarget, statementProperty, statementReceiver) {
      if (statementProperty === 'bind') {
        return (...binds: unknown[]) => {
          query.binds = binds;
          return wrapStatement(statementTarget.bind(...binds), query, countDirect);
        };
      }
      if (statementProperty === 'all' || statementProperty === 'first' || statementProperty === 'run') {
        return (...args: unknown[]) => {
          countDirect();
          const method = Reflect.get(statementTarget, statementProperty, statementReceiver) as
            (...params: unknown[]) => unknown;
          return method.apply(statementTarget, args);
        };
      }
      const value = Reflect.get(statementTarget, statementProperty, statementReceiver);
      return typeof value === 'function' ? value.bind(statementTarget) : value;
    },
  });
}
