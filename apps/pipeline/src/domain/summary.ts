import type { SourceKind, Topic } from './types.js';

interface HeadlineItem { readonly title: string; readonly sourceKind: SourceKind }

export interface SummaryInput {
  readonly items: readonly { readonly title: string; readonly excerpt?: string }[];
  readonly readmeHead?: string;
  readonly modelCardHead?: string;
  readonly topComments?: readonly string[];
}

export interface Summary {
  readonly headline: string;
  readonly summary: string;
  readonly topic: Topic;
  readonly key_names: readonly string[];
}

export type SummaryKind = 'find' | 'other';

const headlineLimits = { min: 8, max: 110 };
const summaryLimits = { min: 40, max: 480 };

export const SUMMARY_FAILURE_REASONS = {
  schema: 'Output does not match the summary schema',
  headline_length: `Headline must be between ${headlineLimits.min} and ${headlineLimits.max} characters`,
  summary_length: `Summary must be between ${summaryLimits.min} and ${summaryLimits.max} characters`,
  sentence_count: 'Summary must contain exactly two sentences',
  find_sentence_count: 'Summary must contain two or three sentences',
  headline_punctuation: 'Headline contains clickbait punctuation',
  headline_copied: 'Headline copies an Item title',
  copied_text: 'Output copies eight consecutive input words',
} as const;

export type SummaryFailureCode = keyof typeof SUMMARY_FAILURE_REASONS;
export type SummaryFailure = { ok: false; code: SummaryFailureCode; reason: string };

function inputTexts(input: SummaryInput): string[] {
  return [
    ...input.items.flatMap(item => [item.title, item.excerpt ?? '']),
    input.readmeHead ?? '', input.modelCardHead ?? '', ...input.topComments ?? [],
  ];
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const segmenter = new Intl.Segmenter('en', { granularity: 'word' });

function copyWords(text: string): { word: string; index: number }[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)).flatMap(({ 0: word, index }) => {
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(word)) return [{ word, index }];
    return Array.from(segmenter.segment(word))
      .filter(part => part.isWordLike)
      .map(part => ({ word: part.segment, index: index + part.index }));
  });
}

const repoPath = /(?<![\w/.-])[a-z\d][\w.-]*\/[a-z\d](?:[\w.-]*[\w-])?/gi;
const exemptSpans = [
  /(?<!\w)v?\d+(?:\.\d+)+(?:[-+][\da-z]+(?:[.+-][\da-z]+)*)?(?!\w)/gi,
  /\b(?:npm install|pnpm (?:add|install)|yarn add|bun add|pip3? install|uv pip install|cargo install|gem install|go install|git clone|docker pull)(?:[ \t]+--?[\w-]+)*[ \t]+[@\w./:-]+(?:@[\w.-]+)?/g,
];

