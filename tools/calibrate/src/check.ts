import type { Ms } from '../../../apps/pipeline/src/domain/types.js';
import type { Dump } from './dump.js';
import { replayGrid } from './replay.js';

const HOT_TOLERANCE = 0.01;

export interface Agreement { readonly compared: number; readonly agree: number; readonly share: string; readonly examples: readonly string[] }

function agreement<T extends { readonly id: string }>(rows: readonly T[], same: (row: T) => boolean): Agreement {
  const different = rows.filter(row => !same(row));
  const agree = rows.length - different.length;
  return { compared: rows.length, agree, share: rows.length ? `${(100 * agree / rows.length).toFixed(2)}%` : 'n/a', examples: different.slice(0, 5).map(row => row.id) };
}

/** Replays with the settings production used and compares the result with what production stored. */
export function compareWithProduction(dump: Dump, since: Ms): Record<'grouping' | 'closed' | 'relevance' | 'hotScore', Agreement> {
  const { config } = dump;
  const outcome = replayGrid(dump, [{ tMatch: config.match.tMatch, tAnchor: config.match.tAnchor, relevanceThreshold: config.relevance.threshold, mapKnots: config.hot.mapKnots,
    mapPreset: 'production', publishBar: config.publish.bar, rssContribution: config.hot.rssContribution }], since)[0]!;
  const lastRun = dump.runs.at(-1)?.now ?? since;
  const arrivals = [...dump.items.values()].filter(item => item.firstSeenAt > since && item.firstSeenAt <= lastRun);
  const stories = [...dump.stories.values()].filter(story => !story.merged && (story.closedAt === undefined || story.closedAt > since));
  const active = stories.filter(story => story.state === 'active');
  return {
    grouping: agreement(arrivals, item => outcome.assignments.get(item.id) === item.storyId),
    closed: agreement(stories, story => outcome.closed.has(story.id) === (story.state === 'closed')),
    relevance: agreement(active, story => outcome.relevant.get(story.id) === story.relevant),
    hotScore: agreement(active, story => Math.abs((outcome.finalHot.get(story.id) ?? NaN) - story.hotScore) <= HOT_TOLERANCE),
  };
}
