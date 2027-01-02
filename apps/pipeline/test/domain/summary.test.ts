import { describe, expect, it } from 'vitest';
import { linksOnly, linksOnlyHeadline, validateSummary, type SummaryInput } from '../../src/domain/summary.js';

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
    expect(validateSummary(valid, input, 'other')).toEqual({ ok: true, summary: { ...valid, key_names: ['Atlas', 'ACME'] } });
    expect(validateSummary({ ...valid, key_names: ['Invented'] }, input, 'other')).toEqual({
      ok: true, summary: { ...valid, key_names: [] },
    });
  });

  it('accepts Security as a valid Topic and rejects unknown Topics', () => {
    const security = { ...valid, topic: 'Security', key_names: ['Atlas'] };
    expect(validateSummary(security, input, 'other')).toEqual({ ok: true, summary: security });
    expect(validateSummary({ ...valid, topic: 'Unknown' }, input, 'other')).toMatchObject({
      ok: false, code: 'schema', reason: expect.any(String),
    });
  });

  it.each([
    ['find', 'It also works offline.', true],
    ['find', 'It also works offline. It has a manual.', false],
    ['other', 'It also works offline.', false],
  ] as const)('validates the sentence limit for %s with %s', (kind, extra, allowed) => {
    const outcome = validateSummary({ ...valid, summary: valid.summary + ' ' + extra }, input, kind);
    if (allowed) expect(outcome).toMatchObject({ ok: true });
    else expect(outcome).toMatchObject({ ok: false, code: kind === 'find' ? 'find_sentence_count' : 'sentence_count' });
  });

  it.each([
    null, [], {}, { ...valid, extra: true }, { ...valid, topic: 'Other' }, { ...valid, topic: ['Models'] },
    { ...valid, headline: 42 }, { ...valid, summary: [] },
    { ...valid, summary: 'This is a single sentence that is long enough to pass the length rule.' },
    { ...valid, key_names: 'Atlas' }, { ...valid, key_names: ['Atlas', 'Atlas'] },
    { ...valid, key_names: [''] }, { ...valid, key_names: ['a'.repeat(61)] },
    { ...valid, key_names: Array.from({ length: 9 }, (_, index) => `name${index}`) },
    { ...valid, headline: 'Atlas is amazing!' }, { ...valid, headline: 'Will Atlas change everything?' },
    { ...valid, headline: input.items[0]?.title },
  ])('rejects invalid output %#', (raw) => {
    expect(validateSummary(raw, input, 'other')).toMatchObject({ ok: false, code: expect.any(String), reason: expect.any(String) });
  });

  it.each([
    ['headline', 'Short', 'headline_length', '8 and 110'],
    ['headline', 'a'.repeat(111), 'headline_length', '8 and 110'],
    ['summary', 'Short. Small.', 'summary_length', '40 and 480'],
    ['summary', 'a'.repeat(481), 'summary_length', '40 and 480'],
  ])('reports the %s length limit separately from the schema', (field, value, code, limits) => {
    expect(validateSummary({ ...valid, [field]: value }, input, 'other')).toMatchObject({
      ok: false, code, reason: expect.stringContaining(limits),
    });
  });

  it.each(['e.g.', 'i.e.', 'vs.', 'Inc.', 'v1.5', '3.14', 'U.S.', 'v2.3.1-rc.4', 'package.json', 'docs.example.test', 'part[01-20].rar', '.env'])('does not split sentences at %s', (abbreviation) => {
    expect(validateSummary({ ...valid, summary: `Acme describes ${abbreviation} support for compact devices. The release includes developer documentation.` }, input, 'other').ok).toBe(true);
  });

  it.each(['title', 'excerpt', 'readmeHead', 'modelCardHead', 'topComments'])('rejects normalized eight-word copies from %s', (field) => {
    const copied = 'ONE, two; three: four five-six seven eight';
    const copyInput: SummaryInput = {
      items: [{ title: field === 'title' ? copied : 'Acme Atlas', excerpt: field === 'excerpt' ? copied : '' }],
      readmeHead: field === 'readmeHead' ? copied : '',
      modelCardHead: field === 'modelCardHead' ? copied : '',
      topComments: field === 'topComments' ? [copied] : [],
    };
    expect(validateSummary({ ...valid, summary: 'One two three four five six seven eight. Another sentence explains the release.' }, copyInput, 'other').ok).toBe(false);
    expect(validateSummary({ ...valid, headline: 'One two three four five six seven eight' }, copyInput, 'other').ok).toBe(false);
  });

  it.each([
    ['plain prose', 'This tool keeps local task records in plain files', []],
    ['names surrounded by eight prose words', 'This tool lets Bronvik run each build on hardware', []],
    ['the pronoun I', 'If I run Bronvik it saves each local change', []],
    ['the first word after a list and quote marker', '> 1. "Use Bronvik to keep each build log on disk"', []],
    ['the first word of a quoted numbered list', '"1) Use Bronvik to keep each build log on disk"', []],
    ['the first word of a new sentence', 'It keeps records locally. Save Bronvik logs to disk', []],
    ['a short title-case line', 'Logs for Local Builds\nThese notes explain the', []],
    ['a short title-case line with a contraction', "Don't Run the Build\nThese notes explain", []],
    ['lowercase slash pairs', 'Use read/write and/or input/output support', []],
    ['key names supplied by the model', 'This tool keeps local task records in plain files', ['This tool keeps local task records in plain files', 'local']],
    ['a title in title case', 'This Tool Keeps Local Task Records In Plain Files', []],
    ['a title in title case with a version', 'Save Task Records v2.3 In Plain Files On Disk', []],
    ['a title in title case with one lowercase word', 'This Tool Keeps Local Task Records In Files beside Your Plain Notes', []],
    ['a title in title case with a lowercase preposition', 'Keep Local Task Records without Extra Servers In Plain Files', []],
    ['a title in capitals', 'THIS TOOL KEEPS LOCAL TASK RECORDS IN PLAIN FILES', []],
    ['prose inside backticks', '`this tool keeps local task records in plain files`', []],
    ['prose following a command inside backticks', '`npm install zindle then keep each task in its own file`', []],
    ['non-Latin prose', 'αυτό το εργαλείο γράφει κάθε αλλαγή σε τοπικά αρχεία', []],
    ['non-Latin prose without spaces', '这个工具允许开发者在本地保存每一次任务记录并随时查看结果', []],
  ] as const)('rejects copied %s', (_name, copied, key_names) => {
    const copyInput = { items: [{ title: copied }] };
    const answer = { ...valid, summary: copied.toLowerCase() + '. The project offers a separate manual.', key_names };
    expect(validateSummary(answer, copyInput, 'find')).toMatchObject({ ok: false, code: 'copied_text' });
  });

  it.each([
    ['a product name without a version', 'Use ZindleSpark to keep short logs on disk'],
    ['several words of a product name plus a version', 'Zindle Spark Studio v2.3.1 runs each build on local hardware'],
    ['an install command', 'To set up the tool use `npm install -g zindle-spark@latest`'],
    ...['tinypetal/zindle-spark', 'tinypetal/zindle2', 'tinypetal/zindle.spark',
      'tinypetal/zindle_spark', 'Tinypetal/zindle'].map(repo => [`repo ${repo}`, `Use ${repo} to store logs on disk`]),
    ['names separated by punctuation', 'Small desktop apps for Ormvik, Tavrin and velaOS written in Silven', 'desktop apps for Ormvik, Tavrin and velaOS written in'],
    ['names and a bare version', 'Needs Borvik 20 or newer, Veyra Finch and FFVim'],
    ['a hyphenated number, a product and an acronym', 'Runs on a 32-bit EKM32 board with QNP'],
    ['a digit-bearing name in a title', 'Keep 3B Task Records In Plain Local Files'],
    ['sentence case below a heading', '# Local Build Requirements\nNeeds Borvik 20 or newer, Veyra Finch and FFVim', 'Needs Borvik 20 or newer, Veyra Finch and FFVim'],
  ])('allows a shared run with %s and fewer than eight prose words', (_name, excerpt, shared = excerpt) => {
    const copyInput = { items: [{ title: 'Zindle development tools', excerpt }] };
    const answer = { ...valid, summary: shared + '. The project offers a separate manual.', key_names: [] };
    expect(validateSummary(answer, copyInput, 'find').ok).toBe(true);
  });

  it('does not join words across input texts or across a changed product name', () => {
    const answer = { ...valid, summary: 'One two three four five six seven eight. The project offers a separate manual.' };
    const acrossTexts = { items: [{ title: 'one two three four', excerpt: 'five six seven eight' }] };
    expect(validateSummary(answer, acrossTexts, 'find').ok).toBe(true);

    const excerpt = 'one two three four ZindleSpark five six seven eight';
    expect(validateSummary(answer, { items: [{ title: 'Example release', excerpt }] }, 'find').ok).toBe(true);
  });

  it('counts a word in prose even when the same input uses it as a command argument', () => {
    const copied = 'This tool keeps local records in plain files';
    const copyInput = { items: [{ title: 'Local record keeping', excerpt: '`npm install local`. ' + copied }] };
    const answer = { ...valid, summary: copied + '. The project offers a separate manual.', key_names: [] };
    expect(validateSummary(answer, copyInput, 'find')).toMatchObject({ ok: false, code: 'copied_text' });
  });

  it('permits seven copied words and enforces inclusive string limits', () => {
    const copyInput: SummaryInput = { items: [{ title: 'one two three four five six seven' }] };
    expect(validateSummary({ ...valid, summary: 'One two three four five six seven. The model supports local development.' }, copyInput, 'other').ok).toBe(true);
    for (const headline of ['a'.repeat(8), 'a'.repeat(110)]) {
      for (const length of [40, 480]) {
        expect(validateSummary({ ...valid, headline, summary: `${'a'.repeat(length - 4)}. B.` }, input, 'other').ok).toBe(true);
      }
    }
  });
});

