import { expect, it } from 'vitest';
import { bumpTimeline, type Bump } from '../../src/domain/bumpTimeline.js';

const day = Date.UTC(2026, 11, 27);
const nextDay = Date.UTC(2026, 11, 28);

function bump(at: number, reason: Bump['reason'], sources: string[]): Bump {
  return { at, reason, sources };
}

it('returns no days when there are no Bumps', () => {
  expect(bumpTimeline([])).toEqual([]);
});

it('groups Bumps by UTC day, newest day first and newest Bump first', () => {
  const older = bump(day + 1_000, 'activity', ['Hacker News']);
  const newerSameDay = bump(day + 5_000, 'new_item', ['X', 'GitHub']);
  const nextMorning = bump(nextDay + 2_000, 'new_item', ['Hugging Face']);

  expect(bumpTimeline([older, nextMorning, newerSameDay])).toEqual([
    { day: '2026-12-28', bumps: [nextMorning] },
    { day: '2026-12-27', bumps: [newerSameDay, older] },
  ]);
});

it('puts a Bump at midnight UTC on that UTC day', () => {
  const midnight = bump(nextDay, 'activity', ['Hacker News']);
  const beforeMidnight = bump(nextDay - 1, 'new_item', ['X']);

  expect(bumpTimeline([midnight, beforeMidnight])).toEqual([
    { day: '2026-12-28', bumps: [midnight] },
    { day: '2026-12-27', bumps: [beforeMidnight] },
  ]);
});
