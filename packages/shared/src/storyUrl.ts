export const siteOrigin = 'https://lexer.news';
const storyIdPattern = /^s_[0-9A-HJKMNP-TV-Z]{26}$/;

/** True for an id exactly as stored: `s_` plus a 26-character ULID (ADR-0012). */
export function isStoryId(value: string): boolean {
  return storyIdPattern.test(value);
}

export function storyPath(id: string): string {
  if (!isStoryId(id)) throw new Error(`Not a Story id: ${id}`);
  return `/stories/${id}`;
}

export function storyUrl(id: string): string {
  return `${siteOrigin}${storyPath(id)}`;
}
