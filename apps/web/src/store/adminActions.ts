import { checkMerge, type MergeRefusal, type MergeSide } from '../domain/mergeRules.js';

type StoryAction = { id: string; kind: 'pin' | 'unpin' | 'hide' | 'unhide'; storyId: string };
type MergeAction = { id: string; kind: 'merge'; storyId: string; survivorId: string };
export type AdminAction = StoryAction | MergeAction;

type Refusal = MergeRefusal | 'not_found' | 'not_active_or_published' | 'id_reused' | 'state_changed'
  | 'survivor_may_close_before_merge' | 'merge_time_out_of_order';
type ActionOutcome = { ok: true; pinIsPublished?: boolean } | { ok: false; reason: Refusal };

const request = `
  WITH requested(id, kind, story_id, survivor_id, at) AS (VALUES (?, ?, ?, ?, ?))
`;

const storyPair = `
  FROM requested
  LEFT JOIN stories closing ON closing.id = requested.story_id
  LEFT JOIN stories survivor ON survivor.id = requested.survivor_id
`;

const runInProgress = "EXISTS (SELECT 1 FROM runs WHERE status = 'running' AND lease_until > requested.at)";

// A resumed match can close the survivor using its original start time. The loader needs
// every Merged Story to age out no later than its survivor, even if the run started before the Merge.
const storyInactivityMs = 7 * 86_400_000; // Matches the pipeline's Story lifetime.
const survivorMayCloseBeforeMerge = `
  (MAX(closing.last_activity_at, survivor.last_activity_at) < requested.at - ${storyInactivityMs}
    OR (survivor.closed_at IS NOT NULL AND survivor.closed_at < requested.at))
`;
const mergeTimeOutOfOrder = `
  EXISTS (SELECT 1 FROM stories prior WHERE prior.merged_into IN (closing.id, survivor.id) AND prior.closed_at > requested.at)
`;

const mergeAllowed = `
  closing.id <> survivor.id
  AND closing.state = 'active' AND survivor.state = 'active'
  AND closing.hidden = 0 AND survivor.hidden = 0
  AND closing.merged_into IS NULL AND survivor.merged_into IS NULL
  AND (closing.published_at IS NULL OR survivor.published_at IS NOT NULL)
  AND NOT ${runInProgress}
  AND NOT ${survivorMayCloseBeforeMerge}
  AND NOT ${mergeTimeOutOfOrder}
`;

const storyActions = {
  pin: { allowed: "closing.merged_into IS NULL AND (closing.state = 'active' OR closing.published_at IS NOT NULL)", set: 'pinned = 1' },
  unpin: { allowed: '1', set: 'pinned = 0' },
  hide: { allowed: 'closing.merged_into IS NULL', set: 'hidden = 1' },
  unhide: { allowed: 'closing.merged_into IS NULL', set: 'hidden = 0' },
};

// SQLite's INTEGER affinity allows a text marker within the batch. The last statement
// replaces it with the action time before commit, so even a same-time replay cannot claim it.
const pendingAction = "id = ? AND at = 'pending'";
const pending = `SELECT 1 FROM admin_actions WHERE ${pendingAction}`;

function requestBindings(action: AdminAction, now: number) {
  return [action.id, action.kind, action.storyId, action.kind === 'merge' ? action.survivorId : null, now] as const;
}

function logAction(db: D1Database, action: AdminAction, now: number) {
  const allowed = action.kind === 'merge' ? mergeAllowed : storyActions[action.kind].allowed;
  const movedItems = action.kind === 'merge' ? `(
    SELECT json_group_array(id) FROM (SELECT id FROM items WHERE story_id = closing.id ORDER BY id)
  )` : 'NULL';
  return db.prepare(`${request}
    INSERT INTO admin_actions (id, at, action, story_id, survivor_id, moved_items)
    SELECT requested.id, 'pending', requested.kind, closing.id, requested.survivor_id, ${movedItems}
    ${storyPair}
    WHERE closing.id IS NOT NULL AND ${allowed}
    ON CONFLICT(id) DO NOTHING
  `).bind(...requestBindings(action, now));
}

