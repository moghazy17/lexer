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

function inputTexts(input: SummaryInput): string[] {
  return [
    ...input.items.flatMap(item => [item.title, item.excerpt ?? '']),
    input.readmeHead ?? '', input.modelCardHead ?? '', ...input.topComments ?? [],
  ];
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function eightGrams(text: string): string[] {
  const tokens = words(text);
  return tokens.slice(0, Math.max(0, tokens.length - 7)).map((_, index) => tokens.slice(index, index + 8).join(' '));
}

function sizedString(raw: unknown, min: number, max: number): raw is string {
  return typeof raw === 'string' && [...raw].length >= min && [...raw].length <= max;
}

function isSummary(raw: unknown): raw is Summary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const fields = raw as Record<string, unknown>;
  if (Object.keys(fields).length !== 4 || !Object.keys(fields).every(key => ['headline', 'summary', 'topic', 'key_names'].includes(key))) return false;
  return sizedString(fields.headline, 8, 110) && sizedString(fields.summary, 40, 480)
    && typeof fields.topic === 'string' && ['Models', 'Tools', 'Repos', 'Security', 'Industry'].includes(fields.topic)
    && Array.isArray(fields.key_names) && fields.key_names.length <= 8
    && fields.key_names.every(name => sizedString(name, 1, 60))
    && new Set(fields.key_names).size === fields.key_names.length;
}

function sentenceCount(text: string): number {
  // Protect abbreviation and decimal periods before identifying sentence endings.
  const protectedText = text
    .replace(/\b(?:e\.g|i\.e|vs|Inc)\./gi, abbreviation => abbreviation.replaceAll('.', '\u0000'))
    .replace(/\b(?:[a-z]\.){2,}/gi, abbreviation => abbreviation.replaceAll('.', '\u0000'))
    .replace(/(?<=\d)\.(?=\d)/g, '\u0000');
  return (protectedText.match(/[^.!?]+(?:[.!?]+|$)/g) ?? []).filter(sentence => /[\p{L}\p{N}]/u.test(sentence)).length;
}

export function validateSummary(raw: unknown, input: SummaryInput):
  { ok: true; summary: Summary } | { ok: false; reason: string } {
  if (!isSummary(raw)) return { ok: false, reason: 'Output does not match the summary schema' };
  if (sentenceCount(raw.summary) !== 2) return { ok: false, reason: 'Summary must contain exactly two sentences' };
  if (/[!?]/.test(raw.headline)) return { ok: false, reason: 'Headline contains clickbait punctuation' };
  if (input.items.some(item => words(item.title).join(' ') === words(raw.headline).join(' '))) {
    return { ok: false, reason: 'Headline copies an Item title' };
  }
  const texts = inputTexts(input);
  const copied = new Set(texts.flatMap(eightGrams));
  if ([raw.headline, raw.summary, ...raw.key_names].some(text => eightGrams(text).some(gram => copied.has(gram)))) {
    return { ok: false, reason: 'Output copies eight consecutive input words' };
  }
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
