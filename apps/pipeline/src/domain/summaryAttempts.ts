import type { SourceId } from './types.js';

export interface SummaryAttemptState {
  readonly haikuFailures: number;
  readonly fallbackFailures: number;
  readonly failureVersion: string | null;
  readonly failureSources: readonly SourceId[];
}

export interface SummaryAttemptContext {
  readonly sources: readonly SourceId[];
  readonly version: string;
  readonly need: 'summary' | 'private' | 'upgrade';
}

type SummaryAttempt = 'haiku' | 'fallback' | 'stop';
type SummaryAttemptOutcome = 'haiku_unusable' | 'fallback_unusable' | 'haiku_written' | 'fallback_written';

const empty: SummaryAttemptState = {
  haikuFailures: 0, fallbackFailures: 0, failureVersion: null, failureSources: [],
};
const failureLimit = 2;

function currentState(state: SummaryAttemptState, { sources, version }: SummaryAttemptContext): SummaryAttemptState {
  if (state.failureVersion !== version) return empty;
  const newSources = new Set(sources.filter(source => !state.failureSources.includes(source)));
  return newSources.size >= 2 ? empty : state;
}

export function chooseSummaryAttempt(
  state: SummaryAttemptState, context: SummaryAttemptContext, haiku: 'available' | 'unavailable' = 'available',
): SummaryAttempt {
  const { haikuFailures, fallbackFailures } = currentState(state, context);
  if (haiku === 'available' && haikuFailures < failureLimit) return 'haiku';
  return context.need === 'summary' && fallbackFailures < failureLimit ? 'fallback' : 'stop';
}

export function nextSummaryAttemptState(
  state: SummaryAttemptState, context: SummaryAttemptContext, outcome: SummaryAttemptOutcome,
): SummaryAttemptState {
  if (outcome === 'haiku_written') return empty;
  const current = currentState(state, context);
  if (outcome === 'fallback_written') return current.haikuFailures ? { ...current, fallbackFailures: 0 } : empty;

  const baseline = current.haikuFailures || current.fallbackFailures ? current : {
    ...empty, failureVersion: context.version, failureSources: [...new Set(context.sources)],
  };
  return outcome === 'haiku_unusable'
    ? { ...baseline, haikuFailures: baseline.haikuFailures + 1 }
    : { ...baseline, fallbackFailures: baseline.fallbackFailures + 1 };
}
