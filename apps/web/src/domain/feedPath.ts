import type { Topic } from '@lexer/shared';

export type FeedView = { tab: 'hot' | 'latest'; topic?: Topic; page: number };

/** Every Topic, in the order the Topic chips show them. */
export const TOPICS: readonly Topic[] = ['Models', 'Tools', 'Repos', 'Security', 'Industry'];

const maxPage = 100000;
const dayMs = 24 * 60 * 60 * 1000;
const pagePattern = /^[1-9][0-9]*$/;
const dayPattern = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

export function feedPath(view: FeedView): string {
  const tab = view.tab === 'latest' ? '/latest' : '';
  const topic = view.topic ? `/topics/${view.topic.toLowerCase()}` : '';
  const page = view.page === 1 ? '' : `/page/${view.page}`;
  return `${tab}${topic}${page}` || '/';
}

export function parsePage(value: string): number | undefined {
  if (!pagePattern.test(value)) return undefined;
  const page = Number(value);
  return page <= maxPage ? page : undefined;
}

export function parseTopic(value: string): Topic | undefined {
  return TOPICS.find(topic => topic.toLowerCase() === value);
}

export function parseDay(value: string): { start: number; end: number } | undefined {
  if (!dayPattern.test(value)) return undefined;
  const start = Date.parse(`${value}T00:00:00Z`);
  // V8 rolls an impossible day into the next month instead of refusing it, so the day is read back.
  if (Number.isNaN(start) || !new Date(start).toISOString().startsWith(value)) return undefined;
  return { start, end: start + dayMs };
}

export function archivePath(parts: { day: string; topic?: Topic }): string {
  const topic = parts.topic ? `/${parts.topic.toLowerCase()}` : '';
  return `/archive/${parts.day}${topic}`;
}

export function parseFeedPath(pathname: string): FeedView | undefined {
  if (pathname === '/') return { tab: 'hot', page: 1 };
  const parts = pathname.split('/').filter(part => part !== '');
  let index = 0;
  let tab: FeedView['tab'] = 'hot';
  if (parts[0] === 'latest') {
    tab = 'latest';
    index = 1;
  }
  if (parts.length === index) return tab === 'latest' ? { tab, page: 1 } : undefined;

  let topic: Topic | undefined;
  if (parts[index] === 'topics') {
    topic = parseTopic(parts[index + 1] ?? '');
    if (!topic) return undefined;
    index += 2;
    if (parts.length === index) return { tab, topic, page: 1 };
  }

  if (parts[index] === 'page' && parts.length === index + 2) {
    const page = parsePage(parts[index + 1] ?? '');
    if (page === undefined) return undefined;
    return topic ? { tab, topic, page } : { tab, page };
  }
  return undefined;
}
