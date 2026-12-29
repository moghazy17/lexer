import { expect, it } from 'vitest';
import { attachLoadMore, type LoadMoreEnv, type LoadMorePage } from '../../src/scripts/loadMoreCore.js';

// A stand-in for the few DOM methods the script uses. Its `href` is the attribute as written,
// where a browser would resolve it to an absolute address.
const focus: { element?: FakeElement } = {};

class FakeClick {
  button = 0;
  metaKey = false;
  ctrlKey = false;
  shiftKey = false;
  altKey = false;
  defaultPrevented = false;

  constructor(overrides: Partial<FakeClick> = {}) {
    Object.assign(this, overrides);
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class FakeElement {
  private parentNode: FakeElement | null = null;
  private onClick: ((event: FakeClick) => unknown) | undefined;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  textContent = '';

  constructor(readonly tag: string, attributes: Record<string, string> = {}) {
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
  }

  get href(): string {
    return this.attributes.get('href') ?? '';
  }

  set href(address: string) {
    this.attributes.set('href', address);
  }

  get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  appendChild(node: FakeElement): FakeElement {
    node.remove();
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }

  matches(selector: string): boolean {
    const [, tag, attribute] = /^([a-z]+)?(?:\[([a-z-]+)\])?$/.exec(selector) ?? [];
    return (tag === undefined || tag === this.tag)
      && (attribute === undefined || this.attributes.has(attribute));
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: 'click', listener: (event: FakeClick) => unknown): void {
    if (type === 'click') this.onClick = listener;
  }

  /** Runs the click listener and, when it loads a page, waits until the load has ended. */
  async click(overrides: Partial<FakeClick> = {}): Promise<FakeClick> {
    const event = new FakeClick(overrides);
    const outcome = this.onClick?.(event);
    if (outcome instanceof Promise) await outcome;
    return event;
  }

  focus(): void {
    focus.element = this;
  }
}

class FakeDocument {
  constructor(readonly body: FakeElement) {}

  querySelector(selector: string): FakeElement | null {
    return this.body.querySelector(selector);
  }
}

function dom<T>(fake: unknown): T {
  return fake as unknown as T;
}

function el(tag: string, attributes: Record<string, string> = {}, ...children: FakeElement[]): FakeElement {
  const element = new FakeElement(tag, attributes);
  for (const child of children) element.appendChild(child);
  return element;
}

function storyRow(id: string): FakeElement {
  return el('li', {}, el('article', { 'data-story-id': id }, el('h2', {}, el('a', { href: `/stories/${id}` }))));
}

function storyList(ids: readonly string[]): FakeElement {
  return el('ol', { 'data-story-list': '' }, ...ids.map(storyRow));
}

/** A page as the script fetches it: its Stories and, unless it is the last page, its own Load more link. */
function nextPage(ids: readonly string[], nextHref?: string): FakeDocument {
  const body = el('body', {}, storyList(ids));
  if (nextHref) body.appendChild(el('a', { 'data-load-more': '', href: nextHref }));
  return new FakeDocument(body);
}

function storyIds(list: FakeElement): (string | null)[] {
  return list.querySelectorAll('[data-story-id]').map(article => article.getAttribute('data-story-id'));
}

function livePage(shown: readonly string[], href: string, env: LoadMoreEnv) {
  const list = storyList(shown);
  const link = el('a', { 'data-load-more': '', href });
  const status = el('p', { 'data-load-status': '', role: 'status' });
  attachLoadMore({ list, link, status } as unknown as LoadMorePage, env);
  return { list, link, status };
}

function environment(options: { document?: FakeDocument; status?: number; failure?: Error; brokenParse?: boolean } = {}) {
  const fetched: string[] = [];
  const parsed: string[] = [];
  const navigated: string[] = [];
  const env: LoadMoreEnv = {
    fetchPage: async href => {
      fetched.push(href);
      if (options.failure) throw options.failure;
      return new Response(pageHtml, { status: options.status ?? 200 });
    },
    parseHtml: html => {
      parsed.push(html);
      if (options.brokenParse) throw new SyntaxError('not HTML');
      return dom<Document>(options.document ?? nextPage([]));
    },
    navigate: href => {
      navigated.push(href);
    },
  };
  return { env, fetched, parsed, navigated };
}

const pageHtml = 'next page html';

it('adds the next page\'s new Stories below, in order, and points the link at the page after', async () => {
  const next = nextPage(['s2', 's3', 's4'], '/page/3');
  const firstNewRow = next.body.querySelectorAll('[data-story-id]')[1]?.parentElement;
  const { env, fetched, parsed, navigated } = environment({ document: next });
  const { list, link, status } = livePage(['s1', 's2'], '/page/2', env);
  link.focus();

  const click = await link.click();

  expect(click.defaultPrevented).toBe(true);
  expect(fetched).toEqual(['/page/2']);
  expect(parsed).toEqual([pageHtml]);
  expect(storyIds(list)).toEqual(['s1', 's2', 's3', 's4']);
  expect(list.children[2]).toBe(firstNewRow);
  expect(firstNewRow?.parentElement).toBe(list);
  expect(link.href).toBe('/page/3');
  expect(link.hasAttribute('aria-disabled')).toBe(false);
  expect(status.textContent).toBe('2 more Stories loaded');
  expect(navigated).toEqual([]);
  expect(focus.element).toBe(link);
});

it('says "1 more Story loaded" for one Story', async () => {
  const { env } = environment({ document: nextPage(['s3'], '/page/3') });
  const { link, status } = livePage(['s1', 's2'], '/page/2', env);

  await link.click();

  expect(status.textContent).toBe('1 more Story loaded');
});

it('says so, and still advances the link, when the page holds nothing new', async () => {
  const { env, navigated } = environment({ document: nextPage(['s2', 's1'], '/page/3') });
  const { list, link, status } = livePage(['s1', 's2'], '/page/2', env);
  link.focus();

  await link.click();

  expect(storyIds(list)).toEqual(['s1', 's2']);
  expect(link.href).toBe('/page/3');
  expect(status.textContent).toBe('No new Stories on this page');
  expect(navigated).toEqual([]);
  expect(focus.element).toBe(link);
});

it('removes the link on the last page and moves focus to the first new Story\'s Headline link', async () => {
  const { env } = environment({ document: nextPage(['s3', 's4']) });
  const { list, link, status } = livePage(['s1', 's2'], '/page/2', env);
  link.focus();

  await link.click();

  expect(link.parentElement).toBeNull();
  expect(status.textContent).toBe('2 more Stories loaded');
  expect(focus.element).toBe(list.querySelectorAll('[data-story-id]')[2]?.querySelector('a'));
});

it('announces loading and ignores further clicks until the page is in', async () => {
  const next = nextPage(['s3'], '/page/3');
  const fetched: string[] = [];
  let respond: (response: Response) => void = () => {};
  const env: LoadMoreEnv = {
    fetchPage: href => {
      fetched.push(href);
      return new Promise<Response>(resolve => {
        respond = resolve;
      });
    },
    parseHtml: () => dom<Document>(next),
    navigate: () => {},
  };
  const { link, status } = livePage(['s1'], '/page/2', env);

  const first = link.click();
  expect(fetched).toEqual(['/page/2']);
  expect(link.getAttribute('aria-disabled')).toBe('true');
  expect(status.textContent).toBe('Loading more Stories');

  const second = await link.click();
  expect(second.defaultPrevented).toBe(true);
  expect(fetched).toHaveLength(1);

  respond(new Response(pageHtml));
  await first;

  expect(link.hasAttribute('aria-disabled')).toBe(false);
  expect(status.textContent).toBe('1 more Story loaded');
});

it.each([
  ['Ctrl', { ctrlKey: true }],
  ['Meta', { metaKey: true }],
  ['Shift', { shiftKey: true }],
  ['Alt', { altKey: true }],
  ['the middle button', { button: 1 }],
  ['the right button', { button: 2 }],
] as const)('leaves a %s click to the browser', async (_name, overrides) => {
  const { env, fetched, navigated } = environment();
  const { list, link, status } = livePage(['s1'], '/page/2', env);

  const click = await link.click(overrides);

  expect(click.defaultPrevented).toBe(false);
  expect(fetched).toEqual([]);
  expect(navigated).toEqual([]);
  expect(status.textContent).toBe('');
  expect(storyIds(list)).toEqual(['s1']);
});

it.each([
  ['the request fails', { failure: new TypeError('Failed to fetch') }],
  ['the page answers 404', { status: 404 }],
  ['the page answers 500', { status: 500 }],
  ['the page cannot be parsed', { brokenParse: true }],
  ['the page has no Story list', { document: new FakeDocument(el('body')) }],
])('goes to the address normally when %s', async (_name, options) => {
  const { env, navigated } = environment(options);
  const { list, link } = livePage(['s1'], '/page/2', env);

  await link.click();

  expect(navigated).toEqual(['/page/2']);
  expect(storyIds(list)).toEqual(['s1']);
  expect(link.href).toBe('/page/2');
});
