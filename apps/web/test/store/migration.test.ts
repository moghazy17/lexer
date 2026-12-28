import { env } from 'cloudflare:workers';
import { beforeAll, expect, it } from 'vitest';
import settings from '../../../pipeline/seed/settings.json';
import { configFromSettings } from '../../../pipeline/src/domain/config.js';

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'Hacker News')"),
    env.DB.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('item', 'hn', '1', 'Story', 1)"),
    env.DB.prepare(`
      INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at, topic)
      VALUES ('story', 'item', 1, 1, 'Security'), ('survivor', 'item', 1, 1, 'Security')
    `),
  ]);
});

it('migrated stories table accepts Topic Security', async () => {
  await expect(env.DB.prepare("SELECT topic FROM stories WHERE id = 'story'").first())
    .resolves.toEqual({ topic: 'Security' });
});

it.each([
  {
    list: 'Hot feed',
    predicate: "AND (state = 'active' OR pinned = 1)",
    order: 'pinned DESC, hot_score DESC, published_at DESC, id',
    index: 'stories_hot_feed_idx',
  },
  {
    list: 'Latest',
    predicate: '',
    order: 'published_at DESC, id',
    index: 'stories_latest_idx',
  },
])('$list uses $index without sorting, with or without a Topic', async ({ predicate, order, index }) => {
  for (const topic of [undefined, 'Security']) {
    const query = env.DB.prepare(`
      EXPLAIN QUERY PLAN
      SELECT id, headline, topic, published_at, hot_score, pinned FROM stories
      WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL
        ${predicate} ${topic ? 'AND topic = ?' : ''}
      ORDER BY ${order}
      LIMIT 31
    `);
    const { results } = await (topic ? query.bind(topic) : query).all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail).join('\n');
    expect(plan).toContain(`USING INDEX ${index}`);
    expect(plan).not.toContain('TEMP B-TREE');
  }
});

const insertAction = `
  INSERT INTO admin_actions (id, at, action, story_id, survivor_id, moved_items)
  VALUES (?, 1, ?, 'story', ?, ?)
`;

it.each([
  ['unknown action', 'bump', null, null],
  ['Merge without a survivor', 'merge', null, '["item"]'],
  ['Merge without moved Items', 'merge', 'survivor', null],
  ['Pin with a survivor', 'pin', 'survivor', null],
  ['Hide with moved Items', 'hide', null, '["item"]'],
  ['Merge with malformed JSON', 'merge', 'survivor', '['],
  ['Merge with a JSON object', 'merge', 'survivor', '{}'],
] as const)('refuses %s', async (_scenario, action, survivor, movedItems) => {
  await expect(env.DB.prepare(insertAction).bind('action', action, survivor, movedItems).run())
    .rejects.toThrow('CHECK constraint failed');
});

it('records a Merge with moved Items and a Pin without Merge fields', async () => {
  await env.DB.batch([
    env.DB.prepare(insertAction).bind('merge', 'merge', 'survivor', '["item"]'),
    env.DB.prepare(insertAction).bind('pin', 'pin', null, null),
  ]);
  const { results } = await env.DB.prepare(
    'SELECT action, survivor_id, moved_items FROM admin_actions ORDER BY id',
  ).all();
  expect(results).toEqual([
    { action: 'merge', survivor_id: 'survivor', moved_items: '["item"]' },
    { action: 'pin', survivor_id: null, moved_items: null },
  ]);
});

it('seeds the Hot level in epoch milliseconds and keeps an existing setting', async () => {
  const migration = env.TEST_MIGRATIONS.find(({ name }) => name === '0010_web_feed.sql');
  const seed = migration?.queries.find((query) => query.includes("'hot.badge'"));
  if (!seed) throw new Error('Missing hot.badge seed statement');

  const setting = env.DB.prepare("SELECT value, updated_at FROM settings WHERE key = 'hot.badge'");
  await expect(setting.first()).resolves.toMatchObject({ value: '2' });

  await env.DB.prepare("DELETE FROM settings WHERE key = 'hot.badge'").run();
  const before = Date.now();
  await env.DB.prepare(seed).run();
  const inserted = await setting.first<{ value: string; updated_at: number }>();
  expect(inserted?.value).toBe('2');
  expect(inserted?.updated_at).toBeGreaterThanOrEqual(before - 1000);
  expect(inserted?.updated_at).toBeLessThanOrEqual(Date.now() + 1000);

  await env.DB.prepare("UPDATE settings SET value = '3', updated_at = 1 WHERE key = 'hot.badge'").run();
  await env.DB.prepare(seed).run();
  await expect(setting.first()).resolves.toEqual({ value: '3', updated_at: 1 });
});

it('accepts the pipeline seed settings alongside the migrated Hot level', async () => {
  const { results: hotLevel } = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key = 'hot.badge'",
  ).all<{ key: string; value: string }>();
  expect(hotLevel).toHaveLength(1);
  const seed = Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) }));
  const { version: seedVersion, ...seedConfig } = configFromSettings(seed);
  const { version, ...config } = configFromSettings([...seed, ...hotLevel]);
  expect(config).toEqual(seedConfig);
  expect(version).not.toBe(seedVersion);
});
