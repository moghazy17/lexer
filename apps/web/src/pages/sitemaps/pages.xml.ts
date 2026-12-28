import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { archivePath, feedPath, TOPICS } from '../../domain/feedPath.js';
import { renderSitemap } from '../../feeds/sitemap.js';
import { listArchiveDays } from '../../store/readerStories.js';

const headers = { 'Content-Type': 'application/xml; charset=utf-8' };

const fixedPaths: readonly string[] = [
  feedPath({ tab: 'hot', page: 1 }),
  feedPath({ tab: 'latest', page: 1 }),
  ...TOPICS.flatMap(topic => [
    feedPath({ tab: 'hot', topic, page: 1 }),
    feedPath({ tab: 'latest', topic, page: 1 }),
  ]),
  '/archive',
  '/about',
  '/privacy',
];

export const GET: APIRoute = async () => {
  const days = await listArchiveDays(env.DB);
  const entries = [
    ...fixedPaths.map(path => ({ path })),
    ...days.map(({ day }) => ({ path: archivePath({ day }) })),
  ];
  return new Response(renderSitemap(entries), { headers });
};

export const HEAD: APIRoute = async (context) => {
  const response = await GET(context);
  return new Response(null, { status: response.status, headers: response.headers });
};
