import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { storyPath } from '@lexer/shared';
import { parsePage } from '../../domain/feedPath.js';
import { renderSitemap } from '../../feeds/sitemap.js';
import { listSitemapStories } from '../../store/readerStories.js';

const xmlHeaders = { 'Content-Type': 'application/xml; charset=utf-8' };
const notFoundHeaders = { 'Content-Type': 'text/plain; charset=utf-8' };

export const GET: APIRoute = async ({ params }) => {
  const page = parsePage(params.n ?? '');
  if (page === undefined) {
    return new Response('Not Found', { status: 404, headers: notFoundHeaders });
  }
  const stories = await listSitemapStories(env.DB, page);
  if (stories.length === 0) {
    return new Response('Not Found', { status: 404, headers: notFoundHeaders });
  }
  const entries = stories.map(story => ({
    path: storyPath(story.id),
    lastModified: story.lastActivityAt,
  }));
  return new Response(renderSitemap(entries), { headers: xmlHeaders });
};

export const HEAD: APIRoute = async (context) => {
  const response = await GET(context);
  return new Response(null, { status: response.status, headers: response.headers });
};
