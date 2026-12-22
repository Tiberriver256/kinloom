import {
  escapeXml,
  type ParsedInlineMediaStrip,
  type Person,
  parseInlineMediaStripLine,
  type SourceRecord,
  stripInlineMediaStripDirectives,
} from '@kinloom/core';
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

// Hoisted CMOS / Evidence Explained italicized book, serial, and database title patterns
const TITLE_ITALIC_PATTERNS: readonly RegExp[] = [
  /History of (?:the Town of Hingham(?:, Massachusetts)?|Fayette County, Kentucky)/g,
  /The General Armory of England, Scotland, Ireland, and Wales/g,
  /The Paternity of Abraham Lincoln/g,
  /Nancy Hanks: The Story of Abraham Lincoln’s Mother/g,
  /(?<=Caroline Hanks Hitchcock,\s+)Nancy Hanks(?=\s*\(\d{4}\))/g,
  /Evening Star(?!\s+Newspaper\s+Co\.)/g,
  /Chronicling America/g,
  /New York Times/g,
  /Illinois State Journal/g,
  /Sangamo Journal/g,
  /Chicago Tribune/g,
  /Lincoln Lore/g,
  /Vital Records of (?:Hingham|Scituate, Massachusetts, to the Year 1850)/g,
  /Register of Deeds/g,
  /The Rariden Story/g,
  /Bullitt County Marriages\s+1797[–-]1872/g,
  /Internet Archive/g,
  /Find a Grave/g,
  /FamilySearch/g,
  /Newspapers\.com/g,
];

const BOOK_IMPRINT_TITLE_RE =
  /(,\s+)([A-Z][^,;()<>]{5,89}?)(\s+\((?!negative\s+search)[^()]*?:[^()]*?\d{4}[^()]*?\))/g;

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
 * Inserts zero-width break opportunities (`\u200B`) inside long unbreakable tokens
 * (ARKs, archive slugs, underscore/dot identifiers, slash compounds, and long hex hashes)
 * so narrow 1.28in–1.82in `.dossier-rail` cells never overflow horizontally.
 */
function softWrapLongArchivalTokens(text: string, maxSegmentLen = 18): string {
  if (!text) {
    return '';
  }
  return text.replace(/[^\s\u00A0]+/g, (token) => {
    if (token.length <= maxSegmentLen) {
      return token;
    }
    const withDelimiterBreaks = token
      .replace(/([/_:.])(?=[A-Za-z0-9(])/g, '$1\u200B')
      .replace(/([a-z])(?=[A-Z])/g, '$1\u200B');

    return withDelimiterBreaks
      .split('\u200B')
      .map((part) =>
        part.replace(/[^\s\u00A0–—-]{19,}/g, (longRun) => {
          let chunked = '';
          for (let i = 0; i < longRun.length; i += 14) {
            if (i > 0) chunked += '\u200B';
            chunked += longRun.slice(i, i + 14);
          }
          return chunked;
        })
      )
      .join('\u200B');
  });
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

/**
 * Strips duplicated birth-year disambiguation tags like `Abraham Lincoln (1688)`
 * when rendering alongside a lifespan `(1688–1745)`.
 */
export function cleanPersonDisplayName(fullName: string): string {
  const base = fullName
    .replace(/\s*\(\d{4}\)\s*$/, '')
    .replace(/\bThomas Tad Lincoln\b/g, 'Thomas “Tad” Lincoln')
    .trim();
  return typographize(base);
}

/**
 * Strips raw internal archive/API identifiers and staging notes from human-facing
 * figure captions and provenance lines while cleaning up orphaned punctuation.
 * Formal back-of-book Endnotes do not call this helper and preserve full archival URLs/ARKs.
 */
export function stripRawArchivalJargon(raw: string): string {
  if (!raw) return '';
  let cur = raw
    .replace(/\bFamilySearch\s+ark:\/[^\s,;)\]]+/gi, '')
    .replace(/\bark:\/[^\s,;)\]]+/gi, '')
    .replace(/\baineistoId(?:\s*[:=]\s*|\s+)\d+\b/gi, '')
    .replace(/\bfileId(?:\s*[:=]\s*|\s+)\d+\b/gi, '')
    .replace(/\bbyte-identical(?:\s+match)?[^.;)\]]*/gi, '')
    .replace(/\b(?:FamilySearch\s+)?PIDs?(?:\s*[:=]\s*|\s+)[A-Z0-9-]+(?:\s*(?:,|and)\s*[A-Z0-9-]+)*/g, '')
    .replace(/\bPIDs?\b/g, '')
    .replace(/\bstaged as an unproven[^.]*\.?/gi, '');

  for (let pass = 0; pass < 6; pass += 1) {
    const next = cur
      .replace(/[,;·/|:]\s*(?:image|file|pid|pids|ark)\s*(?=[)\],;·/|:]|$)/gi, '')
      .replace(/([([])\s*(?:image|file|pid|pids|ark)\s*(?=[)\],;·/|:]|$)/gi, '$1')
      .replace(/([([])\s*[,;:·/|–—-]+\s*/g, '$1')
      .replace(/\s*[,;:·/|–—-]+\s*([)\]])/g, '$1')
      .replace(/\s+\/\s*(?=[([])/g, ' ')
      .replace(/\s*\/\s*([,.;:)\]])/g, '$1')
      .replace(/\s*\/\s*·\s*/g, ' · ')
      .replace(/\s*·\s*\/\s*/g, ' · ')
      .replace(/\s*\(\s*\)/g, '')
      .replace(/\s*\[\s*\]/g, '')
      .replace(/(?:,\s*){2,}/g, ', ')
      .replace(/(?:;\s*){2,}/g, '; ')
      .replace(/(?:·\s*){2,}/g, ' · ')
      .replace(/(?<!:)\s*\/(?:\s*\/)+\s*/g, ' / ')
      .replace(/\s+([,.;:])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s,;·:/|–—-]+/, '')
      .replace(/[\s,;·:/|–—-]+$/, '')
      .trim();
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

const PROSE_JARGON_QUICK_RE =
  /\bark:\/|\baineistoId\b|\bfileId\b|\bbyte-identical\b|\bPIDs?\b|\bstaged as an unproven\b/i;

/**
 * Sanitizes raw archival machine tokens (`ark:/...`, `PIDs? ...`, `fileId`, `aineistoId`)
 * out of printed narrative prose runs while preserving intentional leading/trailing inter-run
 * whitespace so adjacent inline runs never concatenate.
 */
export function sanitizeNarrativeProseJargon(raw: string): string {
  if (!raw || !PROSE_JARGON_QUICK_RE.test(raw)) return raw;
  const hadLeadingSpace = /^\s/.test(raw);
  const hadTrailingSpace = /\s$/.test(raw);
  let cur = raw
    .replace(
      /\s*\(\s*(?:(?:FamilySearch\s+)?(?:ark:\/[^\s,;)\]]+|PIDs?(?:\s*[:=]\s*|\s+)[A-Z0-9-]+(?:\s*(?:,|and|;)\s*[A-Z0-9-]+)*|aineistoId(?:\s*[:=]\s*|\s+)\d+|fileId(?:\s*[:=]\s*|\s+)\d+)(?:\s*[,;/·]\s*)?)+\s*\)/gi,
      ''
    )
    .replace(/\bFamilySearch\s+ark:\/[^\s,;)\]]+/gi, '')
    .replace(/\bark:\/[^\s,;)\]]+/gi, '')
    .replace(/\baineistoId(?:\s*[:=]\s*|\s+)\d+\b/gi, '')
    .replace(/\bfileId(?:\s*[:=]\s*|\s+)\d+\b/gi, '')
    .replace(/\bbyte-identical(?:\s+match)?[^.;)\]]*/gi, '')
    .replace(/\b(?:FamilySearch\s+)?PIDs?(?:\s*[:=]\s*|\s+)[A-Z0-9-]+(?:\s*(?:,|and)\s*[A-Z0-9-]+)*/g, '')
    .replace(/\bPIDs?\b/g, '')
    .replace(/\bstaged as an unproven[^.]*\.?/gi, '');

  for (let pass = 0; pass < 6; pass += 1) {
    const next = cur
      .replace(/[,;·/|:]\s*(?:image|file|pid|pids|ark)\s*(?=[)\],;·/|:]|$)/gi, '')
      .replace(/([([])\s*[,;:·/|–—-]+\s*/g, '$1')
      .replace(/\s*[,;:·/|–—-]+\s*([)\]])/g, '$1')
      .replace(/\s+\/\s*(?=[([])/g, ' ')
      .replace(/\s*\/\s*([,.;:)\]])/g, '$1')
      .replace(/\s*\/\s*·\s*/g, ' · ')
      .replace(/\s*·\s*\/\s*/g, ' · ')
      .replace(/\s*\(\s*\)/g, '')
      .replace(/\s*\[\s*\]/g, '')
      .replace(/(?:,\s*){2,}/g, ', ')
      .replace(/(?:;\s*){2,}/g, '; ')
      .replace(/(?<!:)\s*\/(?:\s*\/)+\s*/g, ' / ')
      .replace(/\s*\/\s*(?=[,.;:)\]]|$)/g, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (next === cur) break;
    cur = next;
  }
  if (!cur) return '';
  return `${hadLeadingSpace ? ' ' : ''}${cur}${hadTrailingSpace ? ' ' : ''}`;
}

