export interface LoadMorePage {
  /** `ol[data-story-list]`: the Stories shown so far. */
  list: Element;
  /** `a[data-load-more]`: the link to the next page. */
  link: HTMLAnchorElement;
  /** `p[data-load-status]`: the line that tells screen readers what happened. */
  status: Element;
}

/** What the browser provides, passed in so the logic can run without one. */
export interface LoadMoreEnv {
  fetchPage(href: string): Promise<Response>;
  parseHtml(html: string): Document;
  navigate(href: string): void;
}

type ListedStory = { id: string; item: Element };

/** Makes the Load more link add the next page's Stories in place. Without scripts it stays a normal link. */
export function attachLoadMore(page: LoadMorePage, env: LoadMoreEnv): void {
  page.link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    return loadMore(page, env);
  });
}

async function loadMore(page: LoadMorePage, env: LoadMoreEnv): Promise<void> {
  if (page.link.hasAttribute('aria-disabled')) return;
  const href = page.link.href;
  page.link.setAttribute('aria-disabled', 'true');
  page.status.textContent = 'Loading more Stories';

  const next = await fetchPage(href, env);
  const incoming = next === null ? null : next.querySelector('[data-story-list]');
  if (next === null || incoming === null) {
    env.navigate(href);
    return;
  }

  const shown = new Set(listedStories(page.list).map(story => story.id));
  const added: Element[] = [];
  for (const story of listedStories(incoming)) {
    if (shown.has(story.id)) continue;
    page.list.appendChild(story.item);
    added.push(story.item);
  }
  page.link.removeAttribute('aria-disabled');
  page.status.textContent = added.length === 0
    ? 'No new Stories on this page'
    : `${added.length} more ${added.length === 1 ? 'Story' : 'Stories'} loaded`;

  const nextHref = next.querySelector('[data-load-more]')?.getAttribute('href') ?? null;
  if (nextHref === null) {
    page.link.remove();
    added[0]?.querySelector<HTMLElement>('a')?.focus();
  } else {
    page.link.href = nextHref;
  }
}

/** The next page, or null when it could not be fetched and parsed. */
async function fetchPage(href: string, env: LoadMoreEnv): Promise<Document | null> {
  try {
    const response = await env.fetchPage(href);
    if (response.status !== 200) return null;
    return env.parseHtml(await response.text());
  } catch {
    return null;
  }
}

/** Every Story under a list, in order: its id and the list item that holds it. */
function listedStories(list: Element): ListedStory[] {
  const stories: ListedStory[] = [];
  for (const article of list.querySelectorAll('[data-story-id]')) {
    const id = article.getAttribute('data-story-id');
    const item = article.parentElement;
    if (id !== null && item) stories.push({ id, item });
  }
  return stories;
}
