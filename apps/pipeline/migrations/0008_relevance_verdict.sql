ALTER TABLE stories ADD COLUMN verdict_score INTEGER CHECK (verdict_score BETWEEN 0 AND 100);
ALTER TABLE stories ADD COLUMN verdict_score_version TEXT;
ALTER TABLE stories ADD COLUMN verdict_version TEXT;
ALTER TABLE stories ADD COLUMN verdict_at INTEGER;
ALTER TABLE stories ADD COLUMN verdict_stale INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN verdict_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN published_by TEXT CHECK (published_by IN ('haiku', 'free', 'pin'));

-- SQLite cannot alter the CHECK on alert kinds in place.
CREATE TABLE alerts_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (
    'source_failing', 'source_recovered', 'pipeline_stalled', 'pipeline_recovered', 'cap_reached',
    'run_failed', 'paid_source_empty', 'relevance_unavailable', 'relevance_recovered'
  )),
  subject TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  resolved_at INTEGER,
  sent_at INTEGER,
  payload TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO alerts_new (id, kind, subject, opened_at, resolved_at, sent_at, payload)
SELECT id, kind, subject, opened_at, resolved_at, sent_at, payload FROM alerts;
DROP TABLE alerts;
ALTER TABLE alerts_new RENAME TO alerts;
CREATE UNIQUE INDEX alerts_open_idx ON alerts (kind, subject) WHERE resolved_at IS NULL;
