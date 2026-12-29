import type { Place } from '@kinloom/core';
import { LINEAGE_GROUP_LABELS } from './vocabulary.js';

const GENERIC_SUBDIVISION_RE = /^(Township|J Twp|Justice Precinct|District|Precinct|Ward)\b/i;
const SUFFIX_RE = /^(Jr\.?|Sr\.?|II|III|IV)$/i;
const QUOTED_NICKNAME_SEGMENT_RE = /(?:"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|\([^)]*\))/g;
const EDGE_QUOTE_PUNCT_RE = /^["'“”‘’«»()[\]]+|["'“”‘’«»()[\]]+$/g;

function abbreviateMiddleTokens(middleTokens: readonly string[]): string[] {
  const withoutNicknames = middleTokens.join(' ').replace(QUOTED_NICKNAME_SEGMENT_RE, ' ').trim();
  if (withoutNicknames.length === 0) {
    return [];
  }
  const initials: string[] = [];
  for (const token of withoutNicknames.split(/\s+/)) {
    const cleaned = token.replace(EDGE_QUOTE_PUNCT_RE, '');
    if (cleaned.length > 0) {
      initials.push(`${cleaned[0]}.`);
    }
  }
  return initials;
}

/** Format an internal lineage_group slug into a human-readable archival label. */
export function formatLineageGroupLabel(group: string): string {
  const mapped = LINEAGE_GROUP_LABELS[group];
  if (mapped) {
    return mapped;
  }
  return group
    .split('_')
    .filter(Boolean)
    .map((part) => (part[0] ?? '').toUpperCase() + part.slice(1))
    .join(' ');
}

function glyphAdvanceEm(code: number): number {
  if (code === 0x2026) {
    // '…'
    return 0.96;
  }
  if (code >= 65 && code <= 90) {
    // 'A'..'Z'
    if (code === 77 || code === 87) return 1.06; // M, W
    if (code === 73 || code === 74) return 0.48; // I, J
    return 0.82;
  }
  if (code >= 97 && code <= 122) {
    // 'a'..'z'
    if (code === 109 || code === 119) return 0.9; // m, w
    if (code === 105 || code === 106 || code === 108 || code === 116 || code === 102 || code === 114) {
      return 0.42; // i, j, l, t, f, r
    }
    return 0.64;
  }
  if (code >= 48 && code <= 57) {
    // '0'..'9'
    return 0.68;
  }
  if (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 46 || // .
    code === 44 || // ,
    code === 39 || // '
    code === 0x2019 || // ’
    code === 45 || // -
    code === 58 || // :
    code === 59 || // ;
    code === 33 // !
  ) {
    return 0.36;
  }
  return 0.64;
}

function isTrimEndSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
}

/**
 * Estimate bold serif advance width in pixels for SVG tree labels.
 * Calibrated conservatively against DejaVu Serif / Georgia / Newsreader bold glyphs.
 */
export function estimateTreeLabelWidthPx(text: string, fontSizePx = 11.5): number {
  let emSum = 0;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
      emSum += 0.64;
      continue;
    }
    emSum += glyphAdvanceEm(code);
  }
  return emSum * fontSizePx * 1.06;
}

/** Format a full name to fit cleanly inside a fixed SVG pixel width without clipping mid-glyph. */
export function fitTreeCardNameToWidth(fullName: string, maxWidthPx: number, fontSizePx = 11.5): string {
  const trimmed = fullName.trim();
  if (trimmed.length === 0 || estimateTreeLabelWidthPx(trimmed, fontSizePx) <= maxWidthPx) {
    return trimmed;
  }

  let candidate = trimmed;
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 3) {
    const hasSuffix = SUFFIX_RE.test(parts.at(-1) ?? '');
    const middleEnd = hasSuffix ? parts.length - 2 : parts.length - 1;
    if (middleEnd > 1) {
      const abbreviated = [
        parts[0],
        ...abbreviateMiddleTokens(parts.slice(1, middleEnd)),
        ...parts.slice(middleEnd),
      ].join(' ');
      if (estimateTreeLabelWidthPx(abbreviated, fontSizePx) <= maxWidthPx) {
        return abbreviated;
      }
      candidate = abbreviated;
    }
  }

  // Build code-point prefix advances once so truncation is O(N) instead of O(N^2).
  const len = candidate.length;
  const cpStarts: number[] = [];
  const cpEnds: number[] = [];
  const prefixEm: number[] = [0];
  let emAcc = 0;
  for (let i = 0; i < len; i += 1) {
    const start = i;
    const code = candidate.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = candidate.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
      emAcc += 0.64;
    } else {
      emAcc += glyphAdvanceEm(code);
    }
    cpStarts.push(start);
    cpEnds.push(i + 1);
    prefixEm.push(emAcc);
  }

  const scale = fontSizePx * 1.06;
  const ellipsisEm = 0.96;
  for (let cpCount = cpEnds.length - 1; cpCount >= 1; cpCount -= 1) {
    let trimmedCpCount = cpCount;
    while (trimmedCpCount > 0) {
      const s = cpStarts[trimmedCpCount - 1] as number;
      const e = cpEnds[trimmedCpCount - 1] as number;
      if (e - s === 1 && isTrimEndSpaceCode(candidate.charCodeAt(s))) {
        trimmedCpCount -= 1;
      } else {
        break;
      }
    }
    const widthPx = ((prefixEm[trimmedCpCount] as number) + ellipsisEm) * scale;
    if (widthPx <= maxWidthPx) {
      const endOffset = trimmedCpCount > 0 ? (cpEnds[trimmedCpCount - 1] as number) : 0;
      return `${candidate.slice(0, endOffset)}…`;
    }
  }
  const firstEnd = cpEnds[0] ?? 0;
  return `${candidate.slice(0, firstEnd)}…`;
}

/** Format a full name for fixed-width tree cards without clipping distinguishing suffixes. */
export function formatTreeCardName(fullName: string, maxChars = 20): string {
  const trimmed = fullName.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 3) {
    const hasSuffix = SUFFIX_RE.test(parts.at(-1) ?? '');
    const middleEnd = hasSuffix ? parts.length - 2 : parts.length - 1;
    if (middleEnd > 1) {
      const abbreviated = [
        parts[0],
        ...abbreviateMiddleTokens(parts.slice(1, middleEnd)),
        ...parts.slice(middleEnd),
      ].join(' ');
      if (abbreviated.length <= maxChars + (hasSuffix ? 2 : 0)) {
        return abbreviated;
      }
    }
  }
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Resolve generic census/precinct subdivisions to their parent county and format cleanly. */
export function formatTreeCardPlace(
  place: Place | undefined,
  placesById: Map<string, Place>,
  maxChars = 13
): string {
  if (!place) {
    return '';
  }
  let label = place.name;
  if (GENERIC_SUBDIVISION_RE.test(label) && place.parent_id) {
    const parent = placesById.get(place.parent_id);
    if (parent) {
      label = parent.name;
    }
  }
  label = label.replace(/\bCounty$/i, 'Co.').trim();
  if (label.length <= maxChars) {
    return label;
  }
  return `${label.slice(0, maxChars - 1).trimEnd()}…`;
}
