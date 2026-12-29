const securityHeaders = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self' https://static.cloudflareinsights.com",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
};

const adminPrefix = /^\/+admin(?:[/;]|$)/i;

function reachesAdmin(pathname: string, decode: (path: string) => string): boolean {
  for (let depth = 0; depth <= 10; depth++) {
    const path = pathname.replaceAll('\\', '/').replace(/\/{2,}/g, '/');
    if (adminPrefix.test(path) || adminPrefix.test(new URL(`https://lexer.news/${path}`).pathname)) return true;
    let decoded: string;
    try {
      decoded = decode(pathname);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return /admin/i.test(pathname);
    }
    if (decoded === pathname) return false;
    pathname = decoded;
  }
  return /admin/i.test(pathname);
}

export function isAdminPath(pathname: string): boolean {
  // Astro 7.5 uses repeated decodeURI. Preserve the guard for encoded
  // separators as well, since decoding those can change which segment a '..' removes.
  return reachesAdmin(pathname, decodeURI) || reachesAdmin(pathname, decodeURIComponent);
}

export function withResponseHeaders(request: Request, response: Response): Response {
  const readerCache = (request.method === 'GET' || request.method === 'HEAD')
    && [200, 301, 404].includes(response.status)
    && !isAdminPath(new URL(request.url).pathname);
  const cacheControl = readerCache ? 'no-cache' : 'no-store';
  try {
    response.headers.set('Cache-Control', cacheControl);
  } catch (error) {
    // Redirects can have immutable headers. Keep Astro's response identity otherwise for cookies.
    if (!(error instanceof TypeError)) throw error;
    response = new Response(response.body, response);
    response.headers.set('Cache-Control', cacheControl);
  }
  for (const [name, header] of Object.entries(securityHeaders)) response.headers.set(name, header);
  response.headers.set('Cloudflare-CDN-Cache-Control', readerCache ? 'max-age=30, stale-if-error=30' : 'no-store');
  return response;
}

