# Data Model: Pipeline core

All tables live in the single D1 database shared later with `web` (Feature 2 reads Stories; it writes only the Admin columns marked **Admin**). Times are epoch milliseconds (UTC). Ids are text (ULID) unless noted. Spec references in brackets.

## Configuration

### `settings`
Tunables that change without a code change [FR-004, FR-005, FR-019, FR-002a].

| Column | Type | Notes |
|---|---|---|
| key | TEXT PK | e.g. `publish.bar`, `hot.tau_hours`, `hot.rss_contribution`, `hot.cap`, `hot.map_knots`, `match.t_match`, `match.t_anchor`, `relevance.threshold`, `relevance.pass_mark` (1 since 0009), `relevance.news_mark` (60), `publish.live` (0), `publish.finds_per_day` (20), `publish.finds_per_source` (12), `publish.papers_per_day` (2), `publish.find_mark` (55), `publish.news_per_day` (3), `safety.*`, `relevance.max_checks_per_run` (40), `summary.private_total` (0), `hn.min_points`, `budget.haiku_usd`, `budget.x_usd` |
| value | TEXT | JSON |
| updated_at | INTEGER | |

A run reads all settings once into a frozen `Config` and stores its hash as `runs.config_version` (repeat-safety, FR-037).

`hot.defaults` holds `{ median, mad }` in log1p(activity/hour) units per normalization key (`hn`, `hf-models`, `hf-papers`, `github`, `x`). An `x:<handle>` entry overrides the X default. Seed medians are 1.15, 0.69, 0.29, 0.56 and 0.51 respectively, rounded from fixture activity totals divided by a twelve-hour reference age; MAD starts at 0.5 for each, an initial spread pending launch calibration (research R3).

### `sources`
One row per Source. Each lab RSS feed is a row; the X Watchlist is one row [Key Entities].

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | `hn`, `hf-models`, `hf-papers`, `x`, `github`, `rss:<slug>` |
| kind | TEXT | `hn` \| `hf_models` \| `hf_papers` \| `rss` \| `x` \| `github` |
| name | TEXT | display name |
| publisher | TEXT NULL | RSS only; RSS Sources sharing a publisher count once [FR-015b] |
| url | TEXT NULL | RSS feed URL |
| etag | TEXT NULL | RSS: last `ETag`, for conditional requests [FR-003] |
| last_modified | TEXT NULL | RSS: last `Last-Modified` [FR-003] |
| enabled | INTEGER | 0/1 |
| consecutive_failures | INTEGER | [FR-034] |
| alert_open | INTEGER | 1 after the 3rd-failure alert, until recovery [FR-035] |
| last_error | TEXT NULL | |
| last_success_at | INTEGER NULL | |

### `watchlist`
The X Watchlist [FR-004]. `handle TEXT PK`, `x_user_id TEXT NULL` (resolved once), `since_id TEXT NULL` (newest post read), `added_at INTEGER`. Each account is also a normalization key for the X baseline.

### `relevance_references`
Reference examples for the Relevance check [FR-018a]. `id`, `polarity` (`positive`\|`negative`), `group` (e.g. `models`, `politics`), `text`, `vector BLOB`, `model_version`. A change to the set bumps `relevance.version` in settings.

## Ingest

