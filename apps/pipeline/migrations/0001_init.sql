-- Pipeline core schema. Times are epoch milliseconds (UTC). See specs/001-pipeline-core/data-model.md.

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('hn', 'hf_models', 'hf_papers', 'rss', 'x', 'github')),
  name TEXT NOT NULL,
  publisher TEXT,
  url TEXT,
  etag TEXT,
  last_modified TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  alert_open INTEGER NOT NULL DEFAULT 0 CHECK (alert_open IN (0, 1)),
  last_error TEXT,
  last_success_at INTEGER
);

CREATE TABLE watchlist (
  handle TEXT PRIMARY KEY,
  x_user_id TEXT,
  since_id TEXT,
  added_at INTEGER NOT NULL
);

CREATE TABLE relevance_references (
  id TEXT PRIMARY KEY,
  polarity TEXT NOT NULL CHECK (polarity IN ('positive', 'negative')),
  "group" TEXT NOT NULL,
  text TEXT NOT NULL,
  vector BLOB,
  model_version TEXT
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  scheduled_for INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  lease_until INTEGER NOT NULL,
  stage TEXT CHECK (stage IN ('fetched', 'embedded', 'matched', 'scored', 'maintained', 'summarized', 'alerted')),
  config_version TEXT NOT NULL,
  stats TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources (id),
  source_key TEXT NOT NULL,
  url TEXT,
  canonical_url TEXT,
  repo TEXT,
  hf_model TEXT,
  -- Cleared to '' when the Item is removed at its Source.
  title TEXT NOT NULL CHECK (length(title) <= 300),
  excerpt TEXT CHECK (excerpt IS NULL OR length(excerpt) <= 1000),
  author TEXT,
  published_at INTEGER,
  first_seen_at INTEGER NOT NULL,
  backfill INTEGER NOT NULL DEFAULT 0 CHECK (backfill IN (0, 1)),
  story_id TEXT REFERENCES stories (id),
  embed_attempts INTEGER NOT NULL DEFAULT 0,
  removed_at INTEGER,
  text_cleared_at INTEGER,
  UNIQUE (source_id, source_key)
);
CREATE INDEX items_canonical_url_idx ON items (canonical_url);
CREATE INDEX items_repo_idx ON items (repo);
CREATE INDEX items_hf_model_idx ON items (hf_model);
CREATE INDEX items_story_id_idx ON items (story_id);

CREATE TABLE observations (
  item_id TEXT NOT NULL REFERENCES items (id),
  run_id TEXT NOT NULL REFERENCES runs (id),
  observed_at INTEGER NOT NULL,
  activity REAL NOT NULL,
  raw TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (item_id, run_id)
);

CREATE TABLE star_snapshots (
  repo TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs (id),
  observed_at INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  PRIMARY KEY (repo, run_id)
);

CREATE TABLE item_embeddings (
  item_id TEXT PRIMARY KEY REFERENCES items (id),
  model_version TEXT NOT NULL,
  recipe_version TEXT NOT NULL,
  vector BLOB NOT NULL,
  rel_pos REAL,
  rel_neg REAL,
  rel_version TEXT
);

CREATE TABLE stories (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'closed')),
  created_at INTEGER NOT NULL,
  anchor_item_id TEXT NOT NULL REFERENCES items (id),
  previous_story_id TEXT REFERENCES stories (id),
  last_activity_at INTEGER NOT NULL,
  closed_at INTEGER,
  hot_score REAL NOT NULL DEFAULT 0,
  hot_breakdown TEXT NOT NULL DEFAULT '{}',
  relevant INTEGER NOT NULL DEFAULT 0 CHECK (relevant IN (0, 1)),
  relevance_score REAL NOT NULL DEFAULT 0,
  published_at INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  merged_into TEXT REFERENCES stories (id),
  headline TEXT,
  summary TEXT,
  topic TEXT CHECK (topic IN ('Models', 'Tools', 'Repos', 'Industry')),
  key_names TEXT,
  summary_mode TEXT NOT NULL DEFAULT 'none' CHECK (summary_mode IN ('none', 'haiku', 'fallback', 'links_only')),
  summary_sources TEXT NOT NULL DEFAULT '[]',
  summarized_at INTEGER,
  summary_failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX stories_state_idx ON stories (state);
CREATE INDEX stories_published_at_idx ON stories (published_at);

CREATE TABLE story_keys (
  kind TEXT NOT NULL CHECK (kind IN ('url', 'repo', 'model')),
  key TEXT NOT NULL,
  story_id TEXT NOT NULL REFERENCES stories (id),
  PRIMARY KEY (kind, key, story_id)
);

CREATE TABLE bumps (
  story_id TEXT NOT NULL REFERENCES stories (id),
  run_id TEXT NOT NULL REFERENCES runs (id),
  at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('new_item', 'activity')),
  sources TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (story_id, run_id)
);

CREATE TABLE baselines (
  norm_key TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs (id),
  median REAL NOT NULL,
  mad REAL NOT NULL,
  n INTEGER NOT NULL,
  fitted_at INTEGER NOT NULL,
  PRIMARY KEY (norm_key, run_id)
);

CREATE TABLE run_sources (
  run_id TEXT NOT NULL REFERENCES runs (id),
  source_id TEXT NOT NULL REFERENCES sources (id),
  status TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'skipped_cap')),
  fetched INTEGER NOT NULL DEFAULT 0,
  new_items INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  PRIMARY KEY (run_id, source_id)
);

CREATE TABLE spend (
  period TEXT NOT NULL,
  service TEXT NOT NULL CHECK (service IN ('haiku', 'x', 'workers_ai')),
  spent REAL NOT NULL DEFAULT 0,
  cap REAL NOT NULL,
  cap_alerted INTEGER NOT NULL DEFAULT 0 CHECK (cap_alerted IN (0, 1)),
  PRIMARY KEY (period, service)
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('source_failing', 'source_recovered', 'pipeline_stalled', 'pipeline_recovered', 'cap_reached')),
  subject TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  resolved_at INTEGER,
  sent_at INTEGER
);
-- One open alert per (kind, subject): the dedupe rule.
CREATE UNIQUE INDEX alerts_open_idx ON alerts (kind, subject) WHERE resolved_at IS NULL;
