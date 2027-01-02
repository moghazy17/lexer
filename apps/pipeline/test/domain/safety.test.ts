import { expect, it } from 'vitest';
import {
  countSafetySigns, publishedSafetyDue, unpublishedSafetyDue, passesSafety, SAFETY_ALWAYS_FAILS,
} from '../../src/domain/safety.js';
import type { SafetyFacts, SafetyLimits } from '../../src/domain/safety.js';

const day = 24 * 60 * 60 * 1000;
const now = Date.UTC(2027, 0, 1);
const limits: SafetyLimits = { minAccountDays: 90, minStars: 100, maxForks: 2, maxFollowers: 3 };
const facts: SafetyFacts = {
  repo: 'owner/project', stars: 99, forks: 3, ownerCreatedAt: now - 90 * day,
  ownerFollowers: 4, readme: undefined,
};

it.each([
  ['account age exactly at the minimum', {}, 0],
  ['account age just below the minimum', { ownerCreatedAt: now - 90 * day + 1 }, 1],
  ['stars below the minimum even with few forks', { forks: 2 }, 0],
  ['stars and forks at their limits', { stars: 100, forks: 2 }, 1],
  ['forks above the limit even with enough stars', { stars: 100 }, 0],
  ['followers exactly at the limit', { ownerFollowers: 3 }, 1],
] as const)('counts the signs with %s', (_name, changes, expected) => {
  expect(countSafetySigns({ ...facts, ...changes }, limits, now)).toBe(expected);
});

it.each([
  ['the fake unsloth repo', {
    repo: 'copycat-owner/unsloth', stars: 660, forks: 0, ownerCreatedAt: now - 11 * day,
    ownerFollowers: 3, readme: '# Windows Installer\n<a href="https://copycat-owner.github.io/unsloth/"><img alt="Open reference page"></a>',
  }, 4, false],
  ['an established repo', { stars: 598, forks: 150, ownerCreatedAt: now - 5432 * day, ownerFollowers: 233 }, 0, true],
  ['a real new repo', { stars: 763, forks: 92, ownerCreatedAt: now - 9 * day, ownerFollowers: 2 }, 2, false],
] as const)('counts the signs and decides whether %s passes', (_name, changes, expected, safe) => {
  const signs = countSafetySigns({ ...facts, ...changes }, limits, now);
  expect(signs).toBe(expected);
  expect(passesSafety({ signs, unsafe: false })).toBe(safe);
});

it.each([
  [{ signs: 1, unsafe: false }, true],
  [{ signs: 2, unsafe: false }, false],
  [{ signs: 0, unsafe: true }, false],
] as const)('passes Safety check for %j only when allowed', (evidence, expected) => {
  expect(passesSafety(evidence)).toBe(expected);
});

it.each([
  ['Markdown target with a query', '[Mirror](https://files.example/setup.EXE?build=1#start)'],
  ['HTML target with an unquoted href', '<a href=https://files.example/setup.msi>Mirror</a>'],
  ['multiline HTML anchor', '<a\n href="https://files.example/project">\nDownload\n</a>'],
  ['bare archive URL in prose', 'Mirror: https://files.example/setup.tar.gz.'],
  ['URL with an encoded file extension', '[Mirror](https://files.example/setup%2e%65xe)'],
  ['Markdown download label', '[Download for Linux](https://files.example/project)'],
  ['Markdown download label with a single-quoted link title', "[Download](https://files.example/project 'Linux')"],
  ['Markdown reference link', '[Download][mirror]\n\n[mirror]: https://files.example/project'],
  ['Markdown autolink', '<https://files.example/setup.appimage>'],
  ['Markdown linked image alt text', '[![Download](https://example.com/badge.svg)](https://files.example/project)'],
  ['HTML linked image alt text', '<a href="https://files.example/project"><img alt="Download"></a>'],
  ['HTML anchor text', '<a href="https://files.example/project"><b>Get the installer</b></a>'],
  ['HTML heading above a bare URL', '<h2>Download</h2>\nhttps://files.example/project'],
  ['Setext heading above a Markdown link', 'Installer\n---------\n[Mirror](https://files.example/project)'],
  ['other GitHub releases', '[Mirror](https://github.com/owner/other/releases/download/v1/setup.zip)'],
  ['extensionless link to another repo’s releases', '[Download](https://github.com/owner/other/releases/latest)'],
  ['lookalike registry hostname', '[Download](https://pypi.org.example.com/project/package)'],
  ['multiple mirrors for the same sign', 'https://files.example/a.zip https://example.com/b.deb'],
] as const)('counts one download sign for %s', (_name, readme) => {
  expect(countSafetySigns({ ...facts, readme }, limits, now)).toBe(1);
});