/**
 * Cleans web-scraper metadata tags (`via Wikimedia Commons`, `(Public Domain — PD-US)`)
 * and prevents duplicating a date that already appears in the caption.
 */
export function cleanArchivalProvenance(raw?: string | null): string {
  if (!raw?.trim()) return '';
  const stripped = stripRawArchivalJargon(
    raw
      .replace(/[.;,|]?\s*\bSource:\s*https?:\/\/\S+/gi, '')
      .replace(/\s*\|\s*https?:\/\/\S+/gi, '')
      .replace(/\s*\(\s*https?:\/\/[^)\s]+\s*\)/gi, '')
      .replace(/[,;]?\s*https?:\/\/[^\s;)]+;?/gi, '')
      .replace(/\s*\|\?\S+/g, '')
      .replace(/\s*\((?:src|med|per|evt|pla)_[a-z0-9_]+\)/gi, '')
      .replace(/\.?\s*Companion to\s+(?:med|src)_[a-z0-9_]+\.?/gi, '')
      .replace(/\s*\([0-9a-f]{32,64}\)/gi, '')
      .replace(/\s*\(Public Domain[^)]*\)/gi, '')
      .replace(/\s*(?:via|\/)\s*Wikimedia Commons/gi, '')
      .replace(
        /^(?:(?:early\s+|late\s+)?(?:(?:ca?\.|circa)\s*)?(?:\d{4}s?|nineteenth-century)\s+)?(?:u\.s\.\s+|illinois\s+|studio\s+)?(?:daguerreotype|ambrotype\/photograph|ambrotype|photograph|studio portrait|portrait)(?:,\s*|\s+via\s+)/i,
        ''
      )
      .replace(/;?\s*all subjects confirmed deceased/gi, '')
      .replace(/;\s*approved public[- ]obituary portrait[^;|.]*/gi, '')
      .replace(/\s*\(\s*(?:image\s+)?[^\s,)]*\.(?:jpe?g|png|webp|tiff?|pdf)\s*\)/gi, '')
      .replace(/,?\s*\bimage\s+[^\s,)]+\.(?:jpe?g|png|webp|tiff?|pdf)\b/gi, '')
      .replace(/,?\s*[^\s,(/)]+\.(?:jpe?g|png|webp|tiff?|pdf)\b/gi, '')
      .replace(/\*+([^*]+)\*+/g, '$1')
      .replace(/\s*->\s*/g, ' — ')
      .replace(/\s*\(\s*©\s*\/\s*\.?\s*$/g, '')
      .replace(/\s*[/·|,;]+\s*$/g, '')
      .replace(/\.+$/g, '')
      .trim()
  );
  return softWrapLongArchivalTokens(typographize(stripped));
}

export function cleanArchivalCaptionText(caption: string): string {
  const cleaned = typographize(
    stripRawArchivalJargon(
      caption
        .replace(/;?\s*all subjects confirmed deceased/gi, '')
        .replace(/,?\s*captioned\s+[‘'""][^’'""]+[’'""]/gi, '')
        .replace(/\s*\(LCCN\s+[^)]+\)/gi, '')
        .replace(/\([‘']([^’']+)[’']\)/g, '(“$1”)')
        .replace(/\.+$/g, '')
        .trim()
    )
  );
  return softWrapLongArchivalTokens(cleaned);
}

export function restoreNordicPlaceDiacritics(text: string): string {
  return text
    .replace(/\bAlvsborgs lan\b/g, 'Älvsborgs län')
    .replace(/\bOrebro lan\b/gi, 'Örebro län')
    .replace(/\bHosjo Parish\b/gi, 'Hösjö Parish')
    .replace(/\bCarl Erik Sjogren\b/g, 'Carl Erik Sjögren')
    .replace(/\bAnders Sjogren\b/g, 'Anders Sjögren')
    .replace(/\bStina Nystrom\b/g, 'Stina Nyström')
    .replace(/\bVastergotland\b/g, 'Västergötland')
    .replace(/\bVastra Gotaland\b/g, 'Västra Götaland')
    .replace(/\bHjulsjo\b/g, 'Hjulsjö')
    .replace(/\bOstergotland\b/g, 'Östergötland')
    .replace(/\bOsterbotten\b/g, 'Österbotten')
    .replace(/\bTerjarv\b/g, 'Terjärv');
}

export function cleanPlateTitle(caption: string): string {
  return typographize(
    stripRawArchivalJargon(
      caption
        .replace(/\s*\(LCCN\s+[^)]+\)/gi, '')
        .replace(/\s*\(HABS\s+[^)]+\)/gi, '')
        .replace(/,\s*Historic American Buildings Survey\s*$/gi, '')
        .replace(/,\s*direct NARA catalog scan\b/gi, '')
        .replace(/\(Chronicling America,\s*LCCN\s+[^)]+\)/gi, '(Chronicling America)')
        .trim()
    )
  ).replace(/”,/g, ',”');
}

function hasBalancedParens(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth === 0) return false;
      depth -= 1;
    }
  }
  return depth === 0;
}

export function formatUniquePlateMeta(
  caption: string,
  dateEdtf?: string | null,
  provenance?: string | null
): string {
  const capLow = caption.toLowerCase();
  const yearMatch = dateEdtf ? /(\d{4})/.exec(dateEdtf) : null;
  const decadeStr = yearMatch?.[1] ? `${yearMatch[1].slice(0, 3)}0s` : '';
  let cleanedProv = cleanArchivalProvenance(provenance);
  if (cleanedProv && yearMatch?.[1]) {
    // Strip redundant leading date prefix in provenance ("ca. 1849 ", "1861 ", "c. 1865 ") when datePart or caption renders it
    cleanedProv = cleanedProv
      .replace(new RegExp(`^(?:ca?\\.|circa)?[\\s\u00A0]*${yearMatch[1]}s?\\s+`, 'i'), '')
      .trim();
  }
  const hasYearOrDecade = Boolean(
    yearMatch?.[1] &&
      (capLow.includes(yearMatch[1]) ||
        (decadeStr && capLow.includes(decadeStr)) ||
        (cleanedProv && cleanedProv.includes(yearMatch[1])))
  );
  const datePart = dateEdtf && !hasYearOrDecade ? formatArchivalDate(dateEdtf) : '';
  if (cleanedProv) {
    // Strip leading photographer credit if already named in the caption (e.g. Alexander Gardner, Mathew Brady)
    const commaIdx = cleanedProv.indexOf(',');
    if (commaIdx > 0) {
      const lead = cleanedProv.slice(0, commaIdx).trim();
      const leadWords = lead
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 4 && w !== 'studio');
      if (leadWords.length > 0 && leadWords.every((w) => capLow.includes(w))) {
        cleanedProv = cleanedProv.slice(commaIdx + 1).trim();
      }
    }
    // Trim trailing studio/city echo after Find a Grave Memorial ID if studio is already named in caption
    cleanedProv = cleanedProv.replace(
      /(Find a Grave Memorial\s+\d+),\s*([^,]+),.*$/i,
      (full, fgPart, studioPart) => {
        const firstWord = String(studioPart).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        return firstWord.length >= 4 && capLow.includes(firstWord) ? String(fgPart) : full;
      }
    );
    const provLow = cleanedProv.replace(/\u200B/g, '').toLowerCase();
    if (
      capLow.includes(provLow.slice(0, Math.min(24, provLow.length))) ||
      /^(?:nineteenth-century|late nineteenth-century|early \d{4}s)?\s*(?:u\.s\.|illinois|studio)?\s*(?:daguerreotype|ambrotype\/photograph|ambrotype|photograph|studio portrait|portrait)$/i.test(
        provLow
      )
    ) {
      cleanedProv = '';
    }
  }
  return [datePart, cleanedProv].filter(Boolean).join(' · ');
}

