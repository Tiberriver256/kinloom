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

// Necessary-condition trigger patterns allow 95%+ of plain names, dates, and labels to return
// immediately without invoking the full typographic regex pipeline.
const RE_TYPO_FAST_TRIGGER = /["'\-/\u00A0\u00A7\uE001\uE002]|\.[.\s]|Ward[ \t]|\d[ \t]+[amfilcDd]/;
const RE_BIND_FAST_TRIGGER = /[\u00A0\u00A7]|\.[ \t]|Ward[ \t]|\d[ \t]+[amfilcDd]/;
const RE_NUM_UNIT_TRIGGER = /\d[ \t]+[amfilcDd]/;

const RE_DASH_NBSP = /([—–])\u00A0+/g;
const RE_ABBREV_NUM =
  /\b(pp?\.|fols?\.|Vol\.|Lib\.|No\.|Nos\.|Gen\.|Fig\.|Figs\.|Ch\.|Sec\.|Art\.|Ward)[ \t]+(\d{1,6}(?:[–-]\d{1,6})?(?![_A-Za-z/\d])|[IVXLCDM]+\b)/g;
const RE_CIRCA = /\bc\.[ \t]+(\d{3,4}(?![_A-Za-z/\d])|[A-Z][a-z]{1,9}\b)/g;
const RE_SECTION = /§[ \t]*(\d{1,6}(?![_A-Za-z/\d])|[IVXLCDM]+\b)/g;
const RE_NUM_UNIT =
  /(?<!\u00A0)\b(\d{1,6}(?:\.\d{1,3})?)[ \t]+(acres?|miles?|ft\.|in\.|lb\.|mm|cm|DPI|dpi)\b/g;
const RE_NBSP_RUN = /[^ \t\r\n]*\u00A0[^ \t\r\n]+/g;

const RE_URI =
  /\b(?:https?:\/\/[^\s<>)"']+|ark:\/[^\s<>)"']+|10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)(?<![.,;:])/gi;
const RE_DMS_DEG = /(\d+(?:\.\d+)?\s*°\s*\d+(?:\.\d+)?)(\s*)'(?:(\s*\d+(?:\.\d+)?)(\s*)")?/g;
const RE_DMS_MIN = /(\b\d{1,2}(?:\.\d+)?)(\s*)'(\s*\d{1,2}(?:\.\d+)?)(\s*)"(?=\s*[NSEW]\b)/g;
const RE_FT_IN = /(\b\d+(?:\s+\d+\/\d+|\.\d+)?)(\s*)'(\s*\d+(?:\s+\d+\/\d+|\.\d+)?)(\s*)"/g;
const RE_DIM_PAIR = /(\b\d+(?:\.\d+)?)\s*(['"])(\s*(?:×|x|by)\s*\d+(?:\.\d+)?)\s*(['"])/g;
const RE_CA = /\bca\.\s+/g;
const RE_YR_YR = /(\d{4})-(\d{4})/g;
const RE_YR_2D = /(\d{4})-(\d{2})\b/g;
const RE_PP_RANGE = /\b(pp?\.|fols?\.|ll\.)[ \t]*(\d+)-(\d+)\b/g;
const RE_ELIDED_YR = /(^|[\s\u00A0([{\u2014\u2013\u201C\u2018])'(?=\d{2}s?\b)/g;
const RE_OPEN_DQUOTE = /(^|[\s\u00A0([{\u2014\u2013\u2018])"([^\s"])/g;
const RE_OPEN_SQUOTE = /(^|[\s\u00A0([{\u2014\u2013\u201C])'([^\s'])/g;
const RE_SLASH_TOK = /[^\s]+\/[^\s]+/g;
const RE_SLASH_NUMERIC = /^[\d/.,–—-]+$/;
const RE_SLASH_INSERT = /([A-Za-z0-9)])\/(?=[A-Za-z(])/g;
const RE_URI_RESTORE = /\uE010(\d+)\uE011/g;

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
  if (!RE_BIND_FAST_TRIGGER.test(text)) {
    return text;
  }
  let bound = text;
  // Always preserve a natural line-break opportunity immediately after em/en dashes
  if (bound.indexOf('\u00A0') !== -1 && (bound.indexOf('—') !== -1 || bound.indexOf('–') !== -1)) {
    bound = bound.replace(RE_DASH_NBSP, '$1 ');
  }
  const hasSpace = bound.indexOf(' ') !== -1 || bound.indexOf('\t') !== -1;
  if (hasSpace) {
    const hasDot = bound.indexOf('.') !== -1;
    if (hasDot || bound.indexOf('Ward') !== -1) {
      bound = bound.replace(RE_ABBREV_NUM, '$1\u00A0$2');
    }
    if (hasDot && bound.indexOf('c.') !== -1) {
      bound = bound.replace(RE_CIRCA, 'c.\u00A0$1');
    }
  }
  if (bound.indexOf('§') !== -1) {
    bound = bound.replace(RE_SECTION, '§\u00A0$1');
  }
  if (hasSpace && RE_NUM_UNIT_TRIGGER.test(bound)) {
    bound = bound.replace(RE_NUM_UNIT, '$1\u00A0$2');
  }
  if (bound.indexOf('\u00A0') === -1) {
    return bound;
  }

  // Never chain >1 non-breaking space in a row (e.g. 42°\u00A052'\u00A014"\u00A0N -> 42°\u00A052' 14"\u00A0N)
  // and release \u00A0 when a bound compound run exceeds 18 visible characters.
  return bound.replace(RE_NBSP_RUN, (run) => {
    const parts = run.split('\u00A0');
    if (parts.length <= 1) {
      return run;
    }
    let out = parts[0] ?? '';
    let curLen = out.indexOf('\u200B') === -1 ? out.length : out.replaceAll('\u200B', '').length;
    let curHasNbsp = false;
    for (let i = 1; i < parts.length; i += 1) {
      const next = parts[i] ?? '';
      const nextLen = next.indexOf('\u200B') === -1 ? next.length : next.replaceAll('\u200B', '').length;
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
  if (!RE_TYPO_FAST_TRIGGER.test(raw)) {
    return raw;
  }

  // 0. Protect machine-readable URLs, ARKs, and DOIs verbatim so numeric hyphens/quotes inside URIs never mutate
  let text = raw;
  let protectedUris: string[] | null = null;
  if (raw.indexOf('/') !== -1 && (raw.indexOf(':/') !== -1 || raw.indexOf('10.') !== -1)) {
    text = raw.replace(RE_URI, (uri) => {
      if (protectedUris === null) {
        protectedUris = [];
      }
      const idx = protectedUris.length;
      protectedUris.push(uri);
      return `\uE010${idx}\uE011`;
    });
  }

  // 1. Protect straight primes on geographic DMS coordinates and feet/inches measurements
  const hasSq = text.indexOf("'") !== -1;
  const hasDq = text.indexOf('"') !== -1;
  let hadPrimes = false;
  if (hasSq || hasDq) {
    // Degrees + minutes + optional seconds: e.g. 42° 52' 14" N, 42°52'N, 85° 51.4' W
    if (hasSq && text.indexOf('°') !== -1) {
      const next = text.replace(
        RE_DMS_DEG,
        (_m, degMin: string, sp1: string, sec: string | undefined, sp2: string | undefined) =>
          sec !== undefined
            ? `${degMin}${sp1}${PRIME_SINGLE_SENTINEL}${sec}${sp2 ?? ''}${PRIME_DOUBLE_SENTINEL}`
            : `${degMin}${sp1}${PRIME_SINGLE_SENTINEL}`
      );
      if (next !== text) {
        text = next;
        hadPrimes = true;
      }
    }
    if (hasSq && hasDq) {
      // Standalone minutes + seconds before cardinal direction: e.g. 52' 14" N
      const nextMin = text.replace(RE_DMS_MIN, `$1$2${PRIME_SINGLE_SENTINEL}$3$4${PRIME_DOUBLE_SENTINEL}`);
      if (nextMin !== text) {
        text = nextMin;
        hadPrimes = true;
      }
      // Physical feet + inches measurements: e.g. 5' 10", 5'10", 6' 2.5", 5' 10 1/2"
      const nextFt = text.replace(RE_FT_IN, `$1$2${PRIME_SINGLE_SENTINEL}$3$4${PRIME_DOUBLE_SENTINEL}`);
      if (nextFt !== text) {
        text = nextFt;
        hadPrimes = true;
      }
    }
    // Dimension pairs with × or by: e.g. 8' × 10', 4" × 5"
    const nextDim = text.replace(
      RE_DIM_PAIR,
      (_m, d1: string, q1: string, mid: string, q2: string) =>
        `${d1}${q1 === "'" ? PRIME_SINGLE_SENTINEL : PRIME_DOUBLE_SENTINEL}${mid}${q2 === "'" ? PRIME_SINGLE_SENTINEL : PRIME_DOUBLE_SENTINEL}`
    );
    if (nextDim !== text) {
      text = nextDim;
      hadPrimes = true;
    }
  }

  // 2. Ellipses, em/en dashes, numeric/locator ranges, directional quotes, elided years, and slash wrap points
  if (text.indexOf('ca.') !== -1) {
    text = text.replace(RE_CA, 'c. ');
  }
  if (text.indexOf('...') !== -1) {
    text = text.replaceAll('...', '…');
  }
  if (text.indexOf('-') !== -1) {
    if (text.indexOf('--') !== -1) {
      text = text.replaceAll(' -- ', ' — ').replaceAll('--', '—');
    }
    if (text.indexOf('-') !== -1) {
      text = text.replace(RE_YR_YR, '$1–$2').replace(RE_YR_2D, '$1–$2');
      if (text.indexOf('.') !== -1) {
        text = text.replace(RE_PP_RANGE, '$1\u00A0$2–$3');
      }
    }
  }
  // Leading decade/year elision ('98 -> ’98) uses true apostrophe U+2019 rather than opening single quote
  if (hasSq && text.indexOf("'") !== -1) {
    text = text.replace(RE_ELIDED_YR, '$1’');
  }
  if (hasDq && text.indexOf('"') !== -1) {
    text = text.replace(RE_OPEN_DQUOTE, '$1“$2').replaceAll('"', '”');
  }
  if (hasSq && text.indexOf("'") !== -1) {
    text = text.replace(RE_OPEN_SQUOTE, '$1‘$2').replaceAll("'", '’');
  }
  // Allow narrow columns to wrap after '/' in long unspaced slash-joined compounds (e.g. "Grand Rapids/Hudsonville")
  if (text.indexOf('/') !== -1) {
    text = text.replace(RE_SLASH_TOK, (token) => {
      if (token.length < 12 || token.indexOf('\uE010') !== -1 || RE_SLASH_NUMERIC.test(token)) {
        return token;
      }
      return token.replace(RE_SLASH_INSERT, '$1/\u200B');
    });
  }

  // 3. Restore protected straight primes + URIs and bind non-breaking markers/units
  if (hadPrimes || text.indexOf(PRIME_SINGLE_SENTINEL) !== -1 || text.indexOf(PRIME_DOUBLE_SENTINEL) !== -1) {
    text = text.replaceAll(PRIME_SINGLE_SENTINEL, "'").replaceAll(PRIME_DOUBLE_SENTINEL, '"');
  }
  const withPrimes = bindNonBreakingJoins(text);
  if (protectedUris === null) {
    return withPrimes;
  }
  const uris = protectedUris;
  return withPrimes.replace(RE_URI_RESTORE, (_m, idxStr: string) => uris[Number(idxStr)] ?? '');
}

function parseDigits2(s: string, offset: number): number {
  const a = s.charCodeAt(offset) - 48;
  const b = s.charCodeAt(offset + 1) - 48;
  if ((a | b) < 0 || a > 9 || b > 9) return -1;
  return a * 10 + b;
}

function parseDigits4(s: string, offset: number): number {
  const a = s.charCodeAt(offset) - 48;
  const b = s.charCodeAt(offset + 1) - 48;
  const c = s.charCodeAt(offset + 2) - 48;
  const d = s.charCodeAt(offset + 3) - 48;
  if ((a | b | c | d) < 0 || a > 9 || b > 9 || c > 9 || d > 9) return -1;
  return a * 1000 + b * 100 + c * 10 + d;
}

/**
 * Formats an ISO timestamp or EDTF date string into standardized genealogical prose
 * (`DD Month YYYY`, `Month YYYY`, or `c. YYYY` per NGSQ / CMOS).
 */
export function formatArchivalDate(raw?: string | null): string {
  if (!raw) {
    return '';
  }
  const trimmed = raw.trim();
  const len = trimmed.length;
  if (len === 0) {
    return '';
  }

  // Zero-regex fast paths for the 3 dominant plain ISO/EDTF shapes: YYYY-MM-DD, YYYY, YYYY-MM
  if (len === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {
    const year = parseDigits4(trimmed, 0);
    const month = parseDigits2(trimmed, 5);
    const day = parseDigits2(trimmed, 8);
    if (year >= 0 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const monthName = MONTHS_FULL[month - 1];
      if (monthName) {
        return `${day} ${monthName} ${year}`;
      }
    }
  } else if (len === 4) {
    if (parseDigits4(trimmed, 0) >= 0) {
      return trimmed;
    }
  } else if (len === 7 && trimmed.charCodeAt(4) === 45) {
    const year = parseDigits4(trimmed, 0);
    const month = parseDigits2(trimmed, 5);
    if (year >= 0 && month >= 1 && month <= 12) {
      const monthName = MONTHS_FULL[month - 1];
      if (monthName) {
        return `${monthName} ${year}`;
      }
    }
  }

  const hasSlash = trimmed.indexOf('/') !== -1;
  const isBefore = hasSlash && (trimmed.startsWith('../') || trimmed.startsWith('/'));
  const isAfter = hasSlash && (trimmed.endsWith('/..') || (trimmed.endsWith('/') && len > 1));
  if (hasSlash && !isBefore && !isAfter) {
    const slashIdx = trimmed.indexOf('/');
    const startFmt = formatArchivalDate(trimmed.slice(0, slashIdx));
    const endFmt = formatArchivalDate(trimmed.slice(slashIdx + 1));
    if (startFmt && endFmt) {
      return `${startFmt}–${endFmt}`;
    }
  }
  const isApprox = trimmed.indexOf('~') !== -1;
  const isUncertain = trimmed.indexOf('?') !== -1;
  let cleaned = trimmed;
  if (isBefore) {
    cleaned = cleaned.replace(/^(?:\.\.)?\//, '');
  }
  if (isAfter) {
    cleaned = cleaned.replace(/\/(?:\.\.)?$/, '');
  }
  if (isApprox || isUncertain) {
    cleaned = cleaned.replaceAll(/[~?]/g, '');
  }
  const tIdx = cleaned.indexOf('T');
  if (tIdx !== -1) {
    cleaned = cleaned.slice(0, tIdx);
  }
  const boundPrefix = isBefore ? 'Before ' : isAfter ? 'After ' : isApprox ? 'c.\u00A0' : '';

  const cLen = cleaned.length;
  if (cLen === 10 && cleaned.charCodeAt(4) === 45 && cleaned.charCodeAt(7) === 45) {
    const year = parseDigits4(cleaned, 0);
    const month = parseDigits2(cleaned, 5);
    const day = parseDigits2(cleaned, 8);
    if (year >= 0 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const monthName = MONTHS_FULL[month - 1];
      if (monthName) {
        const suffix = isUncertain ? ' (uncertain)' : '';
        return `${boundPrefix}${day} ${monthName} ${year}${suffix}`;
      }
    }
  } else if (cLen === 7 && cleaned.charCodeAt(4) === 45) {
    const year = parseDigits4(cleaned, 0);
    const month = parseDigits2(cleaned, 5);
    if (year >= 0 && month >= 1 && month <= 12) {
      const monthName = MONTHS_FULL[month - 1];
      if (monthName) {
        return `${boundPrefix}${monthName} ${year}${isUncertain ? ' (uncertain)' : ''}`;
      }
    }
  } else if (cLen === 4 && parseDigits4(cleaned, 0) >= 0) {
    return `${boundPrefix}${cleaned}${isUncertain ? '?' : ''}`;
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
