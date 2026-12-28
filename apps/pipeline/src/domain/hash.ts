/** 32-bit FNV-1a: a short, stable fingerprint. Not for security. */
export function fnv1a(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

export function fingerprint(text: string): string {
  return fnv1a(text).toString(16).padStart(8, '0');
}
