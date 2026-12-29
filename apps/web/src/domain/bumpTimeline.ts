export type Bump = {
  at: number;
  reason: 'new_item' | 'activity';
  sources: readonly string[];
};

export type TimelineBump = Bump & {
  newSources: readonly string[];
};

export type BumpDay = {
  day: string;
  bumps: readonly TimelineBump[];
};

export function bumpTimeline(bumps: readonly Bump[]): readonly BumpDay[] {
  const seen = new Set<string>();
  const chronological = [...bumps].sort((left, right) => left.at - right.at);
  const entries: TimelineBump[] = chronological.map(bump => {
    const newSources: string[] = [];
    for (const source of bump.sources) {
      if (!seen.has(source)) {
        seen.add(source);
        newSources.push(source);
      }
    }
    return { ...bump, newSources };
  });

  const days = new Map<string, TimelineBump[]>();
  for (const bump of entries.sort((left, right) => right.at - left.at)) {
    const day = new Date(bump.at).toISOString().slice(0, 10);
    const group = days.get(day);
    if (group) group.push(bump);
    else days.set(day, [bump]);
  }
  return [...days.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([day, dayBumps]) => ({ day, bumps: dayBumps }));
}