function moveItemsAndKeys(db: D1Database, { id, storyId, survivorId }: MergeAction) {
  return [
    db.prepare(`UPDATE items SET story_id = ? WHERE story_id = ? AND EXISTS (${pending})`).bind(survivorId, storyId, id),
    db.prepare(`INSERT INTO story_keys (kind, key, story_id)
      SELECT kind, key, ? FROM story_keys WHERE story_id = ? AND EXISTS (${pending})
      ON CONFLICT(kind, key, story_id) DO NOTHING`).bind(survivorId, storyId, id),
    db.prepare(`DELETE FROM story_keys WHERE story_id = ? AND EXISTS (${pending})`).bind(storyId, id),
  ];
}

function moveBumps(db: D1Database, { id, storyId, survivorId }: MergeAction) {
  return [
    db.prepare(`INSERT INTO bumps (story_id, run_id, at, reason, sources)
      SELECT ?, run_id, at, reason, sources FROM bumps WHERE story_id = ? AND EXISTS (${pending})
      ON CONFLICT(story_id, run_id) DO UPDATE SET
        at = MAX(bumps.at, excluded.at),
        reason = CASE WHEN 'new_item' IN (bumps.reason, excluded.reason) THEN 'new_item' ELSE 'activity' END,
        sources = (SELECT json_group_array(source) FROM (
          SELECT value AS source FROM json_each(bumps.sources)
          UNION SELECT value FROM json_each(excluded.sources)
          ORDER BY source
        ))`).bind(survivorId, storyId, id),
    db.prepare(`DELETE FROM bumps WHERE story_id = ? AND EXISTS (${pending})`).bind(storyId, id),
  ];
}

function mergeStories(db: D1Database, { id, storyId, survivorId }: MergeAction, now: number) {
  // Read the closing Story's Pin before clearing it. Follow Merged Stories from
  // the Previous Story because an older address can resolve to the survivor too.
  return [
    db.prepare(`WITH RECURSIVE previous(id) AS (
      SELECT COALESCE(survivor.previous_story_id, closing.previous_story_id)
      FROM stories survivor JOIN stories closing ON closing.id = ?1 WHERE survivor.id = ?2
      UNION
      SELECT stories.merged_into FROM previous JOIN stories ON stories.id = previous.id
      WHERE stories.merged_into IS NOT NULL
    )
    UPDATE stories AS survivor SET
      last_activity_at = MAX(survivor.last_activity_at, closing.last_activity_at),
      pinned = MAX(survivor.pinned, closing.pinned),
      verdict_stale = CASE WHEN survivor.published_at IS NULL THEN 1 ELSE survivor.verdict_stale END,
      safety_signs = CASE WHEN survivor.published_at IS NULL THEN NULL ELSE survivor.safety_signs END,
      safety_at = CASE WHEN survivor.published_at IS NULL THEN NULL ELSE survivor.safety_at END,
      previous_story_id = CASE WHEN EXISTS (SELECT 1 FROM previous WHERE id IN (?1, ?2)) THEN NULL
        ELSE COALESCE(survivor.previous_story_id, closing.previous_story_id) END
    FROM stories closing WHERE closing.id = ?1 AND survivor.id = ?2 AND EXISTS (${pending})`).bind(storyId, survivorId, id),
    db.prepare(`UPDATE stories SET state = 'closed', pinned = 0, merged_into = ?, closed_at = ?
      WHERE id = ? AND EXISTS (${pending})`).bind(survivorId, now, storyId, id),
  ];
}

function actionEffects(db: D1Database, action: AdminAction, now: number) {
  if (action.kind === 'merge') {
    return [...moveItemsAndKeys(db, action), ...moveBumps(db, action), ...mergeStories(db, action, now)];
  }
  return [db.prepare(`UPDATE stories SET ${storyActions[action.kind].set} WHERE id = ? AND EXISTS (${pending})`)
    .bind(action.storyId, action.id)];
}

