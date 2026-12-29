import { isStoryId } from '@lexer/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, expect, it } from 'vitest';
import { SAMPLE, sampleData } from '../../scripts/seedData.js';

const NOW = Date.UTC(2026, 11, 28, 14, 5);
const data = sampleData(NOW);
/** Who sees a Story, as in specs/002-web-feed/data-model.md. */
const visible = 'published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL';
const hotFeed = `${visible} AND (state = 'active' OR pinned = 1)`;
const merged = [SAMPLE.mergedIntoHiddenStoryId, SAMPLE.mergedStoryId, SAMPLE.mergeChainMiddleId];
const unpublished = [SAMPLE.unpublishedHotStoryId, SAMPLE.unpublishedLowStoryId];

async function rows<T>(sql: string, ...values: unknown[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...values).all<T>()).results;
}

async function count(sql: string, ...values: unknown[]): Promise<number> {
  return (await rows<{ n: number }>(sql, ...values))[0]!.n;
}

/** D1 accepts 100 bound values per statement, so rows share a statement only while they stay below that. */
async function insert(table: string, entries: readonly object[]): Promise<void> {
  const columns = Object.keys(entries[0]!);
  const perStatement = Math.max(1, Math.floor(100 / columns.length));
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < entries.length; offset += perStatement) {
    const chunk = entries.slice(offset, offset + perStatement).map(row => columns.map(column => (row as Record<string, unknown>)[column]));
    statements.push(env.DB.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${chunk.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ')}`)
      .bind(...chunk.flat()));
  }
  for (let offset = 0; offset < statements.length; offset += 40) await env.DB.batch(statements.slice(offset, offset + 40));
}

beforeAll(async () => {
  await insert('sources', data.sources);
  await insert('runs', data.runs);
  // An Item and its Story reference each other, so Items go in first without their Story.
  await insert('items', data.items.map(({ story_id: _storyId, ...item }) => item));
  await insert('stories', data.stories);
  await insert('story_keys', data.story_keys);
  await insert('bumps', data.bumps);
  await env.DB.batch(data.stories.flatMap(({ id }) => {
    const ids = data.items.filter(item => item.story_id === id).map(item => item.id);
    return ids.length ? [env.DB.prepare(`UPDATE items SET story_id = ? WHERE id IN (${ids.map(() => '?').join(', ')})`).bind(id, ...ids)] : [];
  }));
});

it('inserts every row with foreign keys enforced', async () => {
  for (const [table, entries] of [['sources', data.sources], ['runs', data.runs], ['items', data.items], ['stories', data.stories], ['story_keys', data.story_keys], ['bumps', data.bumps]] as const) {
    expect(await count(`SELECT COUNT(*) AS n FROM ${table}`)).toBe(entries.length);
  }
  const unknownStory = `s_01DEM0${'0'.repeat(18)}99`;
  await expect(env.DB.prepare("INSERT INTO bumps (story_id, run_id, at, reason) VALUES (?, 'none', 1, 'activity')").bind(unknownStory).run())
    .rejects.toThrow('FOREIGN KEY constraint failed');
});

it('gives the same rows for the same time, and every exported Story id exists and is well formed', () => {
  expect(sampleData(NOW)).toEqual(data);
  expect(data.stories.filter(story => !isStoryId(story.id))).toEqual([]);
  const ids = new Set(data.stories.map(story => story.id));
  for (const value of Object.values(SAMPLE)) {
    for (const id of Array.isArray(value) ? value : [value]) if (id.startsWith('s_')) expect(ids.has(id), id).toBe(true);
  }
});

it('has 70 or more readable Published Stories over every Topic and 6 UTC days, more than 60 in the Hot feed and 31 of one Topic', async () => {
  const perTopic = await rows<{ topic: string; n: number; hot: number }>(`SELECT topic, COUNT(*) AS n, SUM(state = 'active' OR pinned = 1) AS hot FROM stories WHERE ${visible} GROUP BY topic ORDER BY topic`);
  expect(perTopic.map(({ topic }) => topic)).toEqual(['Industry', 'Models', 'Repos', 'Security', 'Tools']);
  expect(perTopic.reduce((sum, { n }) => sum + n, 0)).toBeGreaterThanOrEqual(70);
  expect(perTopic.reduce((sum, { hot }) => sum + hot, 0)).toBeGreaterThan(60);
  expect(Math.max(...perTopic.map(({ hot }) => hot))).toBeGreaterThanOrEqual(31);
  expect(await count(`SELECT COUNT(DISTINCT published_at / 86400000) AS n FROM stories WHERE ${visible}`)).toBeGreaterThanOrEqual(6);
});