### `items`
One row per Item [FR-007].

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| source_id | TEXT FK sources | |
| source_key | TEXT | Source-specific identity (HN id, X post id, repo full name, HF model id, paper id, RSS guid) |
| url | TEXT NULL | as given |
| canonical_url | TEXT NULL | tracking params and trivial differences removed [FR-010] |
| repo | TEXT NULL | `owner/name` if the Item is or links a GitHub repo |
| hf_model | TEXT NULL | `org/model` if the Item is or links an HF model |
| title | TEXT | |
| excerpt | TEXT NULL | max ~1,000 chars; never full article text [FR-024] |
| author | TEXT NULL | X account handle, X Items only; never stored for other Sources [FR-007a] |
| published_at | INTEGER NULL | as reported by the Source |
| first_seen_at | INTEGER | |
| backfill | INTEGER | 1 if `first_seen_at − published_at > 72h` [FR-008a] |
| story_id | TEXT FK stories NULL | null between ingest and matching, or while waiting for an embedding [FR-011a] |
| embed_attempts | INTEGER | runs that failed to embed this Item; at 3 it starts its own Story [FR-011a] |
| removed_at | INTEGER NULL | set when the Source reports it deleted or removed; title/excerpt cleared, no Hot score [FR-007b] |
| text_cleared_at | INTEGER NULL | X Items: text cleared 30 days after their Story closes [FR-007b] |
| tracked_only | INTEGER | 1 for GitHub Items discovered only through repo tracking; stars still contribute activity, but the Item adds no distinct Source. A Search result permanently sets it to 0 [FR-014]. Migration 0003 treats earlier GitHub Items as tracking-only until Search establishes their provenance. |

UNIQUE(`source_id`, `source_key`). Index on `canonical_url`, `repo`, `hf_model`, `story_id`. `title` and `excerpt` are capped (title 300, excerpt 1,000 characters) [FR-007a].

A paper recheck may fill a missing `repo` identity and its Story key, including for Items stored before paper repo hints were persisted. First-seen text is preserved.

### `observations`
Activity readings [FR-007, FR-008]. PK(`item_id`, `run_id`).

| Column | Type | Notes |
|---|---|---|
| item_id | TEXT FK | |
| run_id | TEXT FK runs | |
| observed_at | INTEGER | |
| activity | REAL | the Source's single activity number (HN: points + 2×comments; HF: likes or upvotes; X: likes + 2×reposts; GitHub: stars; RSS: 0) |
| raw | TEXT | JSON of numeric activity fields only (no text, no user fields) [FR-007a] |

X Items get exactly one row (read once) [FR-008].

### `star_snapshots`
[FR-006] PK(`repo`, `run_id`): `repo TEXT`, `run_id TEXT`, `observed_at INTEGER`, `stars INTEGER`. GitHub velocity = Δstars / Δhours between consecutive snapshots of a repo.

### `item_embeddings`
[FR-011, FR-018a] PK `item_id`.

| Column | Type | Notes |
|---|---|---|
| item_id | TEXT FK | |
| model_version | TEXT | e.g. `bge-m3@1` |
| recipe_version | TEXT | embedded text = title + "\n" + first 500 chars of excerpt; versioned |
| vector | BLOB | 1024 × float32, L2-normalized (4 KiB) |
| rel_pos | REAL | max similarity to positive references (cached per `relevance.version`) |
| rel_neg | REAL | max similarity to negative references |
| rel_version | TEXT | |

Only vectors with matching `model_version`/`recipe_version` are ever compared.

## Stories

