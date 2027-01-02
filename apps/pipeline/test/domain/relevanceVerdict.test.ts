import { expect, it } from 'vitest';
import { decideFromReply, decideFromStored, type StoredVerdict } from '../../src/domain/relevanceVerdict.js';

const empty: StoredVerdict = { stale: false, failures: 0, unsafe: false };
const version = 'current';

it.each([
  { kind: 'find', score: 30, unsafe: false },
  { kind: 'news', score: 40, unsafe: false },
  { kind: 'neither', score: 40, unsafe: false },
  { kind: 'find', score: 90, unsafe: true },
] as const)('reuses current $kind (unsafe: $unsafe) until a new Item requires a check', answer => {
  const next = decideFromReply(answer, empty, version);
  const expected = { ...answer, score: answer.kind === 'neither' ? 0 : answer.score };
  expect(decideFromStored(next, version)).toEqual(expected);
  expect(decideFromStored(next, 'new wording')).toEqual({ kind: 'ask' });
  expect(decideFromStored({ ...next, stale: true }, version)).toEqual(
    answer.kind === 'neither' || answer.unsafe ? { kind: 'ask' } : expected,
  );
});

it('holds after one unusable answer and stores neither after the second', () => {
  const reply = { kind: 'unusable' } as const;
  const first = decideFromReply(reply, empty, version);
  expect(decideFromStored(first, version)).toEqual({ kind: 'ask' });
  const second = decideFromReply(reply, first, version);
  expect(decideFromStored(second, version)).toEqual({ kind: 'neither', score: 0, unsafe: false });
  expect(decideFromStored({ ...second, stale: true }, version)).toEqual({ kind: 'ask' });
  expect(decideFromReply(reply, second, 'new wording').failures).toBe(1);
});

it.each(['no_answer', 'cap'] as const)('holds after %s without changing the stored verdict', kind => {
  expect(decideFromReply({ kind }, empty, version)).toEqual(empty);
});