it('gives each Story 1 to 5 Items from different Sources, apart from Merge survivors and the Story with every kind', async () => {
  expect(await rows('SELECT story_id FROM items GROUP BY story_id HAVING COUNT(*) NOT BETWEEN 1 AND 5 OR COUNT(DISTINCT source_id) != COUNT(*) ORDER BY story_id'))
    .toEqual([{ story_id: SAMPLE.hiddenStoryId }, { story_id: SAMPLE.mergeSurvivorId }, { story_id: SAMPLE.allSourcesStoryId }]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories s WHERE s.merged_into IS NULL AND NOT EXISTS (SELECT 1 FROM bumps b WHERE b.story_id = s.id)`)).toBe(0);
});

it('keeps Hot scores from 0.2 to 4, with Hot and not Hot Stories in the Hot feed', async () => {
  expect(await rows('SELECT MIN(hot_score) AS low, MAX(hot_score) AS high FROM stories')).toEqual([{ low: 0.2, high: 3.9 }]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE ${hotFeed} AND state = 'active' AND hot_score >= 2`)).toBeGreaterThan(0);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE ${hotFeed} AND hot_score < 2`)).toBeGreaterThan(0);
});

it('has two Pinned Stories with low Hot scores, one of them closed and still in the Hot feed', async () => {
  expect(await rows('SELECT id, state, hot_score FROM stories WHERE pinned = 1 AND hidden = 0 ORDER BY hot_score')).toEqual([
    { id: SAMPLE.pinnedStoryId, state: 'active', hot_score: 0.3 },
    { id: SAMPLE.closedPinnedStoryId, state: 'closed', hot_score: 0.5 },
  ]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE id = ? AND ${hotFeed}`, SAMPLE.closedPinnedStoryId)).toBe(1);
});

it('keeps closed Stories for Latest and the Archive only', async () => {
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE ${visible} AND state = 'closed' AND pinned = 0`)).toBeGreaterThanOrEqual(10);
});

it('has a Published Story hidden with a very high Hot score, and one both hidden and Pinned', async () => {
  expect(await rows('SELECT hidden, pinned, hot_score FROM stories WHERE id = ?', SAMPLE.hiddenStoryId)).toEqual([{ hidden: 1, pinned: 0, hot_score: 3.9 }]);
  expect(await rows('SELECT hidden, pinned FROM stories WHERE id = ?', SAMPLE.hiddenPinnedStoryId)).toEqual([{ hidden: 1, pinned: 1 }]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE ${visible} AND hidden = 1`)).toBe(0);
});

it('has a Merge chain A into B into C with C readable, and a Story Merged into a hidden one', async () => {
  expect(await rows('SELECT id, state, merged_into FROM stories WHERE id IN (?, ?, ?, ?, ?) ORDER BY id',
    SAMPLE.hiddenStoryId, ...merged, SAMPLE.mergeSurvivorId)).toEqual([
    { id: SAMPLE.hiddenStoryId, state: 'active', merged_into: null },
    { id: SAMPLE.mergedIntoHiddenStoryId, state: 'closed', merged_into: SAMPLE.hiddenStoryId },
    { id: SAMPLE.mergedStoryId, state: 'closed', merged_into: SAMPLE.mergeChainMiddleId },
    { id: SAMPLE.mergeChainMiddleId, state: 'closed', merged_into: SAMPLE.mergeSurvivorId },
    { id: SAMPLE.mergeSurvivorId, state: 'active', merged_into: null },
  ]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE id = ? AND ${visible}`, SAMPLE.mergeSurvivorId)).toBe(1);
  expect(await count(`SELECT COUNT(*) AS n FROM items WHERE story_id IN (${merged.map(() => '?').join(', ')})`, ...merged)).toBe(0);
  expect(await count('SELECT COUNT(*) AS n FROM items WHERE story_id = ?', SAMPLE.mergeSurvivorId)).toBe(6);
  expect(await count(`SELECT COUNT(*) AS n FROM bumps WHERE story_id IN (${merged.map(() => '?').join(', ')})`, ...merged)).toBe(0);
});

it('has a Published Story without a Headline, and two active unpublished ones', async () => {
  expect(await rows('SELECT published_at IS NOT NULL AS published, headline, hot_score FROM stories WHERE id IN (?, ?, ?) ORDER BY hot_score DESC',
    SAMPLE.noHeadlineStoryId, ...unpublished)).toEqual([
    { published: 0, headline: null, hot_score: 3.6 },
    { published: 1, headline: null, hot_score: 1.3 },
    { published: 0, headline: null, hot_score: 0.2 },
  ]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE id IN (?, ?, ?) AND state = 'active'`, SAMPLE.noHeadlineStoryId, ...unpublished)).toBe(3);
});

it('links a Story to a previous one that is readable and closed, hidden, or Merged into a readable one', async () => {
  expect(await rows(`SELECT s.id, p.state, p.hidden, p.merged_into FROM stories s JOIN stories p ON p.id = s.previous_story_id
    WHERE s.id IN (?, ?, ?) ORDER BY s.id`, SAMPLE.previousStoryId, SAMPLE.previousHiddenStoryId, SAMPLE.previousMergedStoryId)).toEqual([
    { id: SAMPLE.previousHiddenStoryId, state: 'active', hidden: 1, merged_into: null },
    { id: SAMPLE.previousStoryId, state: 'closed', hidden: 0, merged_into: null },
    { id: SAMPLE.previousMergedStoryId, state: 'closed', hidden: 0, merged_into: SAMPLE.mergeChainMiddleId },
  ]);
  expect(await count(`SELECT COUNT(*) AS n FROM stories WHERE id = ? AND ${visible}`, SAMPLE.previousClosedStoryId)).toBe(1);
});

