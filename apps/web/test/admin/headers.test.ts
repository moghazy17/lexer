import { expect, it } from 'vitest';
import { isAdminPath, withResponseHeaders } from '../../src/responseHeaders';

it.each([
  ['/admin', true],
  ['/AdMiN/merge', true],
  ['///admin//actions', true],
  ['/%61dmin%2fmerge', true],
  ['/%252f%2561dmin', true],
  ['/%5cadmin', true],
  ['/topics%2f..%2fadmin', true],
  ['/topics%5c..%5cadmin', true],
  ['/topics/%252e%252e/%61dmin', true],
  ['/topics%2fmodels/%252e%252e/admin', true],
  ['/%2561dmin%252factions', true],
  ['/ad%09min', true],
  ['/admin%20', true],
  ['/admin%3fstate=pinned', true],
  ['/admin%23actions', true],
  ['/admin%3bignored', true],
  ['/admin/%zz', true],
  ['/topics/AdMiN%zz', true],
  ['/%E0%A4%A', false],
  ['/page/2%20', false],
  ['/stories/s_x%20', false],
  ['/page/%zz', false],
  ['/page/2%3fextra', false],
  ['/stories/s_x%23extra', false],
  ['/administrator', false],
  ['/stories/admin', false],
  ['/stories/s_01JG3Q6V8ZK4T0M2R9XW5BHDNE', false],
] as const)('classifies %s as an Admin address: %s', (pathname, admin) => {
  expect(isAdminPath(pathname)).toBe(admin);
});

it.each([
  ['GET', '/', 200],
  ['HEAD', '/', 200],
  ['GET', '/page/1', 301],
  ['GET', '/missing', 404],
  ['GET', '/page/2%20', 404],
  ['GET', '/stories/s_x%20', 404],
  ['GET', '/feed.xml', 200],
  ['GET', '/feed.json', 200],
] as const)('%s %s (%i) allows at most 60 seconds at Cloudflare', (method, pathname, status) => {
  const request = new Request(`https://lexer.news${pathname}`, { method });
  const original = status === 301
    ? Response.redirect('https://lexer.news/', 301)
    : new Response(null, { status, headers: { 'Cloudflare-CDN-Cache-Control': 'no-store' } });
  const response = withResponseHeaders(request, original);

  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-cache');
  expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe('max-age=30, stale-if-error=30');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Location')).toBe(original.headers.get('Location'));
});

it.each([
  ['GET', '/admin', 200],
  ['HEAD', '///%2541dmin//actions', 404],
  ['GET', '/ADMIN/', 301],
  ['POST', '/', 200],
  ['OPTIONS', '/', 204],
  ['GET', '/', 500],
  ['GET', '/', 503],
  ['GET', '/', 302],
  ['GET', '/', 403],
  ['GET', '/page/%zz', 400],
] as const)('%s %s (%i) disallows storage', (method, pathname, status) => {
  const request = new Request(`https://lexer.news${pathname}`, { method });
  const headers = withResponseHeaders(request, new Response(null, {
    status,
    headers: { 'Cache-Control': 'max-age=7200', 'Cloudflare-CDN-Cache-Control': 'max-age=7200' },
  })).headers;

  expect(headers.get('Cache-Control')).toBe('no-store');
  expect(headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
});

it('restricts content, referrers and framing on an error response', () => {
  const request = new Request('https://lexer.news/');
  const { headers } = withResponseHeaders(request, new Response(null, { status: 503 }));

  expect(headers.get('Content-Security-Policy')?.split('; ')).toEqual([
    "default-src 'none'",
    "script-src 'self' https://static.cloudflareinsights.com",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ]);
  expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
  expect(headers.get('X-Frame-Options')).toBe('DENY');
  expect(headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
});
