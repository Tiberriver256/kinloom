/**
 * Middle-truncates long invite or deep-link URLs with a single Unicode horizontal ellipsis (`…`, U+2026)
 * so both the origin/host and the trailing invite token or `?next=` target remain legible at a glance.
 */
export function middleTruncateUrl(url: string, maxChars = 46): string {
  const clean = url.trim();
  if (clean.length <= maxChars || maxChars < 12) {
    return clean;
  }
  const headLen = Math.ceil((maxChars - 1) * 0.56);
  const tailLen = Math.max(8, maxChars - 1 - headLen);
  return `${clean.slice(0, headLen)}…${clean.slice(clean.length - tailLen)}`;
}
