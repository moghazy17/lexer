export const MINUTE_MS = 60_000;
export const RUN_SLOT_MS = 3 * 60 * MINUTE_MS;
export const MIN_RUN_GAP_MS = 30 * MINUTE_MS;

export function canStartManualRun(now: number, lastStartedAt: number | null): boolean {
  // The minute tick that shares a slot with the scheduled cron gives that slot priority.
  const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const nextSlot = Math.ceil(minute / RUN_SLOT_MS) * RUN_SLOT_MS;
  return nextSlot - now >= MIN_RUN_GAP_MS &&
    (lastStartedAt === null || now - lastStartedAt >= MIN_RUN_GAP_MS);
}
