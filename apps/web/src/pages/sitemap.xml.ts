import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { renderSitemapIndex } from '../feeds/sitemap.js';
import { countSitemapFiles } from '../store/readerStories.js';

const headers = { 'Content-Type': 'application/xml; charset=utf-8' };

export const GET: APIRoute = async () => {
  const count = await countSitemapFiles(env.DB);
  const paths = ['/sitemaps/pages.xml'];
  for (let n = 1; n <= count; n += 1) {
    paths.push(`/sitemaps/stories-${n}.xml`);
  }
  return new Response(renderSitemapIndex(paths), { headers });
};
