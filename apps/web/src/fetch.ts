import { env } from 'cloudflare:workers';
import { verifyAdmin, type AccessSettings } from './admin/access';
import { isAdminPath, withResponseHeaders } from './responseHeaders';

export async function refuseRequest(request: Request, settings: AccessSettings): Promise<Response | undefined> {
  const { origin, pathname } = new URL(request.url);
  const readOnly = request.method === 'GET' || request.method === 'HEAD';
  const originRefused = !readOnly && (origin === 'null' || request.headers.get('Origin') !== origin);
  if (originRefused || (isAdminPath(pathname) && !await verifyAdmin(request, settings))) {
    return withResponseHeaders(request, new Response('Forbidden', { status: 403 }));
  }
}

/** `astro dev` puts styles inline. The built Worker drops this call. */
function allowDevStyles(response: Response): void {
  const policy = response.headers.get('Content-Security-Policy') ?? '';
  response.headers.set('Content-Security-Policy', policy.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"));
}

export default {
  async fetch(request: Request): Promise<Response> {
    const refusal = await refuseRequest(request, env);
    if (refusal) return refusal;
    const { astro, FetchState } = await import('astro/fetch');
    const state = new FetchState(request);
    // A page must finish rendering before its cache policy and status go out.
    state.streaming = false;
    const response = withResponseHeaders(request, await astro(state));
    if (import.meta.env.DEV) allowDevStyles(response);
    return response;
  },
};
