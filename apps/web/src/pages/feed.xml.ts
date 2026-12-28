import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { renderRss } from '../feeds/rss.js';
import { listRecent } from '../store/readerStories.js';

const feedLimit = 50;
const headers = { 'Content-Type': 'application/rss+xml; charset=utf-8' };

export const GET: APIRoute = async () => {
  const stories = await listRecent(env.DB, feedLimit);
  return new Response(renderRss(stories), { headers });
};

export const HEAD: APIRoute = async (context) => {
  const response = await GET(context);
  return new Response(null, { status: response.status, headers: response.headers });
};