interface RefusalState {
  replay: 0 | 1 | null;
  closingId: string | null;
  closingState: 'active' | 'closed' | null;
  closingHidden: number | null;
  closingMerged: string | null;
  closingPublished: number | null;
  survivorId: string | null;
  survivorState: 'active' | 'closed' | null;
  survivorHidden: number | null;
  survivorMerged: string | null;
  survivorPublished: number | null;
  runInProgress: number;
  survivorMayCloseBeforeMerge: number | null;
  mergeTimeOutOfOrder: number;
}

function refusalState(db: D1Database, action: AdminAction, now: number) {
  return db.prepare(`${request}
    SELECT CASE WHEN log.id IS NOT NULL THEN
      log.action = requested.kind AND log.story_id = requested.story_id AND log.survivor_id IS requested.survivor_id
    END AS replay,
      closing.id AS closingId, closing.state AS closingState, closing.hidden AS closingHidden,
      closing.merged_into AS closingMerged, closing.published_at AS closingPublished,
      survivor.id AS survivorId, survivor.state AS survivorState, survivor.hidden AS survivorHidden,
      survivor.merged_into AS survivorMerged, survivor.published_at AS survivorPublished,
      CASE WHEN requested.kind = 'merge' THEN ${runInProgress} ELSE 0 END AS runInProgress,
      CASE WHEN requested.kind = 'merge' THEN ${survivorMayCloseBeforeMerge} ELSE 0 END AS survivorMayCloseBeforeMerge,
      CASE WHEN requested.kind = 'merge' THEN ${mergeTimeOutOfOrder} ELSE 0 END AS mergeTimeOutOfOrder
    ${storyPair}
    LEFT JOIN admin_actions log ON log.id = requested.id
  `).bind(...requestBindings(action, now)).first<RefusalState>();
}

function explainMerge(stories: RefusalState, closing: MergeSide, survivorId: string): Refusal {
  const survivor: MergeSide = {
    id: survivorId, isActive: stories.survivorState === 'active', isHidden: stories.survivorHidden === 1,
    isMerged: stories.survivorMerged !== null, isPublished: stories.survivorPublished !== null,
  };
  const reason = checkMerge(closing, survivor, stories.runInProgress === 1);
  if (reason) return reason;
  if (stories.survivorMayCloseBeforeMerge === 1) return 'survivor_may_close_before_merge';
  if (stories.mergeTimeOutOfOrder === 1) return 'merge_time_out_of_order';
  return 'state_changed';
}

function explainRefusal(kind: AdminAction['kind'], stories: RefusalState): Refusal {
  if (stories.closingId === null) return 'not_found';
  const closing: MergeSide = {
    id: stories.closingId, isActive: stories.closingState === 'active', isHidden: stories.closingHidden === 1,
    isMerged: stories.closingMerged !== null, isPublished: stories.closingPublished !== null,
  };
  if (kind === 'merge') return stories.survivorId === null ? 'not_found' : explainMerge(stories, closing, stories.survivorId);
  if (kind !== 'unpin' && closing.isMerged) return 'already_merged';
  if (kind === 'pin' && !closing.isActive && !closing.isPublished) return 'not_active_or_published';
  return 'state_changed';
}

export async function applyAction(db: D1Database, action: AdminAction, now: number): Promise<ActionOutcome> {
  const pinStatus = action.kind === 'pin'
    ? [db.prepare('SELECT published_at FROM stories WHERE id = ?').bind(action.storyId)]
    : [];
  const outcomes = await db.batch<{ published_at: number | null }>([
    logAction(db, action, now),
    ...actionEffects(db, action, now),
    db.prepare(`UPDATE admin_actions SET at = ? WHERE ${pendingAction}`).bind(now, action.id),
    ...pinStatus,
  ]);
  if (outcomes[0]?.meta.changes !== 1) {
    const stories = await refusalState(db, action, now);
    if (!stories) throw new Error('Missing Admin action refusal state');
    if (stories.replay !== 1) {
      return { ok: false, reason: stories.replay === 0 ? 'id_reused' : explainRefusal(action.kind, stories) };
    }
  }
  if (action.kind !== 'pin') return { ok: true };
  const story = outcomes.at(-1)?.results[0];
  if (!story) throw new Error('Missing Story after Pin');
  return { ok: true, pinIsPublished: story.published_at !== null };
}
