import { escapeXml } from '@kinloom/core';
import type { BookBindingStyle, BookPaperStock } from './types.js';

const MONTHS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const ROMAN_PAIRS: readonly (readonly [number, string])[] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

const PRIME_SINGLE_SENTINEL = '\uE001';
const PRIME_DOUBLE_SENTINEL = '\uE002';

export function escapeHtml(text: string): string {
  return escapeXml(text);
}

export function toRomanUpper(value: number): string {
  let n = Math.max(1, Math.floor(value));
  let out = '';
  for (const [arabic, numeral] of ROMAN_PAIRS) {
    while (n >= arabic) {
      out += numeral;
      n -= arabic;
    }
  }
  return out;
}

export function toRomanLower(value: number): string {
  return toRomanUpper(value).toLowerCase();
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

/**
 * Binds section/page/generation/number markers (`p.\u00A014`, `Gen.\u00A0III`, `§\u00A02`, `No.\u00A04`)
 * and numeric counts + short units (`80\u00A0acres`, `300\u00A0DPI`) with non-breaking spaces (`U+00A0`)
 * so line wraps never orphan numerals, Roman generations, or units (Bringhurst §2.4), while never
 * chaining more than one `U+00A0` in a row or creating >18-char unbreakable runs in narrow rails.
 */
export function bindNonBreakingJoins(text: string): string {
  if (!text) {
    return '';
  }
  const bound = text
    // Always preserve a natural line-break opportunity immediately after em/en dashes
    .replace(/([—–])\u00A0+/g, '$1 ')
    .replace(
      /\b(pp?\.|fols?\.|Vol\.|Lib\.|No\.|Nos\.|Gen\.|Fig\.|Figs\.|Ch\.|Sec\.|Art\.|Ward)[ \t]+(\d{1,6}(?:[–-]\d{1,6})?(?![_A-Za-z/\d])|[IVXLCDM]+\b)/g,
      '$1\u00A0$2'
    )
    .replace(/\bc\.[ \t]+(\d{3,4}(?![_A-Za-z/\d])|[A-Z][a-z]{1,9}\b)/g, 'c.\u00A0$1')
    .replace(/§[ \t]*(\d{1,6}(?![_A-Za-z/\d])|[IVXLCDM]+\b)/g, '§\u00A0$1')
    .replace(
      /(?<!\u00A0)\b(\d{1,6}(?:\.\d{1,3})?)[ \t]+(acres?|miles?|ft\.|in\.|lb\.|mm|cm|DPI|dpi)\b/g,
      '$1\u00A0$2'
    );

  // Never chain >1 non-breaking space in a row (e.g. 42°\u00A052'\u00A014"\u00A0N -> 42°\u00A052' 14"\u00A0N)
  // and release \u00A0 when a bound compound run exceeds 18 visible characters.
  return bound.replace(/[^ \t\r\n]*\u00A0[^ \t\r\n]+/g, (run) => {
    const parts = run.split('\u00A0');
    if (parts.length <= 1) {
      return run;
    }
    let out = parts[0] ?? '';
    let curLen = out.replaceAll('\u200B', '').length;
    let curHasNbsp = false;
    for (let i = 1; i < parts.length; i += 1) {
      const next = parts[i] ?? '';
      const nextLen = next.replaceAll('\u200B', '').length;
      if (!curHasNbsp && curLen + 1 + nextLen <= 18) {
        out += `\u00A0${next}`;
        curLen += 1 + nextLen;
        curHasNbsp = true;
      } else {
        out += ` ${next}`;
        curLen = nextLen;
        curHasNbsp = false;
      }
    }
    return out;
  });
}

/**
 * Converts straight ASCII quotes, hyphens between years/pages, and triple periods into
 * museum-grade typographic punctuation (Bringhurst / CMOS conventions) while preserving
 * straight ASCII primes (`'` and `"`) on geographic DMS coordinates (`42° 52' 14" N`)
 * and physical measurements (`5' 10"`, `8' × 10'`), and binding non-breaking tokens.
 */
export function typographize(raw: string): string {
  if (!raw) {
    return '';
  }

  // 0. Protect machine-readable URLs, ARKs, and DOIs verbatim so numeric hyphens/quotes inside URIs never mutate
  const protectedUris: string[] = [];
  const uriProtectedRaw = raw.replace(
    /\b(?:https?:\/\/[^\s<>)"']+|ark:\/[^\s<>)"']+|10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)(?<![.,;:])/gi,
    (uri) => {
      const idx = protectedUris.length;
      protectedUris.push(uri);
      return `\uE010${idx}\uE011`;
    }
  );

  // 1. Protect straight primes on geographic DMS coordinates and feet/inches measurements
  let text = uriProtectedRaw
    // Degrees + minutes + optional seconds: e.g. 42° 52' 14" N, 42°52'N, 85° 51.4' W
    .replace(
      /(\d+(?:\.\d+)?\s*°\s*\d+(?:\.\d+)?)(\s*)'(?:(\s*\d+(?:\.\d+)?)(\s*)")?/g,
      (_m, degMin: string, sp1: string, sec: string | undefined, sp2: string | undefined) =>
        sec !== undefined
          ? `${degMin}${sp1}${PRIME_SINGLE_SENTINEL}${sec}${sp2 ?? ''}${PRIME_DOUBLE_SENTINEL}`
          : `${degMin}${sp1}${PRIME_SINGLE_SENTINEL}`
    )
    // Standalone minutes + seconds before cardinal direction: e.g. 52' 14" N
    .replace(
      /(\b\d{1,2}(?:\.\d+)?)(\s*)'(\s*\d{1,2}(?:\.\d+)?)(\s*)"(?=\s*[NSEW]\b)/g,
      `$1$2${PRIME_SINGLE_SENTINEL}$3$4${PRIME_DOUBLE_SENTINEL}`
    )
    // Physical feet + inches measurements: e.g. 5' 10", 5'10", 6' 2.5", 5' 10 1/2"
    .replace(
      /(\b\d+(?:\s+\d+\/\d+|\.\d+)?)(\s*)'(\s*\d+(?:\s+\d+\/\d+|\.\d+)?)(\s*)"/g,
      `$1$2${PRIME_SINGLE_SENTINEL}$3$4${PRIME_DOUBLE_SENTINEL}`
    )
    // Dimension pairs with × or by: e.g. 8' × 10', 4" × 5"
    .replace(
      /(\b\d+(?:\.\d+)?)\s*(['"])(\s*(?:×|x|by)\s*\d+(?:\.\d+)?)\s*(['"])/g,
      (_m, d1: string, q1: string, mid: string, q2: string) =>
        `${d1}${q1 === "'" ? PRIME_SINGLE_SENTINEL : PRIME_DOUBLE_SENTINEL}${mid}${q2 === "'" ? PRIME_SINGLE_SENTINEL : PRIME_DOUBLE_SENTINEL}`
    );

  // 2. Ellipses, em/en dashes, numeric/locator ranges, directional quotes, elided years, and slash wrap points
  text = text
    .replace(/\bca\.\s+/g, 'c. ')
    .replaceAll('...', '…')
    .replaceAll(' -- ', ' — ')
    .replaceAll('--', '—')
    .replace(/(\d{4})-(\d{4})/g, '$1–$2')
    .replace(/(\d{4})-(\d{2})\b/g, '$1–$2')
    .replace(/\b(pp?\.|fols?\.|ll\.)[ \t]*(\d+)-(\d+)\b/g, '$1\u00A0$2–$3')
    // Leading decade/year elision ('98 -> ’98) uses true apostrophe U+2019 rather than opening single quote
    .replace(/(^|[\s\u00A0([{\u2014\u2013\u201C\u2018])'(?=\d{2}s?\b)/g, '$1’')
    .replace(/(^|[\s\u00A0([{\u2014\u2013\u2018])"([^\s"])/g, '$1“$2')
    .replaceAll('"', '”')
    .replace(/(^|[\s\u00A0([{\u2014\u2013\u201C])'([^\s'])/g, '$1‘$2')
    .replaceAll("'", '’')
    // Allow narrow columns to wrap after '/' in long unspaced slash-joined compounds (e.g. "Grand Rapids/Hudsonville")
    .replace(/[^\s]+\/[^\s]+/g, (token) => {
      if (token.includes('\uE010') || token.length < 12 || /^[\d/.,–—-]+$/.test(token)) {
        return token;
      }
      return token.replace(/([A-Za-z0-9)])\/(?=[A-Za-z(])/g, '$1/\u200B');
    });

  // 3. Restore protected straight primes + URIs and bind non-breaking markers/units
  const withPrimes = bindNonBreakingJoins(
    text.replaceAll(PRIME_SINGLE_SENTINEL, "'").replaceAll(PRIME_DOUBLE_SENTINEL, '"')
  );
  return protectedUris.length === 0
    ? withPrimes
    : withPrimes.replace(/\uE010(\d+)\uE011/g, (_m, idxStr: string) => protectedUris[Number(idxStr)] ?? '');
}

/**
 * Formats an ISO timestamp or EDTF date string into standardized genealogical prose
 * (`DD Month YYYY`, `Month YYYY`, or `c. YYYY` per NGSQ / CMOS).
 */
export function formatArchivalDate(raw?: string | null): string {
  if (!raw?.trim()) {
    return '';
  }
  const trimmed = raw.trim();
  const isBefore = trimmed.startsWith('../') || trimmed.startsWith('/');
  const isAfter = trimmed.endsWith('/..') || (trimmed.endsWith('/') && trimmed.length > 1);
  if (trimmed.includes('/') && !isBefore && !isAfter) {
    const [rawStart, rawEnd] = trimmed.split('/', 2);
    const startFmt = formatArchivalDate(rawStart);
    const endFmt = formatArchivalDate(rawEnd);
    if (startFmt && endFmt) {
      return `${startFmt}–${endFmt}`;
    }
  }
  const isApprox = trimmed.includes('~');
  const isUncertain = trimmed.includes('?');
  const cleaned =
    trimmed
      .replace(/^(?:\.\.)?\//, '')
      .replace(/\/(?:\.\.)?$/, '')
      .replaceAll(/[~?]/g, '')
      .split('T')[0] ?? '';
  const boundPrefix = isBefore ? 'Before ' : isAfter ? 'After ' : isApprox ? 'c.\u00A0' : '';

  const fullMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (fullMatch) {
    const year = Number(fullMatch[1]);
    const monthIdx = Number(fullMatch[2]) - 1;
    const day = Number(fullMatch[3]);
    const monthName = MONTHS_FULL[monthIdx];
    if (monthName && day >= 1 && day <= 31) {
      const prefix = boundPrefix;
      const suffix = isUncertain ? ' (uncertain)' : '';
      return `${prefix}${day} ${monthName} ${year}${suffix}`;
    }
  }

  const ymMatch = /^(\d{4})-(\d{2})$/.exec(cleaned);
  if (ymMatch) {
    const year = Number(ymMatch[1]);
    const monthIdx = Number(ymMatch[2]) - 1;
    const monthName = MONTHS_FULL[monthIdx];
    if (monthName) {
      return `${boundPrefix}${monthName} ${year}${isUncertain ? ' (uncertain)' : ''}`;
    }
  }

  const yMatch = /^(\d{4})$/.exec(cleaned);
  if (yMatch) {
    return `${boundPrefix}${yMatch[1]}${isUncertain ? '?' : ''}`;
  }

  return typographize(trimmed);
}

export function formatLongProseDate(iso: string): string {
  const datePart = iso.split('T')[0] ?? iso;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (!match) {
    return datePart;
  }
  const monthName = MONTHS_FULL[Number(match[2]) - 1];
  const day = Number(match[3]);
  if (!monthName) {
    return datePart;
  }
  return `${monthName} ${day}, ${match[1]}`;
}

export function formatCoordinates(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lng).toFixed(2)}° ${ew}`;
}

export function formatBindingProse(binding: BookBindingStyle): string {
  return binding === 'hardcover-casewrap-matte'
    ? 'Matte archival casewrap hardcover'
    : 'Glossy archival casewrap hardcover';
}

export function formatPaperStockProse(paperStock: BookPaperStock): string {
  return paperStock === '80lb-coated-white-color'
    ? '80\u00A0lb. archival coated white text stock'
    : '60\u00A0lb. archival uncoated white text stock';
}
