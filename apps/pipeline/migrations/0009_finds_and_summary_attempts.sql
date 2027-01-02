ALTER TABLE stories ADD COLUMN verdict_kind TEXT CHECK (verdict_kind IN ('find', 'news', 'neither'));
ALTER TABLE stories ADD COLUMN verdict_unsafe INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN safety_signs INTEGER;
ALTER TABLE stories ADD COLUMN safety_at INTEGER;
ALTER TABLE stories ADD COLUMN selected_at INTEGER;
ALTER TABLE stories ADD COLUMN selected_as TEXT CHECK (selected_as IN ('find', 'news', 'pin'));
ALTER TABLE stories ADD COLUMN summary_fallback_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN summary_failure_version TEXT;
ALTER TABLE stories ADD COLUMN summary_failure_sources TEXT NOT NULL DEFAULT '[]';

-- SQLite cannot alter the CHECK on alert kinds in place.
CREATE TABLE alerts_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (
    'source_failing', 'source_recovered', 'pipeline_stalled', 'pipeline_recovered', 'cap_reached',
    'run_failed', 'paid_source_empty', 'relevance_unavailable', 'relevance_recovered', 'repo_unsafe'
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