/**
 * Compresses contiguous page numbers into en-dash ranges per CMOS 16.100
 * (e.g. `[10, 51, 52, 53, 54]` -> `10, 51–54`).
 */
export function compressPageRanges(
  pages: readonly number[],
  principalPages?: ReadonlySet<number>,
  asHtml = false
): string {
  const sorted = [...new Set(pages)].toSorted((a, b) => a - b);
  if (sorted.length === 0) {
    return '';
  }
  const ranges: { start: number; end: number }[] = [];
  const first = sorted[0];
  if (first === undefined) {
    return '';
  }
  let start = first;
  let prev = start;
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === undefined) continue;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push({ start, end: prev });
      start = cur;
      prev = cur;
    }
  }
  ranges.push({ start, end: prev });

  return ranges
    .map(({ start: s, end: e }) => {
      const label = s === e ? String(s) : `${s}–${e}`;
      if (asHtml && principalPages && (principalPages.has(s) || principalPages.has(e))) {
        return `<strong class="idx-principal">${label}</strong>`;
      }
      return label;
    })
    .join(', ');
}

export function stripMarkdownLinksAndImages(input: string): string {
  if (!input.includes('[')) {
    return input;
  }
  let out = '';
  let i = 0;
  while (i < input.length) {
    const isImage = input[i] === '!' && input[i + 1] === '[';
    const openBracket = isImage ? i + 1 : input[i] === '[' ? i : -1;
    if (openBracket === -1) {
      out += input[i];
      i += 1;
      continue;
    }
    const closeBracket = input.indexOf(']', openBracket + 1);
    if (closeBracket === -1) {
      out += input.slice(i);
      break;
    }
    if (input[closeBracket + 1] === '(') {
      const closeParen = input.indexOf(')', closeBracket + 2);
      if (closeParen === -1) {
        out += input.slice(i);
        break;
      }
      const label = input.slice(openBracket + 1, closeBracket);
      if (isImage || label.length > 0) {
        out += label;
        i = closeParen + 1;
        continue;
      }
    }
    out += input[i];
    i += 1;
  }
  return out;
}

