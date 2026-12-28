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
  const newerSameDay = bump(day + 5_000, 'new_item', ['Hacker News', 'X', 'GitHub']);
  const nextMorning = bump(nextDay + 2_000, 'new_item', ['Hacker News', 'X', 'GitHub', 'Hugging Face']);

  expect(bumpTimeline([older, nextMorning, newerSameDay])).toEqual([
    { day: '2026-12-28', bumps: [{ ...nextMorning, newSources: ['Hugging Face'] }] },
    {
      day: '2026-12-27',
      bumps: [
        { ...newerSameDay, newSources: ['X', 'GitHub'] },
        { ...older, newSources: ['Hacker News'] },
      ],
    },
  ]);
});

it('puts a Bump at midnight UTC on that UTC day', () => {
  const midnight = bump(nextDay, 'activity', ['X', 'Hacker News']);
  const beforeMidnight = bump(nextDay - 1, 'new_item', ['X']);

  expect(bumpTimeline([midnight, beforeMidnight])).toEqual([
    { day: '2026-12-28', bumps: [{ ...midnight, newSources: ['Hacker News'] }] },
    { day: '2026-12-27', bumps: [{ ...beforeMidnight, newSources: ['X'] }] },
  ]);
});

it('gives the oldest Bump all its Sources and leaves newSources empty when every Source was already seen', () => {
  const first = bump(day + 1_000, 'new_item', ['GitHub', 'Hacker News']);
  const second = bump(day + 2_000, 'new_item', ['GitHub', 'Hacker News']);
  const third = bump(day + 3_000, 'new_item', ['GitHub', 'Hacker News', 'X', 'X']);

  expect(bumpTimeline([third, first, second])).toEqual([
    {
      day: '2026-12-27',
      bumps: [
        { ...third, newSources: ['X'] },
        { ...second, newSources: [] },
        { ...first, newSources: ['GitHub', 'Hacker News'] },
      ],
    },
  ]);
});
