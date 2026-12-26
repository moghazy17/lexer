-- Extend alerts.kind for run_failed and paid_source_empty. SQLite cannot ALTER a CHECK.
CREATE TABLE alerts_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (
    'source_failing', 'source_recovered', 'pipeline_stalled', 'pipeline_recovered', 'cap_reached',
    'run_failed', 'paid_source_empty'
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
