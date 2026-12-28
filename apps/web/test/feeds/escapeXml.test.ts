import { expect, it } from 'vitest';
import { escapeXml } from '../../src/feeds/escapeXml.js';

it('escapes the five characters XML reserves', () => {
  expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
});

it('leaves ordinary text, including non-ASCII, alone', () => {
  expect(escapeXml('Model “release” — Résumé 😀')).toBe('Model “release” — Résumé 😀');
});

it('keeps the white space and DEL that XML 1.0 allows', () => {
  expect(escapeXml('a\tb\nc\rd\u007Fe')).toBe('a\tb\nc\rd\u007Fe');
});

it('removes every control character XML 1.0 forbids', () => {
  const forbidden = Array.from({ length: 0x20 }, (_, code) => String.fromCharCode(code))
    .filter(character => !'\t\n\r'.includes(character));

  expect(escapeXml(`a${forbidden.join('')}z`)).toBe('az');
});

it('removes U+FFFE and U+FFFF but keeps the characters either side', () => {
  expect(escapeXml('a\uFFFD\uFFFE\uFFFF\u{10000}b')).toBe('a\uFFFD\u{10000}b');
});

it('removes a lone high surrogate', () => {
  expect(escapeXml('a\uD800b')).toBe('ab');
});

it('removes a lone low surrogate', () => {
  expect(escapeXml('a\uDFFFb')).toBe('ab');
});

it('keeps a surrogate pair, because together they are one allowed character', () => {
  expect(escapeXml('a\uD83D\uDE00b')).toBe('a\uD83D\uDE00b');
});

it('removes only the lone half of a broken pair', () => {
  expect(escapeXml('a\uD83D\u0041b')).toBe('aAb');
});

it('escapes after removing, so a removed character leaves nothing behind', () => {
  expect(escapeXml('<\u0000&\u0001>')).toBe('&lt;&amp;&gt;');
});

it('returns an empty string for an empty string', () => {
  expect(escapeXml('')).toBe('');
});