describe('linksOnly', () => {
  it('prefers a descriptive title after removing clickbait and normalizing capitals', () => {
    const items = [
      { title: "YOU WON'T BELIEVE THIS!!!", sourceKind: 'rss' },
      { title: 'Show HN: ATLAS brings LOCAL code assistance!', sourceKind: 'hn' },
      { title: 'Ask HN: Thoughts?', sourceKind: 'hn' },
    ] as const;
    expect(linksOnly({ items }, items)).toEqual({ headline: 'Atlas brings local code assistance', summary: '', topic: 'Tools', key_names: [] });
  });

  it('keeps acronyms and versioned names while lowering shouted words', () => {
    expect(linksOnlyHeadline([{ title: 'HUGE: OpenAI ships GPT-5 with new AI API for LLM apps', sourceKind: 'rss' }]))
      .toBe('Huge: OpenAI ships GPT-5 with new AI API for LLM apps');
  });

  it('returns no Headline for an X-only Story', () => {
    const items = [{ title: 'Local development tool adds offline support', sourceKind: 'x' }] as const;
    expect(linksOnlyHeadline(items)).toBeUndefined();
    expect(linksOnly({ items }, items)).toBeUndefined();
  });

  it('uses the HN title even when the X title is more descriptive', () => {
    expect(linksOnlyHeadline([
      { title: 'New local development tool adds offline support for laptops', sourceKind: 'x' },
      { title: 'Show HN: LocalDev!', sourceKind: 'hn' },
    ])).toBe('LocalDev');
  });

  it('requires words to remain after cleaning', () => {
    expect(linksOnlyHeadline([{ title: "Show HN: You won't believe!!!", sourceKind: 'hn' }, { title: '…', sourceKind: 'rss' }])).toBeUndefined();
    expect(linksOnlyHeadline([])).toBeUndefined();
  });

  it('caps a links-only Headline at 110 characters', () => {
    const title = 'Long descriptive title '.repeat(20);
    expect(linksOnlyHeadline([{ title, sourceKind: 'hn' }])).toBe(title.slice(0, 110));
  });
});
