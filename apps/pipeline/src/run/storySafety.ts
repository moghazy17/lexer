import { countSafetySigns } from '../domain/safety.js';
import type { readRepoFacts } from '../ports/repoFacts.js';
import type { RunContext } from './runPipeline.js';

export interface CheckDeadline { clock: () => number; deadline: number }

export async function withinDeadline<T>({ clock, deadline }: CheckDeadline, call: () => Promise<T>, limit = 20_000): Promise<T | undefined> {
  const started = clock();
  const endsAt = Math.min(started + limit, deadline);
  if (started >= endsAt) return undefined;
  let timer: number | undefined;
  try {
    const answer = await Promise.race([
      new Promise<undefined>(resolve => { timer = setTimeout(resolve, endsAt - started); }),
      call(),
    ]);
    return clock() < endsAt ? answer : undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function readStorySafety(ctx: RunContext, repos: readonly string[], deadline: CheckDeadline,
  readFacts: typeof readRepoFacts, now: number) {
  let signs = 0;
  let unavailable = false;
  let readme: string | undefined;
  for (const [index, repo] of repos.entries()) {
    if (deadline.clock() >= deadline.deadline) return undefined;
    const facts = await withinDeadline(deadline, () => readFacts(repo, ctx.http, ctx.env.GITHUB_TOKEN), Infinity);
    if (facts?.kind !== 'facts') {
      unavailable = true;
      continue;
    }
    signs = Math.max(signs, countSafetySigns({ ...facts, repo }, ctx.cfg.safety, now));
    if (index === 0) readme = facts.readme;
  }
  return unavailable ? undefined : { signs, readme };
}
