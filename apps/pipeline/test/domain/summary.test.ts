import { describe, expect, it } from 'vitest';
import { linksOnly, validateSummary, type SummaryInput } from '../../src/domain/summary.js';

const input: SummaryInput = {
  items: [{ title: 'Acme releases Atlas', excerpt: 'An open model for local inference.' }],
  readmeHead: 'Atlas supports laptops.',
  modelCardHead: 'Acme trained Atlas for code.',
  topComments: ['Small devices can run this model.'],
};
const valid = {
  headline: 'Atlas brings code assistance to local devices',
  summary: 'Acme has introduced a model focused on programming tasks. Developers can use it without a hosted service.',
  topic: 'Models',
  key_names: ['Atlas', 'ACME', 'Invented'],
};

describe('validateSummary', () => {
  it('keeps supported names, drops invented names, and permits no names', () => {
    expect(validateSummary(valid, input)).toEqual({ ok: true, summary: { ...valid, key_names: ['Atlas', 'ACME'] } });
    expect(validateSummary({ ...valid, key_names: ['Invented'] }, input)).toEqual({
      ok: true, summary: { ...valid, key_names: [] },
    });
  });

  it('accepts Security as a valid Topic and rejects unknown Topics', () => {
    const security = { ...valid, topic: 'Security', key_names: ['Atlas'] };
    expect(validateSummary(security, input)).toEqual({ ok: true, summary: security });
    expect(validateSummary({ ...valid, topic: 'Unknown' }, input)).toMatchObject({ ok: false, reason: expect.any(String) });
  });

  it.each([
    null, [], {}, { ...valid, extra: true }, { ...valid, topic: 'Other' }, { ...valid, topic: ['Models'] },
    { ...valid, headline: 'Short' }, { ...valid, headline: 'a'.repeat(111) },
    { ...valid, summary: 'Short. Small.' }, { ...valid, summary: `${'a'.repeat(479)}. B.` },
    { ...valid, summary: 'This is a single sentence that is long enough to pass the length rule.' },
    { ...valid, summary: 'This first sentence has sufficient length. This is the second. A third.' },
    { ...valid, key_names: 'Atlas' }, { ...valid, key_names: ['Atlas', 'Atlas'] },
    { ...valid, key_names: [''] }, { ...valid, key_names: ['a'.repeat(61)] },
    { ...valid, key_names: Array.from({ length: 9 }, (_, index) => `name${index}`) },
    { ...valid, headline: 'Atlas is amazing!' }, { ...valid, headline: 'Will Atlas change everything?' },
    { ...valid, headline: input.items[0]?.title },
  ])('rejects invalid output %#', (raw) => {
    expect(validateSummary(raw, input)).toMatchObject({ ok: false, reason: expect.any(String) });
  });

  it.each(['e.g.', 'i.e.', 'vs.', 'Inc.', 'v1.5', '3.14', 'U.S.'])('does not split sentences at %s', (abbreviation) => {
    expect(validateSummary({ ...valid, summary: `Acme describes ${abbreviation} support for compact devices. The release includes developer documentation.` }, input).ok).toBe(true);
  });

  it.each(['title', 'excerpt', 'readmeHead', 'modelCardHead', 'topComments'])('rejects normalized eight-word copies from %s', (field) => {
    const copied = 'ONE, two; three: four five-six seven eight';
    const copyInput: SummaryInput = {
      items: [{ title: field === 'title' ? copied : 'Acme Atlas', excerpt: field === 'excerpt' ? copied : '' }],
      readmeHead: field === 'readmeHead' ? copied : '',
      modelCardHead: field === 'modelCardHead' ? copied : '',
      topComments: field === 'topComments' ? [copied] : [],
    };
    expect(validateSummary({ ...valid, summary: 'One two three four five six seven eight. Another sentence explains the release.' }, copyInput).ok).toBe(false);
    expect(validateSummary({ ...valid, headline: 'One two three four five six seven eight' }, copyInput).ok).toBe(false);
  });

  it('permits seven copied words and enforces inclusive string limits', () => {
    const copyInput: SummaryInput = { items: [{ title: 'one two three four five six seven' }] };
    expect(validateSummary({ ...valid, summary: 'One two three four five six seven. The model supports local development.' }, copyInput).ok).toBe(true);
    for (const headline of ['a'.repeat(8), 'a'.repeat(110)]) {
      for (const length of [40, 480]) {
        expect(validateSummary({ ...valid, headline, summary: `${'a'.repeat(length - 4)}. B.` }, input).ok).toBe(true);
      }
    }
  });
});

describe('linksOnly', () => {
  it('prefers a descriptive title after removing clickbait and normalizing capitals', () => {
    const fallback = linksOnly({ items: [
      { title: "YOU WON'T BELIEVE THIS!!!" },
      { title: 'Show HN: ATLAS brings LOCAL code assistance!' },
      { title: 'Ask HN: Thoughts?' },
    ] });
    expect(fallback.headline).toBe('Atlas brings local code assistance');
    expect(fallback.summary).toBe('');
    expect(fallback.key_names).toEqual([]);
  });

  it('keeps acronyms and versioned names while lowering shouted words', () => {
    expect(linksOnly({ items: [{ title: 'HUGE: OpenAI ships GPT-5 with new AI API for LLM apps' }] }).headline)
      .toBe('Huge: OpenAI ships GPT-5 with new AI API for LLM apps');
  });

  it('handles empty inputs and caps long fallback headlines', () => {
    expect(linksOnly({ items: [] }).headline.length).toBeGreaterThanOrEqual(8);
    expect(linksOnly({ items: [{ title: 'Long descriptive title '.repeat(20) }] }).headline.length).toBeLessThanOrEqual(110);
  });
});
