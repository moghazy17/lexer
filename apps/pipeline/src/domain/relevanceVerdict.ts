import type { Config } from './types.js';

export interface StoredVerdict {
  score?: number;
  scoreVersion?: string;
  version?: string;
  stale: boolean;
  failures: number;
}

export type Reply = { kind: 'score'; score: number } | { kind: 'unusable' } | { kind: 'no_answer' } | { kind: 'cap' };
export type RelevanceDecision = { kind: 'ask' } | { kind: 'hold' } | { kind: 'decided'; pass: boolean; by: 'haiku' | 'free' };
const failureLimit = 2;

function decideFromFreeCheck(score: number | undefined, passMark: number, freeRelevant: boolean): RelevanceDecision {
  if (score !== undefined && score < passMark) return { kind: 'hold' };
  return { kind: 'decided', pass: freeRelevant, by: 'free' };
}

export function decideFromStored(
  v: StoredVerdict, currentVersion: string, freeRelevant: boolean, cfg: Config,
): RelevanceDecision {
  const { passMark } = cfg.relevance;
  const currentScore = v.scoreVersion === currentVersion ? v.score : undefined;
  if (currentScore !== undefined && currentScore >= passMark) return { kind: 'decided', pass: true, by: 'haiku' };
  if (v.stale) return { kind: 'ask' };
  if (v.version === currentVersion && v.failures >= failureLimit) {
    return decideFromFreeCheck(v.score, passMark, freeRelevant);
  }
  // One unusable answer after the rejection means the Items that joined are still unjudged.
  if (currentScore !== undefined && v.failures === 0) return { kind: 'decided', pass: false, by: 'haiku' };
  return { kind: 'ask' };
}

export function decideFromReply(
  reply: Reply, v: StoredVerdict, currentVersion: string, freeRelevant: boolean, cfg: Config,
): { decision: RelevanceDecision; next: StoredVerdict } {
  const { passMark } = cfg.relevance;
  switch (reply.kind) {
    case 'score':
      return {
        decision: { kind: 'decided', pass: reply.score >= passMark, by: 'haiku' },
        next: { score: reply.score, scoreVersion: currentVersion, version: currentVersion, stale: false, failures: 0 },
      };
    case 'unusable': {
      const failures = (v.version === currentVersion ? v.failures : 0) + 1;
      return {
        decision: failures >= failureLimit ? decideFromFreeCheck(v.score, passMark, freeRelevant) : { kind: 'hold' },
        next: { ...v, version: currentVersion, stale: false, failures },
      };
    }
    case 'no_answer':
      return { decision: { kind: 'hold' }, next: v };
    case 'cap':
      return { decision: decideFromFreeCheck(v.score, passMark, freeRelevant), next: v };
  }
}
