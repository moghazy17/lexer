import type { APIRoute } from 'astro';
import { siteOrigin } from '../feeds/site.js';

const body = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /admin',
  '',
  `Sitemap: ${siteOrigin}/sitemap.xml`,
  '',
].join('\n');

const headers = { 'Content-Type': 'text/plain; charset=utf-8' };

export const GET: APIRoute = () => new Response(body, { headers });
export const HEAD: APIRoute = () => new Response(null, { headers });
