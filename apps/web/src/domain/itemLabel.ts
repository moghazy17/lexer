export type StoryItem = {
  sourceKind: 'hn' | 'hf_models' | 'hf_papers' | 'rss' | 'x' | 'github';
  sourceKey: string;
  sourceName: string;
  title: string;
  url?: string;
  author?: string;
};

export type ItemLink = {
  label: string;
  sourceName: string;
  href?: string;
  discussionHref?: string;
};

const xHandle = /^[A-Za-z0-9_]{1,15}$/;
const digits = /^[0-9]+$/;

export function itemLink(item: StoryItem): ItemLink {
  if (item.sourceKind === 'x') return xLink(item);
  const href = usableHref(item.url);
  const discussionHref = item.sourceKind === 'hn' && digits.test(item.sourceKey)
    ? `https://news.ycombinator.com/item?id=${item.sourceKey}`
    : undefined;
  if (item.sourceKind === 'hn' && href === undefined && discussionHref !== undefined) {
    return { label: itemLabel(item), sourceName: item.sourceName, href: discussionHref };
  }
  return {
    label: itemLabel(item),
    sourceName: item.sourceName,
    ...(href ? { href } : {}),
    ...(discussionHref ? { discussionHref } : {}),
  };
}

function xLink(item: StoryItem): ItemLink {
  const handle = item.author;
  const label = handle ? `Post by @${handle} on X` : 'Post on X';
  const href = handle && xHandle.test(handle) && digits.test(item.sourceKey)
    ? `https://x.com/${handle}/status/${item.sourceKey}`
    : undefined;
  return { label, sourceName: item.sourceName, ...(href ? { href } : {}) };
}

function itemLabel(item: StoryItem): string {
  if (item.title) return item.title;
  const host = urlHost(item.url);
  return host || item.sourceName;
}

function usableHref(url: string | undefined): string | undefined {
  const parsed = parseHttpUrl(url);
  if (!parsed || parsed.username || parsed.password) return undefined;
  return url;
}

function urlHost(url: string | undefined): string | undefined {
  return parseUrl(url)?.host || undefined;
}

function parseHttpUrl(url: string | undefined): URL | undefined {
  const parsed = parseUrl(url);
  if (!parsed) return undefined;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  return parsed;
}

function parseUrl(url: string | undefined): URL | undefined {
  if (!url) return undefined;
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}
