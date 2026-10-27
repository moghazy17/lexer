-- Tracking stars is not independent GitHub discovery (FR-014).
ALTER TABLE items ADD COLUMN tracked_only INTEGER NOT NULL DEFAULT 0 CHECK (tracked_only IN (0, 1));

-- Earlier runs did not record how GitHub Items were discovered. Only a future
-- Search result can establish independent discovery; keep their activity meanwhile.
UPDATE items SET tracked_only = 1 WHERE source_id IN (SELECT id FROM sources WHERE kind = 'github');

-- Operational state must not enter the settings snapshot or its Config version.
CREATE TABLE watchdog_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  first_tick_at INTEGER NOT NULL
);
