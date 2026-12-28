CREATE TABLE admin_actions (
  id TEXT PRIMARY KEY NOT NULL,
  at INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('pin', 'unpin', 'hide', 'unhide', 'merge')),
  story_id TEXT NOT NULL REFERENCES stories (id),
  survivor_id TEXT REFERENCES stories (id),
  moved_items TEXT,
  CHECK ((action = 'merge') = (survivor_id IS NOT NULL)),
  CHECK ((action = 'merge') = (moved_items IS NOT NULL)),
  CHECK (CASE
    WHEN moved_items IS NULL THEN 1
    WHEN json_valid(moved_items) THEN json_type(moved_items) = 'array'
    ELSE 0
  END)
);

INSERT INTO settings (key, value, updated_at)
VALUES ('hot.badge', '2', CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER))
ON CONFLICT (key) DO NOTHING;

CREATE INDEX stories_latest_idx ON stories (published_at DESC, id)
WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL;

CREATE INDEX stories_hot_feed_idx ON stories (pinned DESC, hot_score DESC, published_at DESC, id)
WHERE published_at IS NOT NULL AND hidden = 0 AND merged_into IS NULL AND headline IS NOT NULL
  AND (state = 'active' OR pinned = 1);
