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
  previousStoryId?: string | null;
  relevant?: 0 | 1;
  relevanceScore?: number;
  verdictScore?: number | null;
  anchorTitle?: string;
}

export interface ItemRow {
  id: string;
  storyId: string;
  sourceId: string;
  title?: string;
  url?: string | null;
  sourceKey?: string;
  author?: string | null;
  firstSeenAt?: number;
  removedAt?: number | null;
  trackedOnly?: 0 | 1;
}

export interface BumpRow {
  storyId: string;
  runId: string;
  at: number;
  reason?: 'new_item' | 'activity';
  sources?: readonly string[];
}

export interface RunRow {
  id: string;
  status?: 'running' | 'completed' | 'failed';
  leaseUntil: number;
}

export async function resetReaderTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare('UPDATE items SET story_id = NULL'),
    db.prepare('DELETE FROM bumps'),
    db.prepare('UPDATE stories SET previous_story_id = NULL, merged_into = NULL'),
    db.prepare('DELETE FROM stories'),
    db.prepare('DELETE FROM items'),
    db.prepare('DELETE FROM sources'),
    db.prepare('DELETE FROM runs'),
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('hot.badge', '2', 1)
      ON CONFLICT (key) DO UPDATE SET value = '2'
    `),
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('relevance.pass_mark', '50', 1)
      ON CONFLICT (key) DO UPDATE SET value = '50'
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
      VALUES (?, 'hn', ?, ?, 'secret excerpt', ?)
    `).bind(anchorId, anchorId, story.anchorTitle ?? 'Anchor', lastActivityAt),
    db.prepare(`
      INSERT INTO stories (
        id, state, created_at, anchor_item_id, previous_story_id, last_activity_at, hot_score,
        published_at, pinned, hidden, merged_into, headline, summary, topic,
        relevant, relevance_score, verdict_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      story.id,
      story.state ?? 'active',
      lastActivityAt,
      anchorId,
      story.previousStoryId ?? null,
      lastActivityAt,
      story.hotScore ?? 1,
      publishedAt,
      story.pinned ?? 0,
      story.hidden ?? 0,
      story.mergedInto ?? null,
      story.headline === undefined ? `Headline ${story.id}` : story.headline,
      story.summary === undefined ? `Summary ${story.id}` : story.summary,
      story.topic === undefined ? 'Models' : story.topic,
      story.relevant ?? 0,
      story.relevanceScore ?? 0,
      story.verdictScore ?? null,
    ),
    db.prepare('UPDATE items SET story_id = ? WHERE id = ?').bind(story.id, anchorId),
  ]);
}

export async function putItem(db: D1Database, item: ItemRow): Promise<void> {
  await db.prepare(`
    INSERT INTO items (id, source_id, source_key, title, url, excerpt, author, first_seen_at, story_id, removed_at, tracked_only)
    VALUES (?, ?, ?, ?, ?, 'secret excerpt', ?, ?, ?, ?, ?)
  `).bind(
    item.id,
    item.sourceId,
    item.sourceKey ?? item.id,
    item.title ?? 'Item title',
    item.url === undefined ? null : item.url,
    item.author === undefined ? null : item.author,
    item.firstSeenAt ?? 1,
    item.storyId,
    item.removedAt ?? null,
    item.trackedOnly ?? 0,
  ).run();
}

export async function putBump(db: D1Database, bump: BumpRow): Promise<void> {
  await db.batch([
    db.prepare(`
      INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version)
      VALUES (?, 1, 1, 'completed', 1, 'test')
      ON CONFLICT (id) DO NOTHING
    `).bind(bump.runId),
    db.prepare(`
      INSERT INTO bumps (story_id, run_id, at, reason, sources)
      VALUES (?, ?, ?, ?, ?)
    `).bind(
      bump.storyId,
      bump.runId,
      bump.at,
      bump.reason ?? 'new_item',
      JSON.stringify(bump.sources ?? []),
    ),
  ]);
}

export async function putRun(db: D1Database, run: RunRow): Promise<void> {
  await db.prepare(`
    INSERT INTO runs (id, scheduled_for, started_at, status, lease_until, config_version)
    VALUES (?, 1, 1, ?, ?, 'test')
  `).bind(run.id, run.status ?? 'running', run.leaseUntil).run();
}
