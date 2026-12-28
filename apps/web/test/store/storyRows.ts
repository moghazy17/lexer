import type { Topic } from '@lexer/shared';

export interface SourceRow {
  id: string;
  kind?: 'hn' | 'hf_models' | 'hf_papers' | 'rss' | 'x' | 'github';
  name?: string;
  publisher?: string | null;
}

export interface StoryRow {
  id: string;
  headline?: string | null;
  summary?: string | null;
  topic?: Topic | null;
  state?: 'active' | 'closed';
  hotScore?: number;
  pinned?: 0 | 1;
  hidden?: 0 | 1;
  publishedAt?: number | null;
  lastActivityAt?: number;
  mergedInto?: string | null;
}

export interface ItemRow {
  id: string;
  storyId: string;
  sourceId: string;
  removedAt?: number | null;
  trackedOnly?: 0 | 1;
}

export async function resetReaderTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare('UPDATE items SET story_id = NULL'),
    db.prepare('DELETE FROM stories'),
    db.prepare('DELETE FROM items'),
    db.prepare('DELETE FROM sources'),
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('hot.badge', '2', 1)
      ON CONFLICT (key) DO UPDATE SET value = '2'
    `),
  ]);
}

export async function putSource(db: D1Database, source: SourceRow): Promise<void> {
  await db.prepare('INSERT INTO sources (id, kind, name, publisher) VALUES (?, ?, ?, ?)')
    .bind(source.id, source.kind ?? 'rss', source.name ?? source.id, source.publisher ?? null)
    .run();
}

export async function putStory(db: D1Database, story: StoryRow): Promise<void> {
  const anchorId = `${story.id}-anchor`;
  const publishedAt = story.publishedAt === undefined ? 1_000 : story.publishedAt;
  const lastActivityAt = story.lastActivityAt ?? publishedAt ?? 1_000;
  await db.batch([
    db.prepare(`
      INSERT INTO items (id, source_id, source_key, title, excerpt, first_seen_at)
      VALUES (?, 'hn', ?, 'Anchor', 'secret excerpt', ?)
    `).bind(anchorId, anchorId, lastActivityAt),
    db.prepare(`
      INSERT INTO stories (
        id, state, created_at, anchor_item_id, last_activity_at, hot_score,
        published_at, pinned, hidden, merged_into, headline, summary, topic
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      story.id,
      story.state ?? 'active',
      lastActivityAt,
      anchorId,
      lastActivityAt,
      story.hotScore ?? 1,
      publishedAt,
      story.pinned ?? 0,
      story.hidden ?? 0,
      story.mergedInto ?? null,
      story.headline === undefined ? `Headline ${story.id}` : story.headline,
      story.summary === undefined ? `Summary ${story.id}` : story.summary,
      story.topic === undefined ? 'Models' : story.topic,
    ),
    db.prepare('UPDATE items SET story_id = ? WHERE id = ?').bind(story.id, anchorId),
  ]);
}

export async function putItem(db: D1Database, item: ItemRow): Promise<void> {
  await db.prepare(`
    INSERT INTO items (id, source_id, source_key, title, excerpt, first_seen_at, story_id, removed_at, tracked_only)
    VALUES (?, ?, ?, 'Item title', 'secret excerpt', 1, ?, ?, ?)
  `).bind(
    item.id,
    item.sourceId,
    item.id,
    item.storyId,
    item.removedAt ?? null,
    item.trackedOnly ?? 0,
  ).run();
}
