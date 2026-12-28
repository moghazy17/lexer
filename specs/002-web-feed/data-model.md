# Data Model: Web feed

The site uses the pipeline's D1 database (`specs/001-pipeline-core/data-model.md`). Times are epoch milliseconds (UTC).

## Migration `0010_web_feed.sql`

It only adds a table, a setting and indexes. The deployed pipeline works the same before and after it, so it can be applied before the site is deployed and needs no rollback.

### New table `admin_actions` (Admin action log, FR-032)

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | ULID, created when the form is rendered, so sending it twice acts once |
| at | INTEGER | |
| action | TEXT | `pin` \| `unpin` \| `hide` \| `unhide` \| `merge` |
| story_id | TEXT FK stories | the Story acted on; for a Merge, the one that closes |
| survivor_id | TEXT NULL FK stories | Merge only |
| moved_items | TEXT NULL | Merge only: JSON array of Item ids |

### New setting `hot.badge`

Added with value `2` if absent. Provisional until step A10.

### New indexes

- `stories (published_at DESC, id)` for Published Stories: Latest, Archive and feeds.
- `stories (pinned DESC, hot_score DESC, id)` for Published Stories: Hot feed.

The query plans are checked during implementation; an index that isn't used is dropped from the migration.

## Who sees a Story

Visible = `published_at` set, `hidden = 0`, `merged_into` empty, `headline` set.

| List | Also needs | Order |
|---|---|---|
| Hot feed | active or Pinned | Pinned first, Hot score, newest Published, id |
| Latest, Archive day, feeds | - | newest Published, id |

The Archive day of a Story is the UTC day of `published_at`.

**Distinct Sources**: counted by publisher, or by Source when it has none. Removed Items and tracking-only Items don't count, as in the pipeline.

**Items on a Story page**: not removed, oldest first. Links to the post for X, otherwise the Item's link. Tracking-only Items are listed too.

## Admin changes

| Action | Allowed when | Effect |
|---|---|---|
| Pin | active or Published, not Merged | `pinned = 1` |
| Unpin | always | `pinned = 0` |
| Hide / unhide | not Merged | `hidden = 1` / `0` |
| Merge | see below | see below |

**Merge rules** (all checked inside the transaction): two different Stories; both active, not hidden, not Merged; if only one is Published, it is the survivor; no run holds an unexpired lease. Two more protect the pipeline's 30-day loading window: a Merge is refused when both Stories have been quiet for more than 7 days (the next run closes them, and a resumed run may use an earlier time), and when an earlier Merge into either Story has a later time.

**Merge effect**, for closing Story A and survivor B:

1. Log entry with A's Item ids.
2. A's Items move to B.
3. A's `story_keys` move to B; duplicates are dropped.
4. A's Bumps move to B. When both were Bumped in the same run, one Bump stays, with both sets of Sources, and `new_item` wins over `activity`.
5. A becomes closed, un-Pinned, with `merged_into = B`.
6. B takes the later `last_activity_at`, is Pinned if either was, and takes A's `previous_story_id` if it has none. A "previously" link that would lead back to B is cleared.
   If B's `published_at` is NULL, set `verdict_stale` to 1, as when an Item joins an existing Story during matching. B keeps its other Verdict fields.

B keeps its Headline, summary, Topic and Published time. The next run recalculates its Hot score and applies the pipeline's rewrite rule.

An older address is resolved by following `merged_into` to the end, so repeated Merges work.
