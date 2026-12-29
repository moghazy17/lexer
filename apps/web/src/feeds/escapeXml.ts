// XML 1.0 leaves out the control characters except tab, line feed and carriage return, U+FFFE, U+FFFF
// and unpaired surrogates. With the u flag the surrogate range matches a lone half only: a pair is one
// code point, which XML allows.
const forbiddenCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu;

/** Makes text safe as XML content or as a double-quoted attribute value. */
export function escapeXml(text: string): string {
  return text
    .replace(forbiddenCharacters, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
