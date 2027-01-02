import type { Ms } from './types.js';

export const SAFETY_ALWAYS_FAILS = 9;

export interface SafetyFacts {
  readonly stars: number;
  readonly forks: number;
  readonly ownerCreatedAt: Ms;
  readonly ownerFollowers: number;
  readonly readme: string | undefined;
  readonly repo: string;
}

export interface SafetyLimits {
  readonly minAccountDays: number;
  readonly minStars: number;
  readonly maxForks: number;
  readonly maxFollowers: number;
}

export interface SafetyEvidence {
  readonly signs: number;
  readonly unsafe: boolean;
}

export interface SafetyResult { readonly at: Ms; readonly signs: number }

export const DAY_MS = 24 * 60 * 60 * 1000;
export const SAFETY_FAIL_SIGNS = 2;
export const SAFETY_FIRST_RECHECK_MS = 3 * DAY_MS;
export const SAFETY_LAST_RECHECK_MS = 7 * DAY_MS;
export const SAFETY_PUBLISHED_WINDOW_MS = 14 * DAY_MS;
export const SAFETY_README_LIMIT = 50_000;
const INSTALLER_OR_ARCHIVE = /\.(?:exe|msi|msix|msixbundle|msp|dmg|pkg|zip|rar|7z|apk|aab|deb|rpm|appimage|appx|appxbundle|snap|flatpak|flatpakref|tar|tgz|tbz2?|txz|gz|bz2|xz|zst|cab|iso|jar|whl)$/i;
const DOWNLOAD_LABEL = /\b(?:downloads?|installers?)\b/i;
const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'npmjs.com', 'www.npmjs.com', 'registry.npmjs.org',
  'pypi.org', 'www.pypi.org', 'files.pythonhosted.org',
  'crates.io', 'www.crates.io', 'static.crates.io',
  'hub.docker.com', 'registry-1.docker.io',
  'huggingface.co', 'hf.co',
  'brew.sh', 'formulae.brew.sh',
  'apps.apple.com', 'itunes.apple.com', 'apps.microsoft.com',
  'play.google.com', 'marketplace.visualstudio.com',
]);

