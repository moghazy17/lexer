import { XMLValidator } from 'fast-xml-parser';

/**
 * Shrinks a Source's real responses to what a public fixture may hold. Pure functions: no network and no file
 * system, so the recorder runs them in Node and the tests in workerd.
 *
 * JSON fields are allow-listed. Anything not named here is dropped, whatever an API adds later. A feed keeps its
 * real XML instead, so the adapter still meets the feed's quirks; there, the elements that hold article text,
 * people and media are removed.
 */

export interface RecordedFixture {
  readonly recordedAt: string;
  /** The body per URL: parsed for JSON Sources, the XML text for a feed. */
  readonly responses: Readonly<Record<string, unknown>>;
}

const RECORDS_KEPT = 3;
const HN_ITEMS_KEPT = 5;
const TEXT_LIMIT = 100;

type Fields = readonly string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The object, or an error: a response of another shape means the API changed, and the recording must stop. */
function object(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${what}: expected an object`);
  return value;
}

function list(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what}: expected a list`);
  return value;
}

/** The first `limit` characters by code point, so a surrogate pair is never cut in half. */
function cut(text: string, limit: number): string {
  return Array.from(text).slice(0, limit).join('');
}

/** A copy holding only the named fields, each only while its value is a primitive. Anything else is dropped. */
function allowList(value: unknown, fields: Fields): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(fields
    .filter((field) => value[field] === null || ['string', 'number', 'boolean'].includes(typeof value[field]))
    .map((field): [string, unknown] => [field, value[field]]));
}

const HN_ITEM_FIELDS: Fields = ['id', 'type', 'title', 'url', 'time', 'score', 'descendants', 'dead', 'deleted'];

/** No `by`, `kids` or `text`. A missing Item is `null` in the real API and stays so, for the adapter to count. */
export function sanitizeHnItem(item: unknown): unknown {
  return item === null ? null : allowList(item, HN_ITEM_FIELDS);
}

/** The first ids of topstories.json. The recording reads exactly these Items. */
export function sanitizeHnTopStories(ids: unknown): readonly number[] {
  return list(ids, 'hn topstories').slice(0, HN_ITEMS_KEPT).map((id) => {
    if (typeof id !== 'number') throw new Error('hn topstories: expected ids');
    return id;
  });
}

const HF_MODEL_FIELDS: Fields = ['id', 'likes', 'createdAt'];

/** The first models, without their cards. */
export function sanitizeHfModels(body: unknown): readonly Record<string, unknown>[] {
  return list(body, 'hf-models').slice(0, RECORDS_KEPT).map((model) => allowList(model, HF_MODEL_FIELDS));
}

const PAPER_FIELDS: Fields = ['id', 'title', 'upvotes', 'publishedAt', 'githubRepo'];

/** The first papers of one day: no authors, abstract or ai_summary. */
export function sanitizeHfPapers(body: unknown): readonly { readonly paper: Record<string, unknown> }[] {
  return list(body, 'hf-papers').slice(0, RECORDS_KEPT).map((daily) => ({ paper: allowList(object(daily, 'hf-papers day').paper, PAPER_FIELDS) }));
}

const REPO_FIELDS: Fields = ['full_name', 'html_url', 'created_at', 'stargazers_count', 'description'];

/** The first repos of a search page, each description cut to 100 characters. */
export function sanitizeGithubSearch(body: unknown): { readonly items: readonly Record<string, unknown>[] } {
  return {
    items: list(object(body, 'github search').items, 'github search items').slice(0, RECORDS_KEPT).map((repo) => {
      const kept = allowList(repo, REPO_FIELDS);
      return typeof kept.description === 'string' ? { ...kept, description: cut(kept.description, TEXT_LIMIT) } : kept;
    }),
  };
}

const TWEET_FIELDS: Fields = ['id', 'created_at'];
const METRIC_FIELDS: Fields = ['like_count', 'retweet_count', 'repost_count'];

