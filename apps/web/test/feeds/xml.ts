import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { expect } from 'vitest';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: name => name === 'item' || name === 'url' || name === 'sitemap',
});

/** Characters XML 1.0 does not allow in a document. */
export const forbiddenXmlCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;

/** Parses XML and fails the test when the document is not well-formed. */
export function parseXml<T>(xml: string): T {
  expect(XMLValidator.validate(xml), xml).toBe(true);
  return parser.parse(xml) as T;
}
