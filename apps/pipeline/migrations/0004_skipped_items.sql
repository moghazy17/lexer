-- An Item still unassigned after the 72h match window is stale news: it is skipped, never grouped
-- into a Story, so an outage cannot later surface old Items as new Stories.
ALTER TABLE items ADD COLUMN skipped_at INTEGER;
CREATE INDEX items_unassigned_idx ON items (first_seen_at) WHERE story_id IS NULL AND removed_at IS NULL AND skipped_at IS NULL;
