import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';

it('migrated stories table accepts topic Security', async () => {
  await env.DB.prepare("INSERT INTO sources (id, kind, name) VALUES ('hn', 'hn', 'Hacker News')").run();
  await env.DB.prepare("INSERT INTO items (id, source_id, source_key, title, first_seen_at) VALUES ('item', 'hn', '1', 'Story', 1)").run();
  await env.DB.prepare("INSERT INTO stories (id, anchor_item_id, created_at, last_activity_at, topic) VALUES ('story', 'item', 1, 1, 'Security')").run();

  await expect(env.DB.prepare("SELECT topic FROM stories WHERE id = 'story'").first()).resolves.toEqual({ topic: 'Security' });
});