### `stories`

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| state | TEXT | `active` \| `closed` [FR-028] |
| created_at | INTEGER | |
| anchor_item_id | TEXT FK items | founding Item; fixed for life (anchored matching, ADR-0007) |
| previous_story_id | TEXT NULL FK | closed Story this one replaces [FR-013] |
| last_activity_at | INTEGER | |
| closed_at | INTEGER NULL | |
| hot_score | REAL | latest |
| hot_breakdown | TEXT | JSON per-Source contributions (explainability) |
| relevant | INTEGER | latest free check result |
| relevance_score | REAL | free check score; with `relevant`, always the free check's result [FR-018i] |
| verdict_kind | TEXT NULL | `find` \| `news` \| `neither` [FR-018k] (0009) |
| verdict_unsafe | INTEGER | 1 when Haiku flags the Story as unsafe [FR-018n] (0009) |
| safety_signs | INTEGER NULL | how many signs a GitHub repo shows; 2 or more fails. A download password or advice to turn off security software is stored as 9 (0009) |
| safety_at | INTEGER NULL | time of the last Safety check (0009) |
| selected_at | INTEGER NULL | time the Story was selected; Published too if Lexer is live [FR-018r] (0009) |
| selected_as | TEXT NULL | `find` \| `news` \| `pin`: why it was selected; the daily limits count by it (0009) |
| verdict_score | INTEGER NULL | Haiku's score, 0–100; 0 for `neither` [FR-018e] |
| verdict_version | TEXT NULL | hash of the check's prompt, model and options that gave the last answer |
| verdict_score_version | TEXT NULL | version that gave `verdict_score`; differs from `verdict_version` after an unusable answer to new wording |
| verdict_at | INTEGER NULL | time of the last answer, usable or not |
| verdict_stale | INTEGER | 1 when an Item joined since the last answer; only matters after a failed verdict |
| verdict_failures | INTEGER | refused or unusable answers for this version [FR-018g] |
| published_by | TEXT NULL | `haiku` \| `free` \| `pin`: what let the Story be Published [FR-018h] |
| published_at | INTEGER NULL | set once, never cleared [FR-017] |
| pinned | INTEGER | **Admin** |
| hidden | INTEGER | **Admin** |
| merged_into | TEXT NULL FK | **Admin** (Merge); a merged Story is treated as closed for matching and its Items' later matches go to the survivor |
| headline | TEXT NULL | never null on a Story Published since migration 0009 [FR-022a]; an unpublished Story has one only from a Private summary |
| summary | TEXT NULL | 2 sentences; 2 or 3 for a Find [FR-022e] |
| topic | TEXT NULL | `Models` \| `Tools` \| `Repos` \| `Security` \| `Industry` |
| key_names | TEXT NULL | JSON array of strings |
| summary_mode | TEXT | `none` \| `haiku` \| `fallback` \| `links_only` |
| summary_sources | TEXT | JSON array of Source ids (publisher-deduped) present at last summary [FR-023] |
| summarized_at | INTEGER NULL | time of the last summary attempt (written, links-only or rejected); a resumed run skips Stories attempted since its start [FR-037] |
| summary_failures | INTEGER | unusable answers from Haiku since the last reset [FR-025a] |
| summary_fallback_failures | INTEGER | the same for the fallback model; default 0 (migration 0009) |
| summary_failure_version | TEXT NULL | version of the summary request the counts belong to (0009) |
| summary_failure_sources | TEXT | JSON array of Sources present at the first counted failure; 2 or more new ones reset the counts; default `[]` (0009) |

**State transitions**

```
             first Item
   (none) ───────────────▶ active ──7 days no activity──▶ closed
                              │                              │
                              │ Admin Merge                  │ new matching Item
                              ▼                              ▼
                         merged (closed)            new Story (previous_story_id → old)

 Published flag (orthogonal):  unpublished ──[live ∧ safe ∧ ¬hidden ∧ (pinned ∨ Find within the day's limit ∨ Big news ≥ bar within the day's limit)]──▶ published (sticky)

 summary_mode:  none ─Private summary─▶ haiku (still unpublished) [FR-022c]
                none ─publish─▶ haiku | fallback | links_only
                fallback/links_only ─budget back ∧ active─▶ haiku
                haiku ─≥2 new Sources since summary_sources─▶ haiku (rewritten)
```

### `story_keys`
Exact-identity index for active Stories [FR-010]. PK(`kind`, `key`, `story_id`): `kind` (`url`\|`repo`\|`model`), `key`, `story_id`. Lookups filter to `state = 'active'`.

Closed Stories retain their keys indefinitely for recurrence back-links [FR-013]. Old closed Stories matching an arrival's keys are loaded without their Items or embeddings.

### `bumps`
Bump timeline [FR-027]. PK(`story_id`, `run_id`): `at`, `reason` (`new_item` \| `activity`), `sources` JSON. One Bump per Story per run at most, which also makes repeats safe.

### `baselines`
Normal level per normalization key [FR-015]. PK(`norm_key`, `run_id`): `norm_key` (`hn`, `hf-models`, `hf-papers`, `github`, `x:<handle>`), `median`, `mad`, `n`, `fitted_at`. Window `[now−15d, now−24h)`, each run shrunk toward the per-key configured default (`hot.defaults`) rather than the previous run's baseline so changes to `hot.defaults` take effect immediately without compounding. Known keys with no samples in the window still get a row equal to the default.