it('has a links-only Story without a summary', async () => {
  expect(await rows('SELECT summary, summary_mode, headline IS NOT NULL AS headline FROM stories WHERE id = ?', SAMPLE.linksOnlyStoryId))
    .toEqual([{ summary: null, summary_mode: 'links_only', headline: 1 }]);
});

it('has Items of every Source kind, a tracking-only one, two rss ones from one publisher, a removed one, one without a url and one with a javascript: url', async () => {
  expect(await rows('SELECT COUNT(DISTINCT sources.kind) AS kinds FROM items JOIN sources ON sources.id = items.source_id WHERE items.story_id = ?', SAMPLE.allSourcesStoryId))
    .toEqual([{ kinds: 6 }]);
  expect(await count('SELECT COUNT(*) AS n FROM items WHERE tracked_only = 1 AND story_id = ?', SAMPLE.trackedRepoStoryId)).toBe(1);
  expect(await rows(`SELECT COUNT(*) AS n, COUNT(DISTINCT sources.publisher) AS publishers FROM items JOIN sources ON sources.id = items.source_id
    WHERE items.story_id = ? AND sources.kind = 'rss'`, SAMPLE.samePublisherStoryId)).toEqual([{ n: 2, publishers: 1 }]);
  expect(await rows('SELECT story_id, title, excerpt, removed_at IS NOT NULL AS removed FROM items WHERE removed_at IS NOT NULL'))
    .toEqual([{ story_id: SAMPLE.manyBumpsStoryId, title: '', excerpt: null, removed: 1 }]);
  expect(await count('SELECT COUNT(*) AS n FROM items WHERE url IS NULL AND removed_at IS NULL AND story_id = ?', SAMPLE.linksOnlyStoryId)).toBe(1);
  expect(await rows('SELECT story_id, canonical_url FROM items WHERE url = ?', 'javascript:alert(1)')).toEqual([{ story_id: SAMPLE.htmlStoryId, canonical_url: null }]);
});

it('keeps markup in a Headline and an Item title', async () => {
  const markup = '%<script>alert(1)</script> & "quotes"%';
  expect(await count('SELECT COUNT(*) AS n FROM stories WHERE id = ? AND headline LIKE ?', SAMPLE.htmlStoryId, markup)).toBe(1);
  expect(await count('SELECT COUNT(*) AS n FROM items WHERE story_id = ? AND title LIKE ?', SAMPLE.htmlStoryId, markup)).toBeGreaterThan(0);
});

it('has a Story with 40 Bumps over several days', async () => {
  const first = (await rows<{ n: number; days: number }>('SELECT COUNT(*) AS n, COUNT(DISTINCT at / 86400000) AS days FROM bumps WHERE story_id = ?', SAMPLE.manyBumpsStoryId))[0]!;
  expect(first.n).toBe(40);
  expect(first.days).toBeGreaterThanOrEqual(3);
});

it('has two active Published Stories about one event, ready to Merge', async () => {
  const [left, right] = SAMPLE.mergeCandidates;
  expect(await rows(`SELECT id FROM stories WHERE id IN (?, ?) AND ${visible} AND state = 'active' ORDER BY id`, left, right)).toEqual([{ id: left }, { id: right }]);
});

it('has completed runs and none with an unexpired lease', async () => {
  expect(await rows('SELECT COUNT(*) AS completed FROM runs WHERE status = ?', 'completed')).toEqual([{ completed: data.runs.length }]);
  expect(await count('SELECT COUNT(*) AS n FROM runs WHERE lease_until > ?', NOW)).toBe(0);
});

it('uses the exported sentences as every excerpt and as the title of every X Item', async () => {
  expect(await count("SELECT COUNT(*) AS n FROM items WHERE excerpt IS NOT NULL AND excerpt != ?", SAMPLE.excerpt)).toBe(0);
  expect(await count("SELECT COUNT(*) AS n FROM items WHERE excerpt = ?", SAMPLE.excerpt)).toBeGreaterThan(0);
  expect(await count("SELECT COUNT(*) AS n FROM items WHERE source_id = 'x' AND title != ?", SAMPLE.xTitle)).toBe(0);
  expect(await count("SELECT COUNT(*) AS n FROM items WHERE source_id = 'x'")).toBeGreaterThan(0);
});

it('gives some sample Stories a passing or failing verdict_score and leaves others unchecked', async () => {
  expect(await count('SELECT COUNT(*) AS n FROM stories WHERE verdict_score >= 50')).toBeGreaterThan(0);
  expect(await count('SELECT COUNT(*) AS n FROM stories WHERE verdict_score < 50')).toBeGreaterThan(0);
  expect(await count('SELECT COUNT(*) AS n FROM stories WHERE verdict_score IS NULL')).toBeGreaterThan(0);
});
