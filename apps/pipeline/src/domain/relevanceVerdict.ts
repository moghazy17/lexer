import type { RelevanceAnswer } from './relevancePrompt.js';

export type StoredVerdict = {
  answer?: RelevanceAnswer;
  scoreVersion?: string;
  version?: string;
  stale: boolean;
  failures: number;
  unsafe: boolean;
};

export type Reply = RelevanceAnswer | { kind: 'unusable' } | { kind: 'no_answer' } | { kind: 'cap' };
export type RelevanceDecision = RelevanceAnswer | { kind: 'ask' } | { kind: 'hold' };
const failureLimit = 2;

export function decideFromStored(verdict: StoredVerdict, currentVersion: string): RelevanceDecision {
  const { answer, scoreVersion, stale, failures } = verdict;
  if (scoreVersion !== currentVersion || !answer) return { kind: 'ask' };
  if (failures > 0 && failures < failureLimit) return { kind: 'ask' };
  if (stale && (answer.kind === 'neither' || answer.unsafe)) return { kind: 'ask' };
  return answer;
}

export function decideFromReply(
  reply: Reply, verdict: StoredVerdict, currentVersion: string,
): StoredVerdict {
  if (reply.kind === 'cap' || reply.kind === 'no_answer') return verdict;
  const failures = reply.kind === 'unusable' ? (verdict.version === currentVersion && !verdict.stale ? verdict.failures : 0) + 1 : 0;
  if (reply.kind === 'unusable' && failures < failureLimit) {
    return { ...verdict, version: currentVersion, stale: false, failures };
  }
  const answer: RelevanceAnswer = reply.kind === 'unusable' || reply.kind === 'neither'
    ? { kind: 'neither', score: 0, unsafe: reply.kind === 'unusable' ? verdict.unsafe : reply.unsafe }
    : reply;
  return { answer, scoreVersion: currentVersion, version: currentVersion, stale: false, failures, unsafe: answer.unsafe };
}
