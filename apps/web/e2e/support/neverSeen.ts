import { SAMPLE } from '../../scripts/seedData.js';

/** Stories readers must never see on pages or in feeds. */
export const neverSeenIds = [
  SAMPLE.hiddenStoryId,
  SAMPLE.hiddenPinnedStoryId,
  SAMPLE.mergedIntoHiddenStoryId,
  SAMPLE.mergedStoryId,
  SAMPLE.mergeChainMiddleId,
  SAMPLE.unpublishedHotStoryId,
  SAMPLE.unpublishedLowStoryId,
  SAMPLE.noHeadlineStoryId,
] as const;