const referenceDefinition = /^ {0,3}\[([^[\]]+)\]:[ \t]+<?([^\s<>]+)/;
const markdownLabel = /(?<image>!)?\[(?:!\[(?<alt>[^[\]]*)\]\([ \t]*[^()[\]]*\)|(?<label>[^[\]]*))\]/;
const markdownTarget = /(?:\([ \t]*<?(?<target>[^\s<>()[\]]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*\)|\[(?<reference>[^[\]]*)\])/;
const htmlTag = /<(?<closing>\/)?(?<tag>[a-z][a-z\d-]*)(?=[\s/>])(?<attrs>[^<>]*)>/;
const bareUrl = /(?<bare>https?:\/\/[^\s<>"'()[\]]+)/;
// Each token stops at its own delimiters so malformed openers cannot rescan the README.
const linkTokens = new RegExp([markdownLabel.source + markdownTarget.source, htmlTag.source, bareUrl.source].join('|'), 'gi');

function htmlAttributes(attrs: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of attrs.matchAll(
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g,
  )) {
    const key = name!.toLowerCase();
    if (!values.has(key)) values.set(key, doubleQuoted ?? singleQuoted ?? unquoted ?? '');
  }
  return values;
}

function isDownload(target: string, repoUrl: URL, downloadLabel: boolean): boolean {
  const url = URL.parse(target, repoUrl.href);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return false;
  if (TRUSTED_DOWNLOAD_HOSTS.has(url.hostname)) return false;
  const path = url.pathname.toLowerCase();
  const ownReleases = repoUrl.pathname.toLowerCase() + 'releases';
  if (url.hostname === 'github.com' && (path === ownReleases || path.startsWith(ownReleases + '/'))) return false;
  const decodedPath = path.replace(/%([\da-f]{2})/g, (_escape, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return INSTALLER_OR_ARCHIVE.test(decodedPath) ||
    (downloadLabel && (url.hostname !== 'github.com' || /^\/[^/]+\/[^/]+\/releases(?:\/|$)/.test(path)));
}

function referenceKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

function readmeReferences(lines: readonly string[]): Map<string, string> {
  const references = new Map<string, string>();
  for (const line of lines) {
    const definition = referenceDefinition.exec(line);
    if (!definition) continue;
    const key = referenceKey(definition[1]!);
    if (!references.has(key)) references.set(key, definition[2]!);
  }
  return references;
}

function headingOnLine(line: string, next: string): string | undefined {
  return /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line)?.[1] ??
    /<h[1-6]\b[^<>]*>([^<>]*)<\/h[1-6][ \t]*>/i.exec(line)?.[1] ??
    (/^ {0,3}(?:=+|-+)[ \t]*$/.test(next) && line.trim() ? line : undefined);
}

interface ReadmeLink {
  target: string;
  downloadLabel: boolean;
}

function* readmeLinks(readme: string): Generator<ReadmeLink> {
  const tags = new RegExp(htmlTag.source, 'gi');
  const lines = readme.replace(tags, tag => tag.replace(/\r?\n/g, ' ')).split(/\r?\n/);
  const references = readmeReferences(lines);
  let headingSaysDownload = false;
  let anchor: ReadmeLink | undefined;
  for (const [index, line] of lines.entries()) {
    const heading = headingOnLine(line, lines[index + 1] ?? '');
    if (heading !== undefined) headingSaysDownload = DOWNLOAD_LABEL.test(heading);
    if (referenceDefinition.test(line)) continue;
    let previousEnd = 0;
    for (const token of line.matchAll(linkTokens)) {
      const { tag, closing, attrs, image, alt, label, reference, target, bare } = token.groups!;
      if (anchor && DOWNLOAD_LABEL.test(line.slice(previousEnd, token.index))) anchor.downloadLabel = true;
      previousEnd = token.index + token[0].length;
      if (tag?.toLowerCase() === 'a') {
        if (anchor) yield anchor;
        const href = closing ? undefined : htmlAttributes(attrs!).get('href');
        anchor = href ? { target: href, downloadLabel: headingSaysDownload } : undefined;
      } else if (anchor) {
        if (tag?.toLowerCase() === 'img' && DOWNLOAD_LABEL.test(htmlAttributes(attrs!).get('alt') ?? '')) {
          anchor.downloadLabel = true;
        }
      } else if (!image) {
        const href = target ?? (bare?.replace(/(?<![.,;!?])[.,;!?]+$/, '')) ??
          (reference !== undefined ? references.get(referenceKey(reference || label || alt || '')) : undefined);
        if (href) yield { target: href, downloadLabel: headingSaysDownload || DOWNLOAD_LABEL.test(alt ?? label ?? '') };
      }
    }
    if (anchor && DOWNLOAD_LABEL.test(line.slice(previousEnd))) anchor.downloadLabel = true;
  }
  if (anchor) yield anchor;
}

const securitySoftware = /(?:anti[ -]?virus|(?:windows |microsoft )?defender|windows security|anti[ -]?malware|security (?:software|programs?|tools?|protection)|(?:real[ -]time|virus) protection|firewall|gatekeeper|smartscreen)/;
const securityAction = /(?:disable|pause|deactivate|turn off|switch off|shut off)/;
const qualifiers = /(?: [\w'-]{1,35}){0,5} /;
const negation = /\b(?:(do not|don't|never|not) (?:temporarily )?)?/;
const securityInstructions = new RegExp(negation.source + '(?:' +
  securityAction.source + qualifiers.source + securitySoftware.source + '\\b|' + /(?:turn|switch|shut)/.source +
  qualifiers.source + securitySoftware.source + ' off\\b)', 'gi');

function givesDownloadPassword(prose: string): boolean {
  const password = /\b(?:pass(?:word|code)(?: (?:for|to) (?:[\w-]{1,35} ){0,5}[\w-]{1,35})? *(?:[:=]| is\b) *|(?:use|using|with|enter) (?:the )?pass(?:word|code) +)\S/gi;
  const downloadContext = /\b(?:download(?:s|ed)?|installers?|archives?|extract(?:ing)?|unzip|unpack|zip|rar|7z)\b/i;
  for (const match of prose.matchAll(password)) {
    // A project may document credentials unrelated to a download.
    if (downloadContext.test(prose.slice(Math.max(0, match.index - 160), match.index + 160))) return true;
  }
  return false;
}

function hasAlwaysFailSign(readme: string): boolean {
  const prose = readme.replace(/<\/?(?:b|strong|em|i|code)>|[*_\x60~]+/gi, '').replace(/\s+/g, ' ');
  for (const [, negated] of prose.matchAll(securityInstructions)) {
    if (!negated) return true;
  }
  return givesDownloadPassword(prose);
}

export function countSafetySigns(facts: SafetyFacts, limits: SafetyLimits, now: Ms): number {
  const readme = facts.readme?.slice(0, SAFETY_README_LIMIT) ?? '';
  if (hasAlwaysFailSign(readme)) return SAFETY_ALWAYS_FAILS;
  let signs = Number(now - facts.ownerCreatedAt < limits.minAccountDays * DAY_MS)
    + Number(facts.stars >= limits.minStars && facts.forks <= limits.maxForks)
    + Number(facts.ownerFollowers <= limits.maxFollowers);
  const repoUrl = new URL('https://github.com/' + facts.repo + '/');
  for (const link of readmeLinks(readme)) {
    if (!isDownload(link.target, repoUrl, link.downloadLabel)) continue;
    signs++;
    break;
  }
  return signs;
}

export function passesSafety({ signs, unsafe }: SafetyEvidence): boolean {
  return !unsafe && signs < SAFETY_FAIL_SIGNS;
}

export function unpublishedSafetyDue(createdAt: Ms, lastCheck: SafetyResult | undefined, now: Ms): boolean {
  return !lastCheck || (lastCheck.signs >= SAFETY_FAIL_SIGNS && now - createdAt < SAFETY_LAST_RECHECK_MS &&
    now - lastCheck.at >= DAY_MS);
}

export function publishedSafetyDue(publishedAt: Ms, lastCheck: { at: Ms; failed: boolean } | undefined, now: Ms): boolean {
  if (now >= publishedAt + SAFETY_PUBLISHED_WINDOW_MS) return false;
  if (lastCheck && lastCheck.at > publishedAt && lastCheck.failed) return false;
  const dayThree = publishedAt + SAFETY_FIRST_RECHECK_MS;
  const daySeven = publishedAt + SAFETY_LAST_RECHECK_MS;
  const checkedAt = lastCheck?.at ?? -Infinity;
  const dueAt = checkedAt < dayThree ? dayThree : daySeven;
  return checkedAt < daySeven && now >= dueAt;
}