it.each([
  'https://github.com/OWNER/PROJECT/releases/download/v1/setup.zip',
  '/owner/project/releases', 'https://registry.npmjs.org/pkg/-/pkg.tgz', 'https://www.npmjs.com/package/pkg',
  'https://pypi.org/project/pkg/', 'https://files.pythonhosted.org/pkg.whl', 'https://crates.io/crates/pkg',
  'https://hub.docker.com/r/owner/project', 'https://huggingface.co/owner/project/resolve/main/model.zip',
  'https://formulae.brew.sh/formula/pkg', 'https://apps.apple.com/app/id123', 'https://play.google.com/store/apps/details?id=pkg',
  'https://apps.microsoft.com/detail/pkg', 'https://marketplace.visualstudio.com/items?itemName=pkg',
])('allows a download link to %s', url => {
  const readme = `## Download\n[Download](${url})`;
  expect(countSafetySigns({ ...facts, readme }, limits, now)).toBe(0);
});

it.each([
  '# Documentation\n[Guide](https://docs.example/project) [Homepage](https://example.com/)',
  '# Download\n## Documentation\n[Guide](https://docs.example/project)',
  'Set your database password: example. Do not disable antivirus.',
  '[Broken link](https://%/setup.zip)',
  'x'.repeat(50_000) + '\n[Download](https://files.example/setup.exe)',
])('allows ordinary README content (%#)', readme => {
  expect(countSafetySigns({ ...facts, readme }, limits, now)).toBe(0);
});

it.each([
  'Archive password: **1234**',
  'The password for the archive is **1234**.',
  '[Download](https://github.com/owner/project/releases/download/v1/setup.zip)\nPassword: `1234`',
  'Use password hunter2 to extract the archive.',
  'Unzip using password hunter2.',
  'Please **disable** your antivirus before installing.',
  'Temporarily pause Microsoft Defender.',
  'Turn off endpoint security software before running the installer.',
  'Turn your antivirus off before running the installer.',
  'Temporarily disable Windows Security.',
  'Switch off Gatekeeper before opening the installer.',
])('fails the Safety check for %s', readme => {
  const signs = countSafetySigns({ ...facts, readme }, limits, now);
  expect(signs).toBe(SAFETY_ALWAYS_FAILS);
  expect(passesSafety({ signs, unsafe: false })).toBe(false);
});

it.each([
  ['runs of openers and text', '['.repeat(12_500) + '<'.repeat(12_500) + ' '.repeat(12_500) + 'a'.repeat(12_500)],
  ['repeated incomplete links', ('[a](https://files.example "' + '<a href="x" ').repeat(1500).slice(0, 50_000)],
])('checks a hostile README with %s in under 100 ms', (_name, readme) => {
  const started = performance.now();
  const signs = countSafetySigns({ ...facts, readme }, limits, now);
  expect(performance.now() - started).toBeLessThan(100);
  expect(signs).toBe(0);
});

const story = { createdAt: now - 2 * day, lastCheck: undefined };

it.each([
  ['never checked', {}, true],
  ['failed less than a day ago', { lastCheck: { at: now - day + 1, signs: 3 } }, false],
  ['failed exactly a day ago', { lastCheck: { at: now - day, signs: 3 } }, true],
  ['failed and exactly 7 days old', { createdAt: now - 7 * day, lastCheck: { at: now - day, signs: 3 } }, false],
  ['passed a day ago', { lastCheck: { at: now - day, signs: 0 } }, false],
] as const)('checks an unpublished Story again when due (%s)', (_name, changes, due) => {
  const { createdAt, lastCheck } = { ...story, ...changes };
  expect(unpublishedSafetyDue(createdAt, lastCheck, now)).toBe(due);
});

const publishedAt = now - 20 * day;

it.each([
  ['before day 3', 3 * day - 1, 0, false],
  ['at day 3', 3 * day, 0, true],
  ['late for day 3', 4 * day, 0, true],
  ['after its late day-3 check', 5 * day, 4 * day, false],
  ['at day 7 after a late day-3 check', 7 * day, 4 * day, true],
  ['late for both milestones', 8 * day, 0, true],
  ['after a check that was late for both milestones', 9 * day, 8 * day, false],
  ['after its day-7 check', 10 * day, 7 * day, false],
  ['at the end of the retry window', 14 * day, 0, false],
] as const)('checks a Published Story again when due (%s)', (_name, age, checkedAt, due) => {
  const lastCheck = { at: publishedAt + checkedAt, failed: false };
  expect(publishedSafetyDue(publishedAt, lastCheck, publishedAt + age)).toBe(due);
});

it('stops rechecking a Published Story restored by the Admin after a failed Safety check', () => {
  const lastCheck = { at: publishedAt + 3 * day, failed: true };
  expect(publishedSafetyDue(publishedAt, lastCheck, publishedAt + 7 * day)).toBe(false);
});