/** A post keeps its id, a text cut, its date, its public counts and its expanded links. `includes`, `meta`, mentions and annotations go. */
export function sanitizeXPosts(body: unknown): { readonly data: readonly Record<string, unknown>[] } {
  return {
    data: list(object(body, 'x posts').data, 'x posts').map((tweet) => {
      const post = object(tweet, 'x post');
      if (typeof post.text !== 'string') throw new Error('x post: expected text');
      const urls = post.entities === undefined ? [] : list(object(post.entities, 'x entities').urls ?? [], 'x urls');
      return {
        ...allowList(post, TWEET_FIELDS),
        text: cut(post.text, TEXT_LIMIT),
        public_metrics: allowList(post.public_metrics, METRIC_FIELDS),
        ...(urls.length ? { entities: { urls: urls.map((entry) => allowList(entry, ['expanded_url'])) } } : {}),
      };
    }),
  };
}

const REMOVED_ELEMENTS: ReadonlySet<string> = new Set(['content:encoded', 'content', 'author', 'dc:creator', 'image']);
const ENTRY_ELEMENTS: ReadonlySet<string> = new Set(['item', 'entry']);
const CHANNEL_ELEMENTS: ReadonlySet<string> = new Set(['channel']);
const SUMMARY_ELEMENTS: ReadonlySet<string> = new Set(['description', 'summary']);
const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

interface ElementNode {
  readonly kind: 'element';
  /** The opening tag. */
  readonly raw: string;
  readonly name: string;
  readonly children: XmlNode[];
  /** The closing tag; empty for a self-closing element. */
  close: string;
}

interface OtherNode {
  readonly kind: 'text' | 'cdata' | 'comment' | 'pi' | 'doctype';
  readonly raw: string;
}

type XmlNode = ElementNode | OtherNode;

function element(node: XmlNode, names: ReadonlySet<string>): boolean {
  return node.kind === 'element' && names.has(node.name);
}

/** The node's XML: the source text of everything it holds. */
function source(node: XmlNode): string {
  return node.kind === 'element' ? node.raw + node.children.map(source).join('') + node.close : node.raw;
}

/** Reads a start tag up to its `>`, ignoring those inside quoted attribute values. */
function readTag(xml: string, start: number): { end: number; name: string; selfClosing: boolean } {
  let quote = '';
  let last = '';
  for (let index = start + 1; index < xml.length; index += 1) {
    const char = xml.charAt(index);
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') {
      const name = /^[^\s/>]+/.exec(xml.slice(start + 1, index))?.[0];
      if (!name) throw new Error(`feed: empty tag at ${start}`);
      return { end: index, name, selfClosing: last === '/' };
    } else if (!/\s/.test(char)) last = char;
  }
  throw new Error('feed: unterminated tag');
}

/** The end of a `<!` declaration: the first `>` outside quotes and outside an internal `[...]` subset. */
function declarationEnd(xml: string, start: number): number {
  let quote = '';
  let depth = 0;
  for (let index = start + 2; index < xml.length; index += 1) {
    const char = xml.charAt(index);
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '[') depth += 1;
    else if (char === ']') depth -= 1;
    else if (char === '>' && depth === 0) return index + 1;
  }
  throw new Error('feed: unterminated declaration');
}

/**
 * Splits XML into a tree that keeps the source text of every node, so whatever is not removed or cut comes out
 * byte for byte. Throws on unbalanced markup instead of guessing.
 */
