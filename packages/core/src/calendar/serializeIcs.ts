/**
 * Pure RFC 5545 `VCALENDAR` (`text/calendar; charset=utf-8`) serializer for
 * recurring annual family milestones.
 */

import { lastDayOfMonth } from '../edtf/calendar.js';
import type { CalendarMilestone, CalendarMilestoneCategory } from './extractMilestones.js';

export interface SerializeMilestonesToIcsOptions {
  /** Human-readable calendar name (`X-WR-CALNAME`). */
  readonly calendarName: string;
  /** Canonical archive origin (e.g. `https://archive.example.org`). */
  readonly siteOrigin: string;
  /** Deterministic UTC timestamp used for `DTSTAMP` (defaults to `2026-01-01T00:00:00Z`). */
  readonly dtstampDate?: Date | undefined;
}

const CATEGORY_LABELS: Readonly<Record<CalendarMilestoneCategory, string>> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  memorial: 'Memorial',
};

const UTF8_ENCODER = new TextEncoder();

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Escapes RFC 5545 TEXT property values (`\`, `;`, `,`, and newlines).
 */
export function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\r\n', '\\n')
    .replaceAll('\r', '\\n')
    .replaceAll('\n', '\\n')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,');
}

/**
 * Folds a single RFC 5545 content line so no line exceeds 75 UTF-8 octets,
 * inserting `CRLF + SPACE` continuations on UTF-8 code-point boundaries.
 */
export function foldIcsLine(line: string): string {
  if (UTF8_ENCODER.encode(line).byteLength <= 75) {
    return line;
  }
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = UTF8_ENCODER.encode(ch).byteLength;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = 74; // Continuation lines start with a leading SPACE (1 octet)
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join('\r\n ');
}

function formatUtcTimestamp(date: Date): string {
  return [
    pad4(date.getUTCFullYear()),
    pad2(date.getUTCMonth() + 1),
    pad2(date.getUTCDate()),
    'T',
    pad2(date.getUTCHours()),
    pad2(date.getUTCMinutes()),
    pad2(date.getUTCSeconds()),
    'Z',
  ].join('');
}

function nextCalendarDateYyyymmdd(year: number, month: number, day: number): string {
  const maxDay = lastDayOfMonth(year, month);
  if (day < maxDay) {
    return `${pad4(year)}${pad2(month)}${pad2(day + 1)}`;
  }
  if (month < 12) {
    return `${pad4(year)}${pad2(month + 1)}01`;
  }
  return `${pad4(year + 1)}0101`;
}

function extractUidHost(siteOrigin: string): string {
  try {
    const parsed = new URL(siteOrigin);
    if (parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // Fall through to safe fallback host
  }
  return 'kinloom.local';
}

function normalizeOrigin(siteOrigin: string): string {
  const trimmed = siteOrigin.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === trimmed.length ? trimmed : trimmed.slice(0, end);
}

function buildCanonicalUrl(origin: string, canonicalPath: string): string {
  const path = canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`;
  return origin ? `${origin}${path}` : path;
}

/**
 * Serializes extracted {@link CalendarMilestone} records into an RFC 5545
 * `VCALENDAR` document with stable `UID` values, `RRULE:FREQ=YEARLY`, and canonical archive links.
 */
export function serializeMilestonesToIcs(
  milestones: readonly CalendarMilestone[],
  options: SerializeMilestonesToIcsOptions
): string {
  const cleanOrigin = normalizeOrigin(options.siteOrigin);
  const uidHost = extractUidHost(cleanOrigin);
  const dtstamp = formatUtcTimestamp(options.dtstampDate ?? new Date(Date.UTC(2026, 0, 1, 0, 0, 0)));
  const calName = options.calendarName.trim() || 'Family Archive Milestones';

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kinloom//Family Archive Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  for (const milestone of milestones) {
    const dtstart = `${pad4(milestone.originYear)}${pad2(milestone.month)}${pad2(milestone.day)}`;
    const dtend = nextCalendarDateYyyymmdd(milestone.originYear, milestone.month, milestone.day);
    const canonicalUrl = buildCanonicalUrl(cleanOrigin, milestone.canonicalPath);
    const uid = `kinloom-${milestone.id}@${uidHost}`;
    const description = `${milestone.summary}\nView in archive: ${canonicalUrl}`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART;VALUE=DATE:${dtstart}`);
    lines.push(`DTEND;VALUE=DATE:${dtend}`);
    lines.push('RRULE:FREQ=YEARLY');
    lines.push(`SUMMARY:${escapeIcsText(milestone.title)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    lines.push(`URL:${canonicalUrl}`);
    lines.push(`CATEGORIES:${CATEGORY_LABELS[milestone.category]}`);
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');

  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
