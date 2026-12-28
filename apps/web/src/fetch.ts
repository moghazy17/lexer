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

export default {
  async fetch(request: Request): Promise<Response> {
    const refusal = await refuseRequest(request, env);
    if (refusal) return refusal;
    const { astro, FetchState } = await import('astro/fetch');
    const state = new FetchState(request);
    // A page must finish rendering before its cache policy and status go out.
    state.streaming = false;
    return withResponseHeaders(request, await astro(state));
  },
};