function parseXml(xml: string): readonly XmlNode[] {
  const document: ElementNode = { kind: 'element', raw: '', name: '', children: [], close: '' };
  const open: ElementNode[] = [document];
  let index = 0;
  while (index < xml.length) {
    const parent = open[open.length - 1]!;
    const start = xml.indexOf('<', index);
    if (start < 0) {
      parent.children.push({ kind: 'text', raw: xml.slice(index) });
      break;
    }
    if (start > index) parent.children.push({ kind: 'text', raw: xml.slice(index, start) });
    const wrapped = (kind: 'cdata' | 'comment' | 'pi', head: string, tail: string): void => {
      const end = xml.indexOf(tail, start + head.length);
      if (end < 0) throw new Error(`feed: unterminated ${head}`);
      index = end + tail.length;
      parent.children.push({ kind, raw: xml.slice(start, index) });
    };
    if (xml.startsWith('<!--', start)) wrapped('comment', '<!--', '-->');
    else if (xml.startsWith(CDATA_OPEN, start)) wrapped('cdata', CDATA_OPEN, CDATA_CLOSE);
    else if (xml.startsWith('<?', start)) wrapped('pi', '<?', '?>');
    else if (xml.startsWith('</', start)) {
      const end = xml.indexOf('>', start);
      if (end < 0 || parent === document || parent.name !== xml.slice(start + 2, end).trim()) throw new Error(`feed: unbalanced closing tag at ${start}`);
      parent.close = xml.slice(start, end + 1);
      open.pop();
      index = end + 1;
    } else if (xml.startsWith('<!', start)) {
      const end = declarationEnd(xml, start);
      parent.children.push({ kind: 'doctype', raw: xml.slice(start, end) });
      index = end;
    } else {
      const tag = readTag(xml, start);
      const child: ElementNode = { kind: 'element', raw: xml.slice(start, tag.end + 1), name: tag.name, children: [], close: '' };
      parent.children.push(child);
      index = tag.end + 1;
      if (!tag.selfClosing) open.push(child);
    }
  }
  if (open.length !== 1) throw new Error(`feed: <${open[open.length - 1]!.name}> is never closed`);
  return document.children;
}

/** The five XML entities and character references: all a feed may use without a DOCTYPE. */
function decode(text: string): string {
  const named: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  return text.replace(/&(#x[\da-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_match, entity: string): string => {
    if (/^#x/i.test(entity)) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return named[entity.toLowerCase()] ?? entity;
  });
}

/** The content of a description or summary, cut to 100 characters. Escaped text stays escaped and CDATA stays CDATA. */
function shorten(children: readonly XmlNode[]): XmlNode {
  if (children.every((child) => child.kind === 'text')) {
    // An entity cut in half (`&#x27` without its `;`) would not be XML, so the cut backs off to before it.
    return { kind: 'text', raw: cut(children.map((child) => child.raw).join(''), TEXT_LIMIT).replace(/&[^&;]*$/, '') };
  }
  const content = children.map((child): string => {
    if (child.kind === 'cdata') return child.raw.slice(CDATA_OPEN.length, -CDATA_CLOSE.length);
    if (child.kind === 'element') return source(child);
    return child.kind === 'text' ? decode(child.raw) : '';
  }).join('');
  return { kind: 'cdata', raw: `${CDATA_OPEN}${cut(content, TEXT_LIMIT).replaceAll(CDATA_CLOSE, ']]]]><![CDATA[>')}${CDATA_CLOSE}` };
}

/**
 * Keeps the first three entries, removes the named elements wherever they are and cuts every description and
 * summary. Entries are direct children of the root (Atom, RSS 1.0) or of its channel (RSS 2.0).
 */
function shrink(node: XmlNode, entriesBelow: boolean): XmlNode | undefined {
  if (node.kind !== 'element') return node;
  if (REMOVED_ELEMENTS.has(node.name) || node.name.startsWith('media:')) return undefined;
  const kept: XmlNode[] = [];
  let entries = 0;
  for (const child of node.children) {
    const shrunk = shrink(child, element(child, CHANNEL_ELEMENTS));
    if (!shrunk || (entriesBelow && element(shrunk, ENTRY_ELEMENTS) && ++entries > RECORDS_KEPT)) {
      // The indentation before a dropped element would stay behind, once per dropped element.
      const last = kept[kept.length - 1];
      if (last?.kind === 'text' && !last.raw.trim()) kept.pop();
      continue;
    }
    kept.push(shrunk);
  }
  return { ...node, children: SUMMARY_ELEMENTS.has(node.name) ? [shorten(kept)] : kept };
}

/**
 * A feed keeps its real XML, with its first three Items, without content:encoded, content, author, dc:creator,
 * media:* and image elements, and with every description or summary cut to 100 characters. The result is checked
 * to be well-formed XML.
 */
export function sanitizeRss(xml: string): string {
  const result = parseXml(xml).flatMap((node): readonly XmlNode[] => {
    const kept = shrink(node, true);
    return kept ? [kept] : [];
  }).map(source).join('');
  if (XMLValidator.validate(result) !== true) throw new Error('feed: the sanitized XML is not well-formed');
  return result;
}