export function stripMarkdownToPlain(md: string): string {
  return typographize(
    stripMarkdownLinksAndImages(stripInlineMediaStripDirectives(md))
      .replaceAll(/\[\^[^\]]+\]/g, '')
      .replaceAll(/\[src_[A-Za-z0-9_|-]+\]/g, '')
      .replaceAll(/^#{1,6}\s+/gm, '')
      .replaceAll(/^>\s?/gm, '')
      .replaceAll(/[*_`~]/g, '')
      .replaceAll(/\r?\n{2,}/g, '\n\n')
      .trim()
  );
}

/**
 * Renders Markdown narrative prose into continuous, un-broken archival HTML paragraphs
 * (preserving bold/italic emphasis, set-off blockquotes, and unwrapping hard single-line breaks).
 */
export interface InlineProofToken {
  readonly sourceId: string;
  readonly mediaId?: string | undefined;
  readonly footnoteNum?: number | undefined;
}

export interface RenderedNarrativeBlock {
  readonly kind: 'heading' | 'paragraph' | 'blockquote';
  readonly html: string;
  readonly plainText: string;
  readonly proofRefs: readonly InlineProofToken[];
  readonly inlineMediaStrips?: readonly ParsedInlineMediaStrip[] | undefined;
}

/**
 * Formats an archival proof exhibit caption for inline print placement:
 * strips internal stitching/redaction production boilerplate and trims cleanly
 * at a natural sentence or clause boundary so captions stay crisp (2–3 lines).
 */
export function formatInlineProofCaption(caption: string, maxChars = 340): string {
  const cleaned = softWrapLongArchivalTokens(
    typographize(
      stripRawArchivalJargon(
        caption
          .replace(/\s*Stitched header[^.]*\.?/gi, '')
          .replace(/\s*Unrelated neighbor rows[^.]*\.?/gi, '')
          .replace(/\s*Names of potentially living[^.]*\.?/gi, '')
          .replace(/\s*Living children[^.]*\.?/gi, '')
          .replace(/;\s*line\s+\d+\s+redacted[^.]*\.?/gi, '.')
          .replace(/;\s*younger children[^.]*\.?/gi, '.')
          .replace(/;\s*all subjects confirmed deceased/gi, '')
          .replace(/,\s*direct NARA catalog scan\b/gi, '')
          .replace(/\s*\(Find a Grave Memorial[^)]+\)/gi, '')
          // Convert numeric page/line/year ranges to en-dashes while preserving NARA ED codes (ED 59-33, ED 21-7)
          .replace(/(?<!\bED\s)(\d+)-(\d+)/g, '$1–$2')
          .replace(/\b(ED\s+\d+)–(\d+)/g, '$1-$2')
          // Close spaced date ranges per CMOS 6.78 (FEB 25 1924 - AUG 24 2005 -> FEB 25 1924–AUG 24 2005)
          .replace(/(\d{4})\s+[-–]\s+([A-Z]{3,9}\s+\d{1,2}\s+\d{4}|\d{4})/g, '$1–$2')
          .replace(/\s{2,}/g, ' ')
          .replace(/\.+$/g, '')
          .trim()
      )
    )
  );
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) {
    return `${cleaned}.`;
  }
  // Break ONLY at a complete sentence boundary (never mid-clause, never mid-parenthesis, never after abbreviations like pp. or Wm.)
  const sentenceEndRe =
    /(?<!\b[A-Z])(?<!\b(?:St|Mt|Ft|Dr|Sr|Jr|Mr|Mrs|Ms|Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Capt|Col|Gen|Maj|Lt|Sgt|Corp|Pvt|Hon|Prof|Rev|Dea|No|Nos|Ed|Vol|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec|ca|c|pp|p|pg|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|Ch|Bk|Pt|Ser|Ln|Sh|Ave|Rd|Blvd|approx|vs|etc))\.\s+/gi;
  let bestEnd = 0;
  for (const m of cleaned.matchAll(sentenceEndRe)) {
    const endIdx = (m.index ?? 0) + 1;
    if (endIdx > maxChars) continue;
    const prefix = cleaned.slice(0, endIdx);
    const openParens = (prefix.match(/\(/g) ?? []).length;
    const closeParens = (prefix.match(/\)/g) ?? []).length;
    if (openParens > closeParens) continue;
    bestEnd = endIdx;
  }
  if (bestEnd >= 55) {
    return `${cleaned.slice(0, bestEnd).replace(/\.+$/g, '').trim()}.`;
  }
  // Fallback: close cleanly before a trailing open parenthesis or semicolon clause without raw ellipsis
  const semiIdx = cleaned.lastIndexOf(';', maxChars);
  if (semiIdx >= 65) {
    const semiPrefix = cleaned.slice(0, semiIdx).trim();
    if (hasBalancedParens(semiPrefix)) {
      return `${semiPrefix}.`;
    }
  }
  if (cleaned.length <= Math.max(maxChars, 130)) {
    return `${cleaned}.`;
  }
  const limit = Math.max(1, maxChars - 1);
  const commaIdx = cleaned.lastIndexOf(', ', limit);
  const spaceIdx = cleaned.lastIndexOf(' ', limit);
  const cutIdx = commaIdx >= Math.floor(limit * 0.55) ? commaIdx : spaceIdx > 0 ? spaceIdx : limit;
  let truncated = cleaned
    .slice(0, cutIdx)
    .replace(/[,:;\s–—-]+$/g, '')
    .trim();
  if (!hasBalancedParens(truncated)) {
    const openIdx = truncated.lastIndexOf('(');
    if (openIdx >= Math.floor(limit * 0.4)) {
      truncated = truncated
        .slice(0, openIdx)
        .replace(/[,:;\s–—-]+$/g, '')
        .trim();
    }
  }
  // Never end a truncated caption on a dangling personal-name abbreviation (e.g. "laborer Wm.")
  truncated = truncated
    .replace(
      /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i,
      ''
    )
    .replace(/[,:;\s–—-]+$/g, '')
    .trim();
  return `${truncated || cleaned.slice(0, limit)}…`;
}

function formatInlineMarkdownAndFootnotes(
  joined: string,
  proofRefs: InlineProofToken[],
  resolveFootnote?: ((sourceId: string) => number | null) | undefined
): string {
  return escapeHtml(joined)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(?:\s*\[\^[^\]]+\]|\s*\[src_[A-Za-z0-9_|-]+\])+/g, (cluster) => {
      const nums: number[] = [];
      for (const m of cluster.matchAll(/\[(?:\^([^\]]+)|(src_[A-Za-z0-9_|-]+))\]/g)) {
        const matchedBody = m[1] ?? m[2] ?? '';
        const rawToken = matchedBody.trim();
        const pipeIdx = rawToken.indexOf('|');
        const sourceId = (pipeIdx >= 0 ? rawToken.slice(0, pipeIdx) : rawToken).trim();
        const mediaId = pipeIdx >= 0 ? rawToken.slice(pipeIdx + 1).trim() || undefined : undefined;
        const n = resolveFootnote?.(sourceId) ?? null;
        if (n && !nums.includes(n)) {
          nums.push(n);
        }
        if (sourceId) {
          proofRefs.push({
            sourceId,
            mediaId,
            footnoteNum: n ?? undefined,
          });
        }
      }
      return nums.length > 0 ? `<sup class="cite-ref">${nums.toSorted((a, b) => a - b).join(',')}</sup>` : '';
    });
}

/**
 * Renders Markdown narrative prose into structured archival HTML blocks while
 * properly parsing set-off blockquotes (`> ...`) and both `[^source_id]` and
 * `[^source_id|media_id]` inline proof citation tokens so print biographies carry
 * CMOS superscripts AND link each paragraph to its cited primary-source proof scans.
 */
export function renderMarkdownBlocksWithProofs(
  md: string,
  options?: {
    readonly dropCapFirst?: boolean | undefined;
    readonly citeSuperscript?: string | undefined;
    readonly resolveFootnote?: ((sourceId: string) => number | null) | undefined;
    readonly stripLeadingH1?: boolean | undefined;
  }
): RenderedNarrativeBlock[] {
  let cleaned = stripMarkdownLinksAndImages(md).replaceAll(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return [];
  }
  cleaned = cleaned
    .replace(/(?:^|\n)[ \t]*(#{1,6}[ \t]+[^\n]+)(?=\n|$)/g, '\n\n$1\n\n')
    .replace(/(?:^|\n)[ \t]*(\[\[media:[^\n\]]*\]\])(?=\n|$)/g, '\n\n$1\n\n');

  const rawBlocks = cleaned
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const blocks: RenderedNarrativeBlock[] = [];
  const pendingLeadingStrips: ParsedInlineMediaStrip[] = [];
  const appendBlock = (next: RenderedNarrativeBlock): void => {
    if (pendingLeadingStrips.length > 0) {
      const attached = pendingLeadingStrips.splice(0, pendingLeadingStrips.length);
      blocks.push({ ...next, inlineMediaStrips: attached });
      return;
    }
    blocks.push(next);
  };
  let appliedDropCap = false;

  let isFirstBlock = true;
  for (const block of rawBlocks) {
    if (/^\[\[media:[^\]]*\]\]$/.test(block)) {
      const parsedStrip = parseInlineMediaStripLine(block);
      if (parsedStrip) {
        const last = blocks[blocks.length - 1];
        if (last) {
          blocks[blocks.length - 1] = {
            ...last,
            inlineMediaStrips: [...(last.inlineMediaStrips ?? []), parsedStrip],
          };
        } else {
          pendingLeadingStrips.push(parsedStrip);
        }
      }
      continue;
    }
    const h1Match = /^#\s+(.+)$/.exec(block);
    if (h1Match && isFirstBlock && options?.stripLeadingH1) {
      isFirstBlock = false;
      continue;
    }
    isFirstBlock = false;
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(block);
    if (headingMatch?.[1]) {
      const normalizedHead = typographize(headingMatch[1].trim()).replace(/\b(?:ca|CA|Ca)\.\s*/g, 'c.\u00A0');
      // Protect lowercase scholarly "c." from CSS text-transform: uppercase on .bio-subhead
      const headHtml = escapeHtml(normalizedHead).replace(/\bc\.\s*/g, '<span class="no-caps">c.</span> ');
      appendBlock({
        kind: 'heading',
        html: `<h4 class="bio-subhead">${headHtml}</h4>`,
        plainText: normalizedHead,
        proofRefs: [],
      });
      continue;
    }

    // Set-off Markdown blockquote (`> ...`) rendered as a classic indented italic block
    const blockLines = block.split('\n');
    if (blockLines.every((ln) => /^>\s?/.test(ln.trim()))) {
      const unwrappedQuote = typographize(
        blockLines
          .map((ln) => ln.trim().replace(/^>\s?/, ''))
          .join(' ')
          .replace(/\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\s*,\s*/gi, '(')
          .replace(/\s*\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\)/gi, '')
          .replace(/`(?:per|src|evt|pla|med)_[a-z0-9_]+`/gi, '')
          .replaceAll(/\s{2,}/g, ' ')
          .trim()
      );
      if (unwrappedQuote) {
        const quoteProofRefs: InlineProofToken[] = [];
        const quoteFormatted = formatInlineMarkdownAndFootnotes(
          unwrappedQuote,
          quoteProofRefs,
          options?.resolveFootnote
        );
        const quotePlain = unwrappedQuote
          .replaceAll(/\[\^[^\]]+\]/g, '')
          .replaceAll(/\[src_[A-Za-z0-9_|-]+\]/g, '')
          .replace(/(^|[^\p{L}\p{N}])_([^_]+)_(?=$|[^\p{L}\p{N}])/gu, '$1$2')
          .replaceAll(/[*`~]/g, '')
          .trim();
        appendBlock({
          kind: 'blockquote',
          html: `<blockquote class="bio-blockquote">${quoteFormatted}</blockquote>`,
          plainText: quotePlain,
          proofRefs: quoteProofRefs,
        });
      }
      continue;
    }

    // Unwrap single newlines inside a paragraph so text flows cleanly with zero sawtooth orphans
    const joined = typographize(
      block
        .replace(/\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\s*,\s*/gi, '(')
        .replace(/\s*\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\)/gi, '')
        .replace(/`(?:per|src|evt|pla|med)_[a-z0-9_]+`/gi, '')
        .replaceAll(/\n+/g, ' ')
        .replaceAll(/\s{2,}/g, ' ')
        .trim()
    );
    if (!joined) {
      continue;
    }

    const proofRefs: InlineProofToken[] = [];
    const formatted = formatInlineMarkdownAndFootnotes(joined, proofRefs, options?.resolveFootnote);

    const isFirstProse = !appliedDropCap && Boolean(options?.dropCapFirst);
    if (isFirstProse) {
      appliedDropCap = true;
    }
    const cls = isFirstProse ? 'bio-para bio-para-opening' : 'bio-para';
    const plainText = joined
      .replaceAll(/\[\^[^\]]+\]/g, '')
      .replaceAll(/\[src_[A-Za-z0-9_|-]+\]/g, '')
      .replace(/(^|[^\p{L}\p{N}])_([^_]+)_(?=$|[^\p{L}\p{N}])/gu, '$1$2')
      .replaceAll(/[*`~]/g, '')
      .trim();
    appendBlock({
      kind: 'paragraph',
      html: `<p class="${cls}">${formatted}</p>`,
      plainText,
      proofRefs,
    });
  }

  // Only append fallback narrative-level superscript if NO inline footnotes were already rendered
  const hasAnyInlineSup = blocks.some((b) => b.html.includes('class="cite-ref"'));
  if (!hasAnyInlineSup && options?.citeSuperscript && blocks.length > 0) {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const target = blocks[i];
      if (target && target.kind === 'paragraph' && target.html.endsWith('</p>')) {
        blocks[i] = {
          ...target,
          html: `${target.html.slice(0, -4)}<sup class="cite-ref">${escapeHtml(options.citeSuperscript)}</sup></p>`,
        };
        break;
      }
    }
  }

  return blocks;
}

function cleanOrphanedCitationSlashes(value: string): string {
  return value
    .replace(/\s*\(\s*©\s*\/\s*\.?\s*$/g, '')
    .replace(/\s+\/\s*(?=[,.;:)\]]|$)/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

/**
 * Formats an archival SourceRecord into CMOS / Evidence Explained bibliographic prose
 * (removing raw middot dumps, nested double parentheses, and duplicate repository names).
 */
export function formatEvidenceExplainedSource(
  src: SourceRecord,
  asHtml = false
): { readonly text: string; readonly html: string } {
  let rawCitation = cleanOrphanedCitationSlashes(
    typographize(src.citation.trim()).replace(/\.+$/, '').replace(/”,/g, ',”')
  );
  // Convert remaining ASCII numeric page/line/year ranges to proper en-dashes while preserving URLs/DOIs/ARKs
  rawCitation = rawCitation.replace(/(?<![/:A-Za-z0-9._-])(\d+)-(\d+)(?![/:A-Za-z0-9._-])/g, '$1–$2');
  // Expand postal abbreviation in imprint (e.g., Shepherdsville, KY: -> Shepherdsville, Kentucky:)
  rawCitation = rawCitation.replace(/,\s*KY:/g, ', Kentucky:');
  // Correct NARA Record Group 64 -> Record Group 29 on U.S. Federal Census citations
  if (/federal\s+census|united\s+states\s+census|\b1[789]\d0\s+u\.?s\.?\s+census/i.test(rawCitation)) {
    rawCitation = rawCitation.replace(/Record Group\s+64\b/gi, 'Record Group 29');
  }
  // Collapse accidental duplicate repository echoes inside raw citation strings (e.g. Library of Virginia)
  rawCitation = rawCitation.replace(/(Library of Virginia)([^.]*?)[,;]\s*Library of Virginia/gi, '$1$2');
  const parts: string[] = [rawCitation];

  const lowerCit = rawCitation.toLowerCase();
  const rawExtras: string[] = [];
  if (src.author?.trim()) {
    const authTrim = src.author.trim();
    if (!lowerCit.includes(authTrim.toLowerCase())) {
      rawExtras.push(typographize(authTrim));
    }
  }
  if (src.publisher?.trim()) {
    const pubTrim = src.publisher.trim();
    const pubLow = pubTrim.toLowerCase();
    // Retain municipal/society publishers when their name only appeared inside a book title ("History of the Town of Hingham...")
    const onlyInBookTitle =
      lowerCit.includes(`history of the ${pubLow}`) &&
      lowerCit.indexOf(pubLow) === lowerCit.indexOf(`history of the ${pubLow}`) + 'history of the '.length;
    if (!lowerCit.includes(pubLow) || onlyInBookTitle) {
      rawExtras.push(typographize(pubTrim));
    }
  }
  if (src.repository?.trim()) {
    const repoTrim = src.repository.trim();
    if (!lowerCit.includes(repoTrim.toLowerCase())) {
      rawExtras.push(typographize(repoTrim));
    }
  }

  // Deduplicate repeated institutional prefixes across base citation and author/publisher/repository clauses
  // while preserving NARA Series NAIDs, microfilm M/T roll locators, and repository cities/divisions.
  const basePart = parts[0] ?? '';
  const dedupedParts: string[] = [basePart];
  const baseLower = basePart.toLowerCase();
  if (rawExtras.length > 0) {
    const cleanedExtras: string[] = [];
    for (const rawEx of rawExtras) {
      let ex = cleanOrphanedCitationSlashes(rawEx.trim());
      if (!ex) continue;

      // Normalize "Library of Congress, Abraham Lincoln papers..." -> "Abraham Lincoln Papers..." when LoC follows in repository
      if (
        /^Library of Congress,\s*Abraham Lincoln papers/i.test(ex) &&
        rawExtras.some((other) => /Library of Congress\s+Manuscript Division/i.test(other))
      ) {
        ex = ex
          .replace(/^Library of Congress,\s*/i, '')
          .replace(/Abraham Lincoln papers/i, 'Abraham Lincoln Papers');
      }
      // Normalize "Chronicling America, Library of Congress" + "Library of Congress Serial..." -> "Chronicling America"
      if (
        /^Chronicling America,\s*Library of Congress$/i.test(ex) &&
        rawExtras.some((other) => /Library of Congress\s+Serial/i.test(other))
      ) {
        ex = 'Chronicling America';
      }
      // Strip "NEHGS," acronym echo when full "New England Historic Genealogical Society" is already present
      if (
        /^NEHGS,\s*/i.test(ex) &&
        (baseLower.includes('new england historic genealogical society') ||
          cleanedExtras.some((p) => p.toLowerCase().includes('new england historic genealogical society')))
      ) {
        ex = ex.replace(/^NEHGS,\s*/i, '').trim();
      }

      // Handle NARA parenthetical publisher + NARA repository pairs cleanly without losing Series NAIDs or city
      const naraParenMatch =
        /^National Archives(?: and Records Administration|\s*\(NARA\))?\s*\(([^)]+)\)$/i.exec(ex);
      if (naraParenMatch?.[1] && naraParenMatch[1].trim().toUpperCase() !== 'NARA') {
        const novelBits = naraParenMatch[1]
          .split(/,\s*/)
          .map((b) => b.trim())
          .filter((b) => b.length > 0 && !baseLower.includes(b.toLowerCase()));
        if (baseLower.includes('national archives') || baseLower.includes('nara')) {
          ex =
            novelBits.length > 0
              ? baseLower.includes('national archives')
                ? novelBits.join(', ')
                : `National Archives and Records Administration (${novelBits.join(', ')})`
              : baseLower.includes('national archives')
                ? ''
                : 'National Archives and Records Administration';
        } else {
          ex =
            novelBits.length > 0
              ? `National Archives and Records Administration (${novelBits.join(', ')})`
              : 'National Archives and Records Administration';
        }
      } else if (
        /^National Archives(?: and Records Administration)?(?:\s*\(NARA\))?(?:,\s*(.+))?$/i.test(ex)
      ) {
        const cityMatch =
          /^National Archives(?: and Records Administration)?(?:\s*\(NARA\))?(?:,\s*(.+))?$/i.exec(ex);
        const hasNaraAlready =
          baseLower.includes('national archives') ||
          cleanedExtras.some((p) => p.toLowerCase().includes('national archives'));
        if (hasNaraAlready) {
          ex = cityMatch?.[1]?.trim() ?? '';
        }
      }

      const isOnlyInBookTitle = (needleLow: string): boolean =>
        (baseLower.includes(`history of the ${needleLow}`) &&
          baseLower.indexOf(needleLow) ===
            baseLower.indexOf(`history of the ${needleLow}`) + 'history of the '.length) ||
        (baseLower.includes(`history of ${needleLow}`) &&
          baseLower.indexOf(needleLow) ===
            baseLower.indexOf(`history of ${needleLow}`) + 'history of '.length);

      // Strip leading institutional prefix if already present in baseLower OR an earlier cleanedExtras item
      const commaIdx = ex.indexOf(',');
      if (commaIdx > 4 && !isOnlyInBookTitle(ex.toLowerCase())) {
        const instPrefix = ex.slice(0, commaIdx).trim();
        const instLow = instPrefix.toLowerCase();
        const prefixAlreadyPresent =
          instLow.length >= 8 &&
          !isOnlyInBookTitle(instLow) &&
          (baseLower.includes(instLow) ||
            cleanedExtras.some((prev) => prev.toLowerCase().startsWith(instLow)));
        if (prefixAlreadyPresent) {
          ex = ex.slice(commaIdx + 1).trim();
        }
      }

      if (!ex) continue;
      const exLow = ex.toLowerCase();
      if (baseLower.includes(exLow) && !isOnlyInBookTitle(exLow)) {
        continue;
      }

      const hasBoundaryOverlap = (shorter: string, longer: string): boolean =>
        longer === shorter ||
        longer.startsWith(`${shorter},`) ||
        longer.startsWith(`${shorter};`) ||
        longer.startsWith(`${shorter} (`) ||
        longer.endsWith(`, ${shorter}`);

      const existingIdx = cleanedExtras.findIndex((prev) => {
        const pLow = prev.toLowerCase();
        return hasBoundaryOverlap(pLow, exLow) || hasBoundaryOverlap(exLow, pLow);
      });
      if (existingIdx >= 0) {
        const prev = cleanedExtras[existingIdx] ?? '';
        if (ex.length > prev.length) {
          cleanedExtras[existingIdx] = ex;
        }
      } else {
        cleanedExtras.push(ex);
      }
    }
    if (cleanedExtras.length > 0) {
      dedupedParts.push(cleanedExtras.join(', '));
    }
  }
  const text = `${cleanOrphanedCitationSlashes(dedupedParts.join('; ').replace(/\.+$/, ''))}.`;

  if (!asHtml) {
    return { text, html: text };
  }

  // Italicize known book/newspaper titles in HTML output for CMOS fidelity
  let html = escapeHtml(text);
  for (const pat of TITLE_ITALIC_PATTERNS) {
    html = html.replace(pat, (m) => `<em>${m}</em>`);
  }
  // General CMOS book-title rule: italicize capitalized titles immediately preceding a parenthetical imprint "(City: Publisher, Year)"
  html = html.replace(BOOK_IMPRINT_TITLE_RE, (_m, pre: string, title: string, imprint: string) =>
    title.includes('<em>') ? `${pre}${title}${imprint}` : `${pre}<em>${title.trim()}</em>${imprint}`
  );

  return { text, html };
}

/**
 * Detects unverified demo/draft stub sources so they are never printed as authoritative
 * museum-grade endnotes.
 */
export function isDraftPlaceholderSource(src: SourceRecord): boolean {
  const combined = `${src.citation} ${src.author ?? ''} ${src.repository ?? ''}`.toLowerCase();
  return (
    combined.includes('compiled demo tree') ||
    combined.includes('local research queue') ||
    combined.includes('pending primary verification')
  );
}

/**
 * Builds a clean, disambiguated index name for a person (disambiguating homonyms
 * by lifespan when two people share the exact same surname + given name).
 */
export function buildPersonIndexName(person: Person, lifespan: string, hasHomonym: boolean): string {
  const cleanFull = cleanPersonDisplayName(person.full_name);
  let givenDisplay = cleanPersonDisplayName(person.given_name);
  if (person.surname) {
    const cleanSur = cleanPersonDisplayName(person.surname);
    const strippedNickFull = cleanFull.replace(/\s+“[^”]+”/g, '').trim();
    const escSur = cleanSur.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Extract full given + middle initial/name before surname (e.g. "Levi O. Todd" -> "Levi O.")
    // while avoiding trailing married surnames when `person.surname` is an internal maiden token ("Elizabeth Todd Edwards" -> "Elizabeth").
    const surMatch = new RegExp(
      `^(.+?)\\s+${escSur}(?:\\s+(?:Jr\\.?|Sr\\.?|II|III|IV|V|[A-Z][a-z]+))?$`
    ).exec(strippedNickFull);
    if (surMatch?.[1] && surMatch[1].toLowerCase().startsWith(givenDisplay.toLowerCase())) {
      givenDisplay = surMatch[1].trim();
    }
  }
  const base = person.surname ? `${person.surname}, ${givenDisplay}` : cleanFull;
  if (hasHomonym && lifespan && lifespan !== 'Dates unknown') {
    return `${base} (${lifespan})`;
  }
  return base;
}

export function formatConfidenceBadge(confidence?: string): {
  readonly label: string;
  readonly tier: 'confirmed' | 'inferred' | 'possible';
} {
  const norm = (confidence ?? 'high').toLowerCase();
  if (norm === 'high' || norm === 'confirmed') {
    return { label: 'Confirmed', tier: 'confirmed' };
  }
  if (norm === 'medium' || norm === 'inferred') {
    return { label: 'Inferred', tier: 'inferred' };
  }
  return { label: 'Possible', tier: 'possible' };
}

const ALLOWED_SERVER_MEDIA_PATH_PREFIXES = [
  '/api/plugins/book-publishing/media/',
  '/media/',
  '/sources/',
] as const;

const IMAGE_URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function hasUriControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasPathTraversalSegment(pathname: string): boolean {
  for (const seg of pathname.split('/')) {
    try {
      const decoded = decodeURIComponent(seg);
      if (decoded === '..' || decoded.includes('..')) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function isRenderableImageUri(file?: string | null, mediaBaseUrl?: string | null): boolean {
  if (!file?.trim()) {
    return false;
  }
  const f = file.trim();
  if (hasUriControlChar(f) || /^[/\\]{2}/.test(f)) {
    return false;
  }
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(f)) {
    return true;
  }

  const trimmedBase = mediaBaseUrl?.trim();
  if (trimmedBase) {
    let allowedOrigin: string;
    try {
      const baseParsed = new URL(trimmedBase);
      if (baseParsed.protocol !== 'http:' && baseParsed.protocol !== 'https:') {
        return false;
      }
      allowedOrigin = baseParsed.origin;
    } catch {
      return false;
    }
    if (!/^https?:\/\//i.test(f)) {
      return false;
    }
    try {
      const parsed = new URL(f);
      if (parsed.origin !== allowedOrigin || parsed.username || parsed.password) {
        return false;
      }
      if (hasPathTraversalSegment(parsed.pathname)) {
        return false;
      }
      return ALLOWED_SERVER_MEDIA_PATH_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix));
    } catch {
      return false;
    }
  }

  if (IMAGE_URI_SCHEME_RE.test(f)) {
    if (!/^https?:\/\//i.test(f)) {
      return false;
    }
    try {
      const parsed = new URL(f);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password
      );
    } catch {
      return false;
    }
  }

  return f.startsWith('/') || /\.(?:jpe?g|png|webp|gif|svg)$/i.test(f);
}

/**
 * Collapses consecutive footnote numbers into compact CMOS en-dash ranges
 * (e.g. [74, 93, 104, 105, 107, 108, 109] -> "74,93,104–105,107–109").
 */
export function formatCompactNoteRefs(nums: readonly number[]): string {
  const unique = [...new Set(nums)].toSorted((a, b) => a - b);
  const first = unique[0];
  if (first === undefined) return '';
  const parts: string[] = [];
  let start = first;
  let prev = start;
  for (let i = 1; i < unique.length; i += 1) {
    const cur = unique[i];
    if (cur === undefined) continue;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? String(start) : `${start}–${prev}`);
      start = cur;
      prev = cur;
    }
  }
  parts.push(start === prev ? String(start) : `${start}–${prev}`);
  return parts.join(',');
}

/**
 * Formats an NGSQ register number for human print and EPUB display by stripping
 * any leading `#` hashtag prefix (including `under #5` -> `under 5`), leaving
 * underlying ledger and Book IR register strings untouched.
 */
export function formatDisplayRegisterNumber(raw: string): string {
  return raw
    .trim()
    .replace(/^#/, '')
    .replace(/^(under\s+)#/i, '$1');
}

const CLAUSE_ABBREV_END_RE =
  /(?:^|[\s.(])(?:(?:[A-Z]\.){1,3}[A-Z]|[A-Z]|U\.S|U\.K|D\.C|St|Mt|Ft|Ave|Rd|Blvd|Dr|Sr|Jr|Mr|Mrs|Ms|Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|No|Nos|Ed|Vol|Lib|Rev|Dea|Capt|Col|Gen|Maj|Lt|Sgt|Corp|Pvt|Hon|Prof|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec|ca|c|pp|p|pg|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|Ch|Bk|Pt|Ser|Ln|Sh|approx|vs|etc)$/i;

const CLAUSE_TRAILING_STOPWORD_RE =
  /\s+(?:a|an|the|of|in|on|at|by|for|to|from|with|and|or|his|her|their|its|as|during|before|after|who|whom|whose|which|that|where|when|while|into|onto|upon|over|under|through|across|along|beside|between|among|within|without|against|toward|towards|around|about|near|since|until|was|were|is|are|had|has|have|being|been)$/i;

/**
 * Strips raw URLs, pipe-delimited asset links, long hex hashes, and raw Markdown
 * emphasis wrappers from left-rail cameo captions/provenance so narrow `.dossier-rail`
 * blocks never overflow horizontally or waste vertical lines on URLs.
 */
export function sanitizePortraitRailText(raw: string): string {
  return raw
    .replace(/\s*\|\s*https?:\/\/\S+/gi, '')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/gi, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/,?\s*\b(?:IO_)?[0-9a-f]{24,}\b/gi, '')
    .replace(/\s*->\s*/g, ' — ')
    .replace(/\*+([^*]+)\*+/g, '$1')
    .replace(/\*+/g, '')
    .replace(/\s*[|;]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Separates YAML single-newline full paragraphs (where two consecutive >=160-char prose
 * lines end with terminal sentence punctuation + optional footnotes and begin a new
 * capitalized paragraph) while leaving short hard-wrapped Markdown lines untouched.
 */
export function normalizeSingleNewlineMarkdownParagraphs(md: string): string {
  const lines = md.split('\n');
  if (lines.length <= 1) {
    return md;
  }
  const isProseLine = (ln: string): boolean => {
    const t = ln.trim();
    return t.length > 0 && !/^#{1,6}\s/.test(t) && !/^>\s?/.test(t) && !/^[-*+]\s/.test(t);
  };
  const endsCompleteParagraph = (ln: string): boolean =>
    /[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s*$/.test(ln.trim());
  const startsNewParagraph = (ln: string): boolean => /^(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ]/.test(ln.trim());

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i] ?? '';
    out.push(cur);
    const nxt = lines[i + 1];
    if (
      nxt !== undefined &&
      isProseLine(cur) &&
      isProseLine(nxt) &&
      cur.trim().length >= 160 &&
      endsCompleteParagraph(cur) &&
      startsNewParagraph(nxt)
    ) {
      out.push('');
    }
  }
  return out.join('\n');
}

export interface TrimTextToClauseBoundaryOptions {
  /**
   * Controls clause-boundary trimming strategy:
   * - `'editorial'` (default, used by IR/Typst compiler): abbreviation-aware sentence/clause scan,
   *   trailing stopword and abbreviated-title stripping, ellipsis fallback (`…`), and trailing-period
   *   enforcement even when `raw.trim().length <= maxChars`.
   * - `'basic'` (used by HTML/EPUB compiler): separator scan (`; `, ` · `, `, `, ` — `, ` – `) with
   *   word/parenthesis fallback and no ellipsis or under-limit period insertion.
   */
  readonly mode?: 'editorial' | 'basic' | undefined;
}

/**
 * Enforces a strict maximum character length at a clean clause/word boundary while
 * keeping parentheses balanced (preventing unclosed parentheticals or uncapped run-ons).
 */
export function trimTextToClauseBoundary(
  raw: string,
  maxChars: number,
  ensureTrailingPeriod = false,
  options?: TrimTextToClauseBoundaryOptions
): string {
  const mode = options?.mode ?? 'editorial';
  const trimmed = raw.trim();

  if (mode === 'basic') {
    if (!trimmed || trimmed.length <= maxChars) {
      return trimmed;
    }
    let slice = trimmed.slice(0, maxChars);
    const clauseMatch = Math.max(
      slice.lastIndexOf('; '),
      slice.lastIndexOf(' · '),
      slice.lastIndexOf(', '),
      slice.lastIndexOf(' — '),
      slice.lastIndexOf(' – ')
    );
    if (clauseMatch >= Math.floor(maxChars * 0.55)) {
      slice = slice.slice(0, clauseMatch);
    } else {
      const spIdx = slice.lastIndexOf(' ');
      if (spIdx >= Math.floor(maxChars * 0.5)) {
        slice = slice.slice(0, spIdx);
      }
    }
    const openParens = (slice.match(/\(/g) ?? []).length;
    const closeParens = (slice.match(/\)/g) ?? []).length;
    if (openParens > closeParens) {
      const lastOpen = slice.lastIndexOf('(');
      if (lastOpen >= 24) {
        slice = slice.slice(0, lastOpen);
      }
    }
    const clean = slice
      .replace(/[,;·:\s–—-]+$/g, '')
      .replace(/\.+$/g, '')
      .trim();
    if (!clean) {
      return trimmed.slice(0, maxChars).trim();
    }
    return ensureTrailingPeriod ? `${clean}.` : clean;
  }

  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= maxChars) {
    if (!ensureTrailingPeriod) {
      return trimmed;
    }
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  }
  const limit = Math.max(24, maxChars);
  const minCut = Math.floor(limit * 0.54);
  let cutIdx = -1;
  let usedWordFallback = false;

  for (const sep of ['. ', '; ', ' — ', ' – ', ', ']) {
    let searchFrom = limit;
    while (searchFrom >= minCut) {
      const idx = trimmed.lastIndexOf(sep, searchFrom);
      if (idx < minCut) break;
      if (sep === '. ' && CLAUSE_ABBREV_END_RE.test(trimmed.slice(0, idx))) {
        searchFrom = idx - 1;
        continue;
      }
      cutIdx = idx;
      if (sep === ', ' && ensureTrailingPeriod) {
        usedWordFallback = true;
      }
      break;
    }
    if (cutIdx >= minCut) break;
  }

  if (cutIdx < minCut) {
    const spaceIdx = trimmed.lastIndexOf(' ', limit);
    if (spaceIdx >= minCut) {
      cutIdx = spaceIdx;
      usedWordFallback = true;
    }
  }

  let slice = (cutIdx > 0 ? trimmed.slice(0, cutIdx) : trimmed.slice(0, limit))
    .replace(/[,;·:\s–—-]+$/g, '')
    .trim();
  const openParens = (slice.match(/\(/g) ?? []).length;
  const closeParens = (slice.match(/\)/g) ?? []).length;
  if (openParens > closeParens) {
    const lastOpen = slice.lastIndexOf('(');
    if (lastOpen >= minCut * 0.7) {
      slice = slice
        .slice(0, lastOpen)
        .replace(/[,;·:\s–—-]+$/g, '')
        .trim();
      usedWordFallback = true;
    }
  }
  while (CLAUSE_TRAILING_STOPWORD_RE.test(slice) && slice.indexOf(' ') >= 16) {
    slice = slice
      .replace(CLAUSE_TRAILING_STOPWORD_RE, '')
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (
    /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i.test(
      slice
    ) &&
    slice.indexOf(' ') >= 16
  ) {
    slice = slice
      .replace(
        /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i,
        ''
      )
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (!usedWordFallback) {
    slice = slice.replace(/\.+$/g, '').trim();
  }
  if (!slice) {
    return trimmed.slice(0, limit).trim();
  }
  if (usedWordFallback) {
    return `${slice.replace(/\.+$/g, '')}…`;
  }
  return ensureTrailingPeriod ? `${slice}.` : slice;
}

export interface SplitOversizedOpeningMarkdownParagraphOptions {
  /**
   * Controls splitting strategy:
   * - `'raw-period'` (default, used by IR/Typst compiler): raw-character length check with
   *   abbreviation-guarded backward period scan and attached footnote preservation.
   * - `'balanced-markdown'` (used by HTML/EPUB compiler): `stripMarkdownToPlain` length measurement
   *   with balanced parenthesis, bracket, and bold/italic marker checks.
   */
  readonly mode?: 'raw-period' | 'balanced-markdown' | undefined;
}

/**
 * Splits an oversized opening Markdown prose paragraph at a clean sentence boundary
 * (keeping trailing `[^source|media]` tokens attached to their sentence).
 */
export function splitOversizedOpeningMarkdownParagraph(
  md: string,
  maxChars = 1020,
  options?: SplitOversizedOpeningMarkdownParagraphOptions
): string {
  const mode = options?.mode ?? 'raw-period';

  if (mode === 'balanced-markdown') {
    const normalized = md
      .replace(/\r\n/g, '\n')
      .replace(/(?:^|\n)[ \t]*(#{1,6}[ \t]+[^\n]+)(?=\n|$)/g, '\n\n$1\n\n')
      .trim();
    if (!normalized) {
      return md;
    }
    const blocks = normalized
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    let targetIdx = -1;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i] ?? '';
      if (/^#\s+/.test(b) && i === 0) continue;
      if (/^#{1,6}\s+/.test(b) || /^>\s?/.test(b)) continue;
      targetIdx = i;
      break;
    }
    if (targetIdx < 0) {
      return normalized;
    }
    const para = blocks[targetIdx] ?? '';
    const totalPlainLen = stripMarkdownToPlain(para).length;
    if (totalPlainLen <= maxChars) {
      return normalized;
    }

    const minPlainPart1 = Math.max(200, Math.floor(maxChars * 0.4));
    const minPlainPart2 = 120;
    const sentenceBreakRe =
      /(?<!\b[A-Z])(?<!\b(?:St|Dr|Sr|Jr|Mr|Mrs|Ms|Rev|Hon|Capt|Col|Lt|Gen|Gov|Prof|No|Nos|Ed|Vol|pp|p|ca|c|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|approx|vs|etc))[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s+(?=(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ0-9])/g;

    const isBalancedMarkdownPrefix = (prefix: string): boolean => {
      const openP = (prefix.match(/\(/g) ?? []).length;
      const closeP = (prefix.match(/\)/g) ?? []).length;
      if (openP !== closeP) return false;
      const openB = (prefix.match(/\[/g) ?? []).length;
      const closeB = (prefix.match(/\]/g) ?? []).length;
      if (openB !== closeB) return false;
      const doubleStars = (prefix.match(/\*\*/g) ?? []).length;
      if (doubleStars % 2 !== 0) return false;
      const singleStars = (prefix.replace(/\*\*/g, '').match(/\*/g) ?? []).length;
      if (singleStars % 2 !== 0) return false;
      return true;
    };

    let bestCut = -1;
    let fallbackValidCut = -1;
    for (const m of para.matchAll(sentenceBreakRe)) {
      const matchStart = m.index ?? 0;
      const matchText = m[0] ?? '';
      const trimmedMatch = matchText.trimEnd();
      const cutIdx = matchStart + trimmedMatch.length;
      const prefix = para.slice(0, cutIdx).trim();
      const suffix = para.slice(cutIdx).trim();
      if (!prefix || !suffix) continue;
      if (!isBalancedMarkdownPrefix(prefix)) continue;
      const p1Len = stripMarkdownToPlain(prefix).length;
      const p2Len = stripMarkdownToPlain(suffix).length;
      if (p2Len < minPlainPart2) continue;
      if (fallbackValidCut < 0 && p1Len >= 140) {
        fallbackValidCut = cutIdx;
      }
      if (p1Len <= maxChars && p1Len >= minPlainPart1) {
        bestCut = cutIdx;
      }
    }

    const chosenCut = bestCut > 0 ? bestCut : fallbackValidCut <= maxChars ? fallbackValidCut : -1;
    if (chosenCut <= 0) {
      return normalized;
    }

    const part1 = para.slice(0, chosenCut).trim();
    const part2 = para.slice(chosenCut).trim();
    if (!part1 || !part2) {
      return normalized;
    }
    blocks.splice(targetIdx, 1, part1, part2);
    return blocks.join('\n\n');
  }

  const blocks = md.split(/\n\s*\n/);
  const firstIdx = blocks.findIndex((b) => {
    const t = b.trim();
    return Boolean(t) && !t.startsWith('#') && !t.startsWith('>');
  });
  if (firstIdx < 0) return md;
  const first = blocks[firstIdx]?.trim() ?? '';
  if (first.length <= maxChars) return md;
  const minSplit = Math.floor(maxChars * 0.48);
  const maxSplit = Math.min(first.length - 80, maxChars);
  let splitAt = -1;
  for (let i = maxSplit; i >= minSplit; i -= 1) {
    if (first[i] === '.' && first[i + 1] === ' ' && !CLAUSE_ABBREV_END_RE.test(first.slice(0, i))) {
      // Advance past any immediately attached footnote token like `[^src_id]`
      let endPos = i + 1;
      const rest = first.slice(endPos);
      const fnMatch = /^(\[\^[^\]]+\])+/.exec(rest);
      if (fnMatch) {
        endPos += fnMatch[0].length;
      }
      splitAt = endPos;
      break;
    }
  }
  if (splitAt < 0) return md;
  const partA = first.slice(0, splitAt).trim();
  const partB = first.slice(splitAt).trim();
  if (!partA || !partB) return md;
  const nextBlocks = [...blocks];
  nextBlocks.splice(firstIdx, 1, partA, partB);
  return nextBlocks.join('\n\n');
}

export interface BookCitationRegistry {
  readonly canonicalSourceKey: (src: SourceRecord) => string;
  readonly registerSource: (sourceId: string) => number | null;
  readonly citedSourceNumbers: ReadonlyMap<string, number>;
  readonly citedSourcesOrdered: readonly SourceRecord[];
}

export interface CreateBookCitationRegistryParams {
  readonly sourceById: ReadonlyMap<string, SourceRecord>;
  readonly getFormattedSource?: ((src: SourceRecord) => { readonly text: string }) | undefined;
}

/**
 * Creates a citation deduplication and numbering registry for Evidence Explained endnotes.
 * Filters out draft placeholder sources, normalizes NAID image and Internet Archive leaf
 * identifiers to canonical keys, and keeps the longest formatted citation when duplicate
 * source records collapse to the same canonical key.
 */
export function createBookCitationRegistry(params: CreateBookCitationRegistryParams): BookCitationRegistry {
  const { sourceById } = params;
  const getFormattedSource =
    params.getFormattedSource ?? ((src: SourceRecord) => formatEvidenceExplainedSource(src, false));

  const citedSourceNumbers = new Map<string, number>();
  const citedSourceNumByCanonicalKey = new Map<string, number>();
  const citedSourcesOrdered: SourceRecord[] = [];

  const canonicalSourceKey = (src: SourceRecord): string => {
    const formatted = getFormattedSource(src).text.toLowerCase().replace(/\s+/g, ' ').trim();
    const naidImg = /naid\s+(\d+)[^;.]*image\s+(\d+)/i.exec(formatted);
    if (naidImg?.[1] && naidImg[2]) {
      return `naid:${naidImg[1]}:img:${naidImg[2]}`;
    }
    const iaLeaf = /\(([a-z0-9]{8,})\)/i.exec(formatted);
    const leafNum = /leaf\s+(n?\d+)/i.exec(formatted);
    if (iaLeaf?.[1] && leafNum?.[1]) {
      return `ia:${iaLeaf[1]}:leaf:${leafNum[1]}`;
    }
    return formatted;
  };

  const registerSource = (sourceId: string): number | null => {
    const src = sourceById.get(sourceId);
    if (!src || isDraftPlaceholderSource(src)) {
      return null;
    }
    const existing = citedSourceNumbers.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const key = canonicalSourceKey(src);
    const dupNum = citedSourceNumByCanonicalKey.get(key);
    if (dupNum !== undefined) {
      citedSourceNumbers.set(sourceId, dupNum);
      const prevSrc = citedSourcesOrdered[dupNum - 1];
      if (prevSrc && getFormattedSource(src).text.length > getFormattedSource(prevSrc).text.length) {
        citedSourcesOrdered[dupNum - 1] = src;
      }
      return dupNum;
    }
    const next = citedSourcesOrdered.length + 1;
    citedSourceNumbers.set(sourceId, next);
    citedSourceNumByCanonicalKey.set(key, next);
    citedSourcesOrdered.push(src);
    return next;
  };

  return {
    canonicalSourceKey,
    registerSource,
    citedSourceNumbers,
    citedSourcesOrdered,
  };
}

export interface NormalizeEventTitleProseOptions {
  readonly cleanPlaceName?: string | undefined;
  readonly baseCounty?: string | undefined;
  readonly restoreNordicDiacritics?: boolean | undefined;
}

/**
 * Normalizes event title typography, lowers mid-sentence prose verbs, and expands
 * trailing county abbreviations (e.g. "in Fayette" -> "in Fayette County") when
 * the linked place name provides the full county suffix.
 */
export function normalizeEventTitleProse(
  rawTitle: string,
  options?: NormalizeEventTitleProseOptions
): string {
  const typographized = typographize(rawTitle);
  let evTitle = (
    options?.restoreNordicDiacritics ? restoreNordicPlaceDiacritics(typographized) : typographized
  )
    .replace(/\bresided in Rural\b/gi, 'resided in rural township')
    .replace(/\bResided in\b/g, 'resided in')
    .replace(/\bGraduated from\b/g, 'graduated from')
    .replace(/\bAttended\b/g, 'attended');

  const cleanPlaceName = options?.cleanPlaceName;
  const baseCounty = options?.baseCounty;
  if (
    cleanPlaceName &&
    baseCounty &&
    baseCounty !== cleanPlaceName &&
    evTitle.toLowerCase().endsWith(`in ${baseCounty.toLowerCase()}`)
  ) {
    evTitle = `${evTitle.slice(0, evTitle.length - baseCounty.length)}${cleanPlaceName}`;
  }
  return evTitle;
}

/**
 * Returns the archival vital-record coverage summary note for a person dossier
 * based on whether birth and death EDTF dates are present.
 */
export function formatVitalCoverageNote(person: Pick<Person, 'birth_edtf' | 'death_edtf'>): string {
  if (person.birth_edtf && person.death_edtf) {
    return 'Birth and mortality dates documented in archival registers.';
  }
  if (person.birth_edtf && !person.death_edtf) {
    return 'Birth date documented in civil/parish registers; subsequent death or marriage entry not yet located in extant records.';
  }
  if (!person.birth_edtf && person.death_edtf) {
    return 'Death/burial entry documented; birth register entry remains unlocated.';
  }
  return 'Vital dates unrecorded in extant indexed registers; identity established via kinship records.';
}