## Operations

### `watchdog_state`
Singleton operational state [FR-001a, FR-035a], created by migration 0003. `id INTEGER PK CHECK (id = 1)`, `first_tick_at INTEGER NOT NULL` (epoch milliseconds). The first watchdog tick or run request inserts the row and supplies the starting point for the nine-hour grace period when no run record exists. Later ticks and requests preserve that timestamp. Migration 0011 adds `run_requested_at INTEGER`, the epoch milliseconds of the pending request, or NULL when there is none. Repeated requests preserve the pending timestamp. The pipeline clears it when it acquires a run. This state sits outside `settings` and `Config.version`.

### `runs`
[FR-037, FR-038, FR-039]

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | UTC hour for a scheduled slot (`2027-01-01T18`), UTC minute for a manual run (`2027-01-01T19:07`) |
| scheduled_for | INTEGER | epoch milliseconds at the start of the scheduled slot or manual tick minute |
| started_at / finished_at | INTEGER | |
| status | TEXT | `running` \| `completed` \| `failed` |
| lease_until | INTEGER | run lock; a new run may start only if no `running` row has an unexpired lease |
| stage | TEXT | last completed stage, in order: `fetched`, `embedded`, `matched`, `scored`, `maintained`, `summarized`, `alerted`; used for resuming scheduled runs |
| config_version | TEXT | |
| stats | TEXT | JSON: per-Source counts, Stories created/Bumped/Published/summarized and `paidSpend` (USD spent in this run per paid Source id). The number of new X Items in a run is not kept here: the fetch stage counts them from `items` (that Source, `first_seen_at >= runs.started_at`), so a run that resumes after a crash still has the number |

### `run_sources`
PK(`run_id`, `source_id`): `status` (`ok`\|`failed`\|`skipped_cap`), `fetched`, `new_items`, `error`.

### `spend`
Budget ledger [FR-029–FR-033b]. PK(`period`, `service`): `period` (`2026-10` for monthly caps, `2026-10-25` for the daily Workers AI allowance), `service` (`haiku`\|`x`\|`workers_ai`), `spent` (USD for `haiku`/`x`, Neurons for `workers_ai`), `cap`, `cap_alerted INTEGER`. For Haiku and X, `spent` includes estimates recorded before calls. X reserves the expected maximum for an account's lookup (when needed) and post read in one write. A correction adds the difference between the amount retained and the amount reserved. Confirmed usage replaces the corresponding estimate, unused reservations are released, and estimates for unknown outcomes remain in the period total. A resumed run reads that total and reserves separately for any new request. Confirmed X charges are also recorded in `runs.stats.paidSpend` for the paid Source alert. Workers AI records Neuron usage after calls. The ledger is the source of truth for the caps [FR-033b].

### `alerts`
Dedupe and outbox for Admin alerts [FR-033, FR-035, FR-035a, FR-035b, FR-035c, FR-035d, FR-036a]. PK `id`: `kind` (`source_failing`\|`source_recovered`\|`pipeline_stalled`\|`pipeline_recovered`\|`cap_reached`\|`run_failed`\|`paid_source_empty`), `subject`, `opened_at`, `resolved_at NULL`, `sent_at NULL`, `payload`. An alert is created only when inserting a new open row for (`kind`, `subject`); recovery sets `resolved_at` and queues one notice. `run_failed` and `paid_source_empty` are queued already resolved so a later run or retry can alert again. A repeated `pipeline_stalled` resolves the previous open stall row and inserts a new one. Marking a run failed and inserting its `run_failed` row happen in one batch. All unsent rows are sent together as one message per run or watchdog check, and `sent_at` is set only after a 2xx response. Migration 0005 rebuilds the table to extend the `kind` CHECK.

## Volume (v1)

~300 new Items/run × 8 runs/day ≈ 2,400 Items/day. Vectors: 4 KiB each → ~10 MiB/day, ~3.5 GiB/year if kept forever; see research.md for the pruning decision (vectors of closed Stories older than 30 days are dropped; Items themselves are kept).
