import type { APIRoute } from 'astro';
import { siteOrigin } from '@lexer/shared';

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
