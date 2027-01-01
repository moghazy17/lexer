type SecretRange = readonly [start: number, end: number];

const secretPatterns = [
  /https?:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[^\s"'<>]+/gi,
  /\bBearer[ \t]+[A-Za-z0-9._~+\/-]+=*/gi,
  /\b(?:sk-|ghp_|github_pat_|hf_)[A-Za-z0-9_-]+/g,
  /([?&](?:key|token|api[_-]?key|access[_-]?token)=)[^&#\s"'<>]+/gi,
];

function secretRanges(text: string, knownSecrets: readonly string[]): SecretRange[] {
  const ranges: SecretRange[] = [];
  for (const pattern of secretPatterns) {
    for (const match of text.matchAll(pattern)) {
      ranges.push([match.index + (match[1]?.length ?? 0), match.index + match[0].length]);
    }
  }
  for (const secret of knownSecrets) {
    if (secret.length < 4) continue;
    for (let start = text.indexOf(secret); start !== -1; start = text.indexOf(secret, start + 1)) {
      ranges.push([start, start + secret.length]);
    }
  }
  return ranges.sort(([start], [otherStart]) => start - otherStart);
}

export function redactSecrets(text: string, knownSecrets: readonly string[], maxLength = 300): string {
  let redacted = '';
  let cursor = 0;
  // Match the original text so overlapping credentials cannot hide each other's remaining characters.
  for (const [start, end] of secretRanges(text, knownSecrets)) {
    if (end <= cursor) continue;
    if (start >= cursor) redacted += text.slice(cursor, start) + '[redacted]';
    cursor = end;
  }
  return (redacted + text.slice(cursor)).slice(0, maxLength);
}