// These words commonly stay lowercase in title case.
const titleConnectives = /^(?:a|an|and|are|as|at|but|by|for|from|in|into|is|nor|of|on|or|over|per|than|the|to|under|up|via|vs|with|without|yet)$/;
// Title case can keep an odd word in lowercase, so one such word must not turn a whole line into sentence case.
const maxNamesPerLowercaseWord = 4;
const lineMarkers = /^(?:[ \t"'“‘]*(?:[#>*+-]+|\d+[.)]))+[ \t]*/;

function sentenceNameOffsets(text: string): number[] {
  const offsets: number[] = [];
  for (const { 0: stretch, index } of protectPeriods(text).matchAll(/[^.!?\r\n]+/g)) {
    const original = text.slice(index, index + stretch.length);
    const markers = original.match(lineMarkers)?.[0].length ?? 0;
    const prose = original.slice(markers);
    const tokens = copyWords(prose);
    const lowercase = tokens.filter(({ word, index }) =>
      /^\p{Ll}[\p{Ll}\p{M}]*$/u.test(word) && !titleConnectives.test(word) && !/['’]/.test(prose.charAt(index - 1)));
    const names = tokens.slice(1).filter(({ word }) => word !== 'I' && /^\p{Lu}/u.test(word));
    if (names.length > lowercase.length * maxNamesPerLowercaseWord) continue;
    offsets.push(...names.map(name => index + markers + name.index));
  }
  return offsets;
}

function exemptWordOffsets(text: string): Set<number> {
  const offsets = new Set(sentenceNameOffsets(text));
  const spans = exemptSpans.flatMap(pattern => Array.from(text.matchAll(pattern)));
  spans.push(...Array.from(text.matchAll(repoPath)).filter(([path]) => /[-\d._A-Z]/.test(path)));
  for (const span of spans) {
    for (const { index } of copyWords(span[0])) offsets.add(span.index + index);
  }
  return offsets;
}

function countedInputWords(input: string): { normalized: string; count: number }[] {
  const exempt = exemptWordOffsets(input);
  return copyWords(input).map(({ word, index }) => ({
    normalized: word.toLowerCase(), count: exempt.has(index) || /\p{N}|^\p{Ll}+\p{Lu}/u.test(word) ? 0 : 1,
  }));
}

function hasCopiedRun(output: readonly string[], input: ReturnType<typeof countedInputWords>): boolean {
  const runLengths = new Uint16Array(output.length + 1);
  for (const { normalized, count } of input) {
    // Walk backwards so each match extends only a run from the previous input word.
    for (let end = output.length; end > 0; end--) {
      const length = output[end - 1] === normalized ? runLengths[end - 1]! + count : 0;
      if (length >= 8) return true;
      runLengths[end] = length;
    }
  }
  return false;
}

function copiesInput(summary: Summary, texts: readonly string[]): boolean {
  const outputWords = [summary.headline, summary.summary, ...summary.key_names]
    .map(text => copyWords(text).map(({ word }) => word.toLowerCase()))
    .filter(output => output.length >= 8);
  if (!outputWords.length) return false;
  return texts.some(text => {
    const inputWords = countedInputWords(text);
    return outputWords.some(output => hasCopiedRun(output, inputWords));
  });
}

function sizedString(raw: unknown, min: number, max: number): raw is string {
  return typeof raw === 'string' && [...raw].length >= min && [...raw].length <= max;
}

function hasSummaryFields(raw: unknown): raw is Summary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const fields = raw as Record<string, unknown>;
  if (Object.keys(fields).length !== 4 || !Object.keys(fields).every(key => ['headline', 'summary', 'topic', 'key_names'].includes(key))) return false;
  return typeof fields.headline === 'string' && typeof fields.summary === 'string'
    && typeof fields.topic === 'string' && ['Models', 'Tools', 'Repos', 'Security', 'Industry'].includes(fields.topic)
    && Array.isArray(fields.key_names) && fields.key_names.length <= 8
    && fields.key_names.every(name => sizedString(name, 1, 60))
    && new Set(fields.key_names).size === fields.key_names.length;
}

function protectPeriods(text: string): string {
  // Preserve periods inside versions, file names and domain names.
  return text
    .replace(/\b(?:e\.g|i\.e|vs|Inc)\./gi, abbreviation => abbreviation.replaceAll('.', '\u0000'))
    .replace(/\b(?:[a-z]\.){2,}/gi, abbreviation => abbreviation.replaceAll('.', '\u0000'))
    .replace(/\.(?=[\p{L}\p{N}])/gu, '\u0000');
}

function sentenceCount(text: string): number {
  return (protectPeriods(text).match(/[^.!?]+(?:[.!?]+|$)/g) ?? [])
    .filter(sentence => /[\p{L}\p{N}]/u.test(sentence)).length;
}

function failure(code: SummaryFailureCode): SummaryFailure {
  return { ok: false, code, reason: SUMMARY_FAILURE_REASONS[code] };
}

export function validateSummary(raw: unknown, input: SummaryInput, kind: SummaryKind):
  { ok: true; summary: Summary } | SummaryFailure {
  if (!hasSummaryFields(raw)) return failure('schema');
  if (!sizedString(raw.headline, headlineLimits.min, headlineLimits.max)) return failure('headline_length');
  if (!sizedString(raw.summary, summaryLimits.min, summaryLimits.max)) return failure('summary_length');
  const sentences = sentenceCount(raw.summary);
  if (sentences !== 2 && !(kind === 'find' && sentences === 3)) {
    return failure(kind === 'find' ? 'find_sentence_count' : 'sentence_count');
  }
  if (/[!?]/.test(raw.headline)) return failure('headline_punctuation');
  if (input.items.some(item => words(item.title).join(' ') === words(raw.headline).join(' '))) {
    return failure('headline_copied');
  }
  const texts = inputTexts(input);
  if (copiesInput(raw, texts)) return failure('copied_text');
  const key_names = raw.key_names.filter(name => texts.some(text => text.toLowerCase().includes(name.toLowerCase())));
  return { ok: true, summary: { ...raw, key_names } };
}

function cleanTitle(title: string): string {
  const cleaned = title.replace(/^\s*(?:Show|Ask) HN:\s*/i, '')
    .replace(/\byou (?:won't|won’t|will not) believe\b/gi, '')
    .replace(/[!?]+/g, '')
    // Shouted words, not acronyms like AI, GPT or LLM: 4+ capitals with no digit or hyphen attached.
    .replace(/(?<![\w-])[A-Z]{4,}(?![\w-])/g, word => word.toLowerCase())
    .replace(/\s+/g, ' ').trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function linksOnlyHeadline(items: readonly HeadlineItem[]): string | undefined {
  let clearest = '';
  let mostWords = 0;
  for (const item of items) {
    if (item.sourceKind === 'x') continue;
    const title = cleanTitle(item.title);
    const wordCount = words(title).length;
    if (wordCount > mostWords) {
      clearest = title;
      mostWords = wordCount;
    }
  }
  return clearest ? [...clearest].slice(0, 110).join('') : undefined;
}

export function linksOnly(input: SummaryInput, items: readonly HeadlineItem[]): Summary | undefined {
  const headline = linksOnlyHeadline(items);
  if (headline === undefined) return undefined;
  return {
    headline,
    summary: '',
    topic: input.modelCardHead ? 'Models' : input.readmeHead ? 'Repos' : 'Tools',
    key_names: [],
  };
}
