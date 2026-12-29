import { siteOrigin } from '@lexer/shared';
import { escapeXml } from './escapeXml.js';
import type { SitemapEntry } from './types.js';

const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';

/** A sitemap file: one entry per path, in the order given. */
export function renderSitemap(entries: readonly SitemapEntry[]): string {
  const urls = entries.map(entry => {
    const lines = ['  <url>', `    <loc>${escapeXml(siteOrigin + entry.path)}</loc>`];
    if (entry.lastModified !== undefined) {
      lines.push(`    <lastmod>${new Date(entry.lastModified).toISOString()}</lastmod>`);
    }
    lines.push('  </url>');
    return lines.join('\n');
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="${namespace}">
${urls.join('\n')}
</urlset>
`;
}

/** A sitemap index file naming the sitemap files at the given paths. */
export function renderSitemapIndex(paths: readonly string[]): string {
  const sitemaps = paths
    .map(path => `  <sitemap>\n    <loc>${escapeXml(siteOrigin + path)}</loc>\n  </sitemap>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="${namespace}">
${sitemaps}
</sitemapindex>
`;
}
