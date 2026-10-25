import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../src/domain/redact';

describe('redactSecrets', () => {
  it.each([
    ['Authorization: Bearer abc.DEF-123_~+/==', 'Authorization: [redacted]'],
    ['authorization: bearer abc123', 'authorization: [redacted]'],
    ['key sk-test_123-abc failed', 'key [redacted] failed'],
    ['key sk-ant-api03-test_123 failed', 'key [redacted] failed'],
    ['key ghp_test123 failed', 'key [redacted] failed'],
    ['key github_pat_test_123 failed', 'key [redacted] failed'],
    ['key hf_test123 failed', 'key [redacted] failed'],
    ['https://discord.com/api/webhooks/123/abc_DEF-456', '[redacted]'],
    ['https://discordapp.com/api/webhooks/123/abc_DEF-456', '[redacted]'],
    ['https://example.com/?key=abc%2B123&next=ok', 'https://example.com/?key=[redacted]&next=ok'],
    ['https://example.com/?next=ok&token=abc123#end', 'https://example.com/?next=ok&token=[redacted]#end'],
    ['https://example.com/?api_key=abc123&access_token=def456', 'https://example.com/?api_key=[redacted]&access_token=[redacted]'],
    ['"https://example.com/?API_KEY=abc123" failed', '"https://example.com/?API_KEY=[redacted]" failed'],
  ])('redacts credentials in %s', (text, expected) => {
    expect(redactSecrets(text, [])).toBe(expected);
  });

  it('redacts repeated known secrets literally and case sensitively', () => {
    const knownSecrets: readonly string[] = Object.freeze(['a.*+$[x](y)?^{}|\\']);
    expect(redactSecrets('a.*+$[x](y)?^{}|\\ twice a.*+$[x](y)?^{}|\\ A.*+$[x](y)?^{}|\\', knownSecrets))
      .toBe('[redacted] twice [redacted] A.*+$[x](y)?^{}|\\');
  });

  it.each([
    ['', ''],
    ['ordinary error: key missing, token expired', 'ordinary error: key missing, token expired'],
    ['https://example.com/?monkey=banana&token=&page=2', 'https://example.com/?monkey=banana&token=&page=2'],
    ['a ab abc abcd', 'a ab abc [redacted]'],
  ])('preserves safe text and ignores known secrets shorter than four characters: %s', (text, expected) => {
    expect(redactSecrets(text, ['', 'a', 'ab', 'abc', 'abcd'])).toBe(expected);
  });

  it.each([
    ['https://discord.com/api/webhooks/123/abcdef', ['abcdef']],
    ['Bearer abcdef', ['abcd']],
    ['https://example.com/?token=abcdef', ['abcd']],
    ['abcdefgh', ['abcd', 'abcdefgh']],
    ['abcdefghi', ['abcdef', 'defghi']],
    ['prefix Bearer abcdef', ['prefix Bearer abc']],
    ['Bearer abcdef suffix', ['def suffix']],
    ['https://discord.com/api/webhooks/123/abcdef', ['discord.com']],
  ])('redacts overlapping secrets completely in %s', (text, knownSecrets) => {
    const expected = text.startsWith('https://example.com/')
      ? 'https://example.com/?token=[redacted]'
      : '[redacted]';
    expect(redactSecrets(text, knownSecrets)).toBe(expected);
  });

  it('redacts every occurrence of patterned credentials', () => {
    expect(redactSecrets('hf_first hf_second Bearer third Bearer fourth', []))
      .toBe('[redacted] [redacted] [redacted] [redacted]');
  });

  it.each([299, 300, 301])('caps safe text of length %i at 300 characters', (length) => {
    expect(redactSecrets('x'.repeat(length), [])).toBe('x'.repeat(Math.min(length, 300)));
  });

  it.each([
    ['sk-secret123', []],
    ['boundary-secret', ['boundary-secret']],
  ])('redacts %s across the truncation boundary before truncating', (secret, knownSecrets) => {
    expect(redactSecrets(`${'x'.repeat(295)} ${secret} suffix`, knownSecrets))
      .toBe(`${'x'.repeat(295)} [red`);
  });

  it('retains safe text made visible by redaction before truncating', () => {
    expect(redactSecrets(`Bearer ${'a'.repeat(400)} safe suffix`, []))
      .toBe('[redacted] safe suffix');
  });
});
