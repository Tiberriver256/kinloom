const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatArchivalTimestamp(iso: string, includeTime = true): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const month = MONTH_SHORT[date.getUTCMonth()];
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();
  if (!includeTime) {
    return `${month} ${day}, ${year}`;
  }
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day}, ${year} · ${hh}:${mm} UTC`;
}

export function formatExactTimestampTitle(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const month = MONTH_SHORT[date.getUTCMonth()];
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${month} ${day}, ${year}, ${hh}:${mm}:${ss} UTC`;
}

export function middleTruncateId(value: string, maxLength = 28): string {
  if (maxLength < 9 || value.length <= maxLength) {
    return value;
  }
  const headLength = Math.ceil((maxLength - 1) * 0.56);
  const tailLength = maxLength - 1 - headLength;
  return `${value.slice(0, headLength)}…${value.slice(-tailLength)}`;
}
