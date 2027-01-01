import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from 'jose';
import { verifyAdmin } from '../../src/admin/access';
import { refuseRequest } from '../../src/fetch';

const team = 'https://team.example';
const audience = 'admin-app';
const email = 'admin@example.test';
const settings = {
  ACCESS_TEAM_DOMAIN: team,
  ACCESS_ADMIN_AUD: audience,
  ADMIN_EMAIL: email,
};
const assertion = 'Cf-Access-Jwt-Assertion';
let signingKeys: Awaited<ReturnType<typeof generateKeyPair>>;
let unrelatedKeys: Awaited<ReturnType<typeof generateKeyPair>>;
let publicJwk: Awaited<ReturnType<typeof exportJWK>>;
let fetchKeys: ReturnType<typeof stubKeyEndpoint>;

function stubKeyEndpoint() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === `${team}/cdn-cgi/access/certs`) return Response.json({ keys: [publicJwk] });
    throw new TypeError('Key endpoint unavailable');
  });
}

beforeAll(async () => {
  [signingKeys, unrelatedKeys] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('RS256')]);
  publicJwk = { ...await exportJWK(signingKeys.publicKey), kid: 'signing-key' };
});

beforeEach(() => {
  fetchKeys = stubKeyEndpoint();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function claims(overrides: JWTPayload = {}): JWTPayload {
  const now = Math.floor(Date.now() / 1000);
  return { iss: team, aud: [audience], email, nbf: now - 10, iat: now - 10, exp: now + 300, ...overrides };
}

function signedToken(overrides?: JWTPayload, kid = 'signing-key', key = signingKeys.privateKey) {
  return new SignJWT(claims(overrides)).setProtectedHeader({ alg: 'RS256', kid }).sign(key);
}

function request(token?: string, path = '/admin') {
  return new Request(`https://lexer.news${path}`, { headers: token === undefined ? {} : { [assertion]: token } });
}

it('accepts an Admin token and reuses the team keys across requests', async () => {
  const token = await signedToken({ email: ' ADMIN@Example.Test ' });
  const requests = [request(token), request(await signedToken())];
  for (const adminRequest of requests) expect(await verifyAdmin(adminRequest, settings)).toBe(true);
  expect(fetchKeys).toHaveBeenCalledTimes(1);
});

it('uses only the Access assertion header', async () => {
  const token = await signedToken();
  const adminRequest = new Request('https://lexer.news/admin', {
    headers: { Authorization: `Bearer ${token}`, Cookie: `CF_Authorization=${token}` },
  });
  expect(await verifyAdmin(adminRequest, settings)).toBe(false);
});

it.each([
  ['garbage', () => 'garbage'],
  ['an empty assertion', () => ''],
  ['alg none', () => new UnsecuredJWT(claims()).encode()],
  ['HS256 signed with the public key', async () => new SignJWT(claims())
    .setProtectedHeader({ alg: 'HS256', kid: 'signing-key' })
    .sign(new TextEncoder().encode(await exportSPKI(signingKeys.publicKey)))],
  ['the wrong signing key', () => signedToken({}, 'signing-key', unrelatedKeys.privateKey)],
  ['an unknown kid', () => signedToken({}, 'unknown')],
])('refuses %s', async (_reason, token) => {
  expect(await verifyAdmin(request(await token()), settings)).toBe(false);
});

it.each([
  ['another issuer', () => ({ iss: 'https://other-team.example' })],
  ["a tester's audience", () => ({ aud: ['tester-app'] })],
  ['two other audiences', () => ({ aud: ['tester-app', 'other-app'] })],
  ["a tester's email on both sign-ins", () => ({ aud: ['tester-app', audience], email: 'reader@example.test' })],
  ['another email', () => ({ email: 'reader@example.test' })],
  ['no email', () => ({ email: undefined })],
  ['no expiry', () => ({ exp: undefined })],
  ['no not-before time', () => ({ nbf: undefined })],
  ['no issued-at time', () => ({ iat: undefined })],
  ['an expiry past the tolerance', () => ({ exp: Math.floor(Date.now() / 1000) - 61 })],
  ['a not-before time past the tolerance', () => ({ nbf: Math.floor(Date.now() / 1000) + 61 })],
  ['an age over 24 hours', () => ({ iat: Math.floor(Date.now() / 1000) - 86_401 })],
] satisfies [string, () => JWTPayload][])('refuses a signed token with %s', async (_reason, overrides) => {
  expect(await verifyAdmin(request(await signedToken(overrides())), settings)).toBe(false);
});

// Seen in production: after a sign-in to the site and to /admin, the token named both applications.
it('accepts the Admin after they signed in to the site as well', async () => {
  const token = await signedToken({ aud: ['tester-app', audience] });
  expect(await verifyAdmin(request(token), settings)).toBe(true);
});

it('allows clock skew within 60 seconds', async () => {
  const now = Math.floor(Date.now() / 1000);
  expect(await verifyAdmin(request(await signedToken({ exp: now - 30 })), settings)).toBe(true);
  expect(await verifyAdmin(request(await signedToken({ nbf: now + 30 })), settings)).toBe(true);
});

it.each(['ACCESS_TEAM_DOMAIN', 'ACCESS_ADMIN_AUD', 'ADMIN_EMAIL'] as const)('refuses missing or blank %s', async (key) => {
  const adminRequest = request(await signedToken());
  expect(await verifyAdmin(adminRequest, { ...settings, [key]: undefined })).toBe(false);
  expect(await verifyAdmin(adminRequest, { ...settings, [key]: '  ' })).toBe(false);
});

it('refuses when the key endpoint is unreachable', async () => {
  const issuer = 'https://unreachable.example';
  const token = await signedToken({ iss: issuer });
  expect(await verifyAdmin(request(token), { ...settings, ACCESS_TEAM_DOMAIN: issuer })).toBe(false);
  expect(fetchKeys).toHaveBeenCalledWith(`${issuer}/cdn-cgi/access/certs`, expect.anything());
});

it('times out when the key endpoint stalls', async () => {
  const issuer = 'https://stalled.example';
  fetchKeys.mockImplementationOnce((_url, options) => {
    const signal = options?.signal;
    if (!signal) throw new Error('Expected the key request to have an abort signal');
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const token = await signedToken({ iss: issuer });
  await expect(verifyAdmin(request(token), { ...settings, ACCESS_TEAM_DOMAIN: issuer })).resolves.toBe(false);
  const signal = fetchKeys.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(true);
});

it.each(['http://team.example', `${team}/not-an-origin`])('refuses the team domain %s before fetching keys', async (issuer) => {
  const token = await signedToken({ iss: issuer });
  expect(await verifyAdmin(request(token), { ...settings, ACCESS_TEAM_DOMAIN: issuer })).toBe(false);
  expect(fetchKeys).not.toHaveBeenCalled();
});

it.each(['http://localhost:8123', 'http://127.0.0.1:8123'])('accepts a local key server at %s', async (issuer) => {
  fetchKeys.mockResolvedValueOnce(Response.json({ keys: [publicJwk] }));
  const token = await signedToken({ iss: issuer });
  expect(await verifyAdmin(request(token), { ...settings, ACCESS_TEAM_DOMAIN: issuer })).toBe(true);
  expect(fetchKeys).toHaveBeenCalledWith(`${issuer}/cdn-cgi/access/certs`, expect.anything());
});

it('returns the same protected 403 for a missing and a forged assertion', async () => {
  const forgedToken = await signedToken({}, 'signing-key', unrelatedKeys.privateKey);
  const missing = await refuseRequest(request(), settings);
  const forged = await refuseRequest(request(forgedToken), settings);
  expect(missing?.status).toBe(403);
  expect(forged?.status).toBe(403);
  expect(await missing?.text()).toBe('Forbidden');
  expect(await forged?.text()).toBe('Forbidden');
  expect(forged && [...forged.headers]).toEqual(missing && [...missing.headers]);
  expect(missing?.headers.get('Cache-Control')).toBe('no-store');
  expect(missing?.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
  expect(missing?.headers.get('X-Content-Type-Options')).toBe('nosniff');
});

it.each([
  '/admin/', '/admin/actions', '/admin/missing', '//admin', '/Admin', '/%61dmin', '/x/../admin', '/admin;x',
  '///admin//actions', '/%61dmin%2fmerge', '/%252f%2561dmin', '/%5cadmin', '/topics%2f..%2fadmin',
  '/topics%5c..%5cadmin', '/topics/%252e%252e/%61dmin', '/topics%2fmodels/%252e%252e/admin',
  '/%2561dmin%252factions', '/ad%09min', '/admin%20', '/admin%3fstate=pinned', '/admin%23actions', '/admin%3bignored',
  '/admin/%zz', '/topics/AdMiN%zz',
])(
  'refuses the Admin address %s without an assertion',
  async (path) => {
    expect((await refuseRequest(request(undefined, path), settings))?.status).toBe(403);
  },
);

it.each(['/', '/page/2%20', '/stories/s_x%20', '/page/%zz', '/page/2%3fextra', '/stories/s_x%23extra'])(
  'lets the reader address %s continue to routing',
  async (path) => {
    expect(await refuseRequest(request(undefined, path), settings)).toBeUndefined();
  },
);

it('lets a verified Admin request continue to routing', async () => {
  expect(await refuseRequest(request(await signedToken()), settings)).toBeUndefined();
});

it.each([
  ['POST', 'https://other.example'],
  ['PUT', 'null'],
  ['OPTIONS', undefined],
  ['DELETE', 'https://lexer.news/'],
] as const)('refuses %s with Origin %s even with a valid Admin assertion', async (method, origin) => {
  const headers = new Headers({ [assertion]: await signedToken() });
  if (origin !== undefined) headers.set('Origin', origin);
  const adminRequest = new Request('https://lexer.news/admin/actions', { method, headers });
  const readerRequest = new Request('https://lexer.news/', { method, headers });
  expect((await refuseRequest(adminRequest, settings))?.status).toBe(403);
  expect((await refuseRequest(readerRequest, settings))?.status).toBe(403);
});

it.each(['https://lexer.news', 'http://localhost:4321'])('allows the exact site Origin %s', async (origin) => {
  const adminRequest = new Request(`${origin}/admin/actions`, {
    method: 'POST',
    headers: { Origin: origin, [assertion]: await signedToken() },
  });
  expect(await refuseRequest(adminRequest, settings)).toBeUndefined();
});
