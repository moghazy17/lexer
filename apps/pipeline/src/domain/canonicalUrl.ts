const githubPaths = new Set([
  'topics', 'features', 'orgs', 'settings', 'search', 'collections', 'marketplace',
  'login', 'signup', 'explore', 'trending', 'sponsors', 'organizations', 'users',
  'enterprise', 'about', 'pricing', 'security', 'site', 'notifications', 'pulls',
  'issues', 'codespaces', 'new', 'account', 'apps', 'contact', 'readme',
]);
const hfPaths = new Set(['papers', 'datasets', 'spaces', 'blog', 'docs', 'models', 'organizations', 'settings', 'login', 'join', 'api']);

export interface CanonicalIdentity {
  readonly canonicalUrl?: string;
  readonly repo?: string;
  readonly hfModel?: string;
}

export function canonicalize(input: string): CanonicalIdentity {
  let url: URL;
  try {
    url = new URL(input);
  } catch (error) {
    if (error instanceof TypeError) return {};
    throw error;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return {};
  normalizeUrl(url);
  const canonicalUrl = url.toString().replace(/\/(?=\?|$)/, '');
  return { canonicalUrl, ...extractIdentity(url) };
}

function normalizeUrl(url: URL): void {
  url.hostname = url.hostname.replace(/^www\./, '');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || /^(ref|ref_src|fbclid|gclid|si)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'arxiv.org') {
    url.pathname = url.pathname.replace(/^\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/, '/abs/$1');
  }
}

function extractIdentity(url: URL): Omit<CanonicalIdentity, 'canonicalUrl'> {
  const [owner, name] = url.pathname.slice(1).toLowerCase().split('/');
  if (!owner || !name) return {};
  if (url.hostname === 'github.com' && !githubPaths.has(owner)
    && /^[a-z0-9-]+$/.test(owner) && /^[a-z0-9_.-]+$/.test(name)) {
    return { repo: `${owner}/${name}` };
  }
  if (url.hostname === 'huggingface.co' && !hfPaths.has(owner)
    && /^[a-z0-9_.-]+$/.test(owner) && /^[a-z0-9_.-]+$/.test(name)) {
    return { hfModel: `${owner}/${name}` };
  }
  return {};
}
