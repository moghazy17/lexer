import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

export type AccessSettings = Pick<Cloudflare.Env, 'ACCESS_TEAM_DOMAIN' | 'ACCESS_ADMIN_AUD' | 'ADMIN_EMAIL'>;

const maxTokenAge = 24 * 60 * 60;
let teamKeys: { issuer: string; resolve: ReturnType<typeof createRemoteJWKSet> } | undefined;

function accessIssuer(domain: string): string | undefined {
  const url = URL.parse(domain);
  if (!url || (domain !== url.origin && domain !== `${url.origin}/`)) return;
  if (url.protocol === 'https:') return url.origin;
  // HTTP is limited to loopback for Playwright's local key server. It cannot reach a public host.
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) return url.origin;
}

function keysFor(issuer: string) {
  if (teamKeys?.issuer !== issuer) {
    const resolve = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), { timeoutDuration: 2000 });
    teamKeys = { issuer, resolve };
  }
  return teamKeys.resolve;
}

function refuse(reason: string): false {
  console.warn(`Admin access refused: ${reason}`);
  return false;
}

async function verifyAssertion(token: string, issuer: string, audience: string, adminEmail: string): Promise<boolean> {
  const currentDate = new Date();
  const { payload } = await jwtVerify(token, keysFor(issuer), {
    algorithms: ['RS256'],
    issuer,
    audience,
    requiredClaims: ['exp', 'nbf', 'email'],
    clockTolerance: 60,
    maxTokenAge,
    currentDate,
  });
  const { aud, email, exp, nbf, iat } = payload;
  if (Array.isArray(aud) && aud.length !== 1) return refuse('audience');
  if (iat === undefined || ![iat, exp, nbf].every(Number.isFinite)) return refuse('time');
  if (Math.floor(currentDate.getTime() / 1000) - iat > maxTokenAge) return refuse('age');
  if (typeof email !== 'string' || email.trim().toLowerCase() !== adminEmail) return refuse('email');
  return true;
}

export async function verifyAdmin(request: Request, settings: AccessSettings): Promise<boolean> {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (token === null) return false;
  if (!token) return refuse('empty-assertion');
  const domain = settings.ACCESS_TEAM_DOMAIN?.trim();
  const audience = settings.ACCESS_ADMIN_AUD;
  const email = settings.ADMIN_EMAIL?.trim().toLowerCase();
  if (!domain || !audience?.trim() || !email) return refuse('settings');
  const issuer = accessIssuer(domain);
  if (!issuer) return refuse('team-domain');
  try {
    return await verifyAssertion(token, issuer, audience, email);
  } catch (error) {
    return refuse(error instanceof errors.JOSEError ? error.code : 'verification-error');
  }
}
