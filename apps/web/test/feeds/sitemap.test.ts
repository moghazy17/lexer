import { expect, it } from 'vitest';
import { renderSitemap, renderSitemapIndex } from '../../src/feeds/sitemap.js';
import { forbiddenXmlCharacters, parseXml } from './xml.js';

interface SitemapDocument {
  urlset: { xmlns: string; url: { loc: string; lastmod?: string }[] };
}

interface SitemapIndexDocument {
  sitemapindex: { xmlns: string; sitemap: { loc: string }[] };
}

const lastModified = Date.UTC(2026, 11, 28, 10, 30, 5);
const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';

it('is a sitemap in the sitemaps.org namespace', () => {
  const xml = renderSitemap([{ path: '/' }]);

  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(parseXml<SitemapDocument>(xml).urlset.xmlns).toBe(namespace);
});

it('gives every path its absolute address under lexer.news', () => {
  const { urlset } = parseXml<SitemapDocument>(renderSitemap([
    { path: '/' },
    { path: '/latest' },
    { path: '/topics/security' },
    { path: '/archive/2026-12-27' },
  ]));

  expect(urlset.url).toEqual([
    { loc: 'https://lexer.news/' },
    { loc: 'https://lexer.news/latest' },
    { loc: 'https://lexer.news/topics/security' },
    { loc: 'https://lexer.news/archive/2026-12-27' },
  ]);
});

it('adds lastmod in UTC when a time is given and leaves it out otherwise', () => {
  const { urlset } = parseXml<SitemapDocument>(renderSitemap([
    { path: '/', lastModified },
    { path: '/about' },
  ]));

  expect(urlset.url).toEqual([
    { loc: 'https://lexer.news/', lastmod: '2026-12-28T10:30:05.000Z' },
    { loc: 'https://lexer.news/about' },
  ]);
});

it('escapes an address and drops characters XML forbids', () => {
  const xml = renderSitemap([{ path: '/a&b\u0001' }]);

  expect(xml).not.toMatch(forbiddenXmlCharacters);
  expect(xml).toContain('<loc>https://lexer.news/a&amp;b</loc>');
  expect(parseXml<SitemapDocument>(xml).urlset.url).toEqual([{ loc: 'https://lexer.news/a&b' }]);
});

it('is a sitemap index in the sitemaps.org namespace', () => {
  const xml = renderSitemapIndex(['/sitemaps/pages.xml']);

  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(parseXml<SitemapIndexDocument>(xml).sitemapindex.xmlns).toBe(namespace);
});

it('lists every sitemap file by its absolute address, in the order given', () => {
  const { sitemapindex } = parseXml<SitemapIndexDocument>(renderSitemapIndex([
    '/sitemaps/pages.xml',
    '/sitemaps/stories-1.xml',
    '/sitemaps/stories-2.xml',
  ]));

  expect(sitemapindex.sitemap.map(sitemap => sitemap.loc)).toEqual([
    'https://lexer.news/sitemaps/pages.xml',
    'https://lexer.news/sitemaps/stories-1.xml',
    'https://lexer.news/sitemaps/stories-2.xml',
  ]);
});
