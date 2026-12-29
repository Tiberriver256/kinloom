import { formatArchivalDate, typographize } from './bookTypography.js';

/**
 * Inserts zero-width break opportunities (`\u200B`) inside long unbreakable tokens
 * (ARKs, archive slugs, underscore/dot identifiers, slash compounds, and long hex hashes)
 * so narrow 1.28in–1.82in `.dossier-rail` cells never overflow horizontally.
 */
export function softWrapLongArchivalTokens(text: string, maxSegmentLen = 18): string {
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

function trimLeadingChars(value: string, chars: string): string {
  let start = 0;
  while (start < value.length && chars.includes(value[start] ?? '')) {
    start += 1;
  }
  return value.slice(start);
}

function trimTrailingChars(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1] ?? '')) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * Strips duplicated birth-year disambiguation tags like `Abraham Lincoln (1688)`
 * when rendering alongside a lifespan `(1688–1745)`.
 */
export function cleanPersonDisplayName(fullName: string): string {
  const trimmed = fullName.trim();
  const withoutBirthYear =
    trimmed.endsWith(')') && /\(\d{4}\)$/.test(trimmed) ? trimmed.slice(0, -6).trimEnd() : trimmed;
  const base = withoutBirthYear.includes('Thomas Tad Lincoln')
    ? withoutBirthYear.replace(/\bThomas Tad Lincoln\b/g, 'Thomas “Tad” Lincoln').trim()
    : withoutBirthYear;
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
    .replace(/\s+/g, ' ')
    .replace(/\bFamilySearch ark:\/[^\s,;)\]]+/gi, '')
    .replace(/\bark:\/[^\s,;)\]]+/gi, '')
    .replace(/\baineistoId(?: ?[:=] ?| )\d+\b/gi, '')
    .replace(/\bfileId(?: ?[:=] ?| )\d+\b/gi, '')
    .replace(/\bbyte-identical(?: match)?[^.;)\]]*/gi, '')
    .replace(/\b(?:FamilySearch )?PIDs?(?: ?[:=] ?| )[A-Z0-9-]+(?: ?(?:,|and) ?[A-Z0-9-]+)*/g, '')
    .replace(/\bPIDs?\b/g, '')
    .replace(/\bstaged as an unproven[^.]*\.?/gi, '');

  for (let pass = 0; pass < 6; pass += 1) {
    const cleaned = cur
      .replace(/\s+/g, ' ')
      .replace(/[,;·/|:] ?(?:image|file|pid|pids|ark) ?(?=[)\],;·/|:]|$)/gi, '')
      .replace(/([([]) ?(?:image|file|pid|pids|ark) ?(?=[)\],;·/|:]|$)/gi, '$1')
      .replace(/([([]) ?[,;:·/|–—-]+ ?/g, '$1')
      .replace(/ ?[,;:·/|–—-]+ ?([)\]])/g, '$1')
      .replace(/ \/ ?(?=[([])/g, ' ')
      .replace(/ ?\/ ?([,.;:)\]])/g, '$1')
      .replace(/ ?\/ ?· ?/g, ' · ')
      .replace(/ ?· ?\/ ?/g, ' · ')
      .replace(/ ?\( ?\)/g, '')
      .replace(/ ?\[ ?\]/g, '')
      .replace(/(?:, ?){2,}/g, ', ')
      .replace(/(?:; ?){2,}/g, '; ')
      .replace(/(?:· ?){2,}/g, ' · ')
      .replace(/(?<!:) ?\/(?: ?\/)+ ?/g, ' / ')
      .replace(/ ([,.;:])/g, '$1')
      .replace(/\s+/g, ' ');
    const next = trimTrailingChars(trimLeadingChars(cleaned, ' ,;·:/|–—-'), ' ,;·:/|–—-').trim();
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

const PROSE_JARGON_QUICK_RE =
  /\bark:\/|\baineistoId\b|\bfileId\b|\bbyte-identical\b|\bPIDs?\b|\bstaged as an unproven\b/i;

const JARGON_FAMILYSEARCH_RE = /FamilySearch /iy;
const JARGON_ARK_RE = /ark:\/[^\s,;)\]]+/iy;
const JARGON_ID_RE = /(?:aineistoId|fileId)(?:[:=] ?| (?:[:=] ?)?)\d+/iy;
const JARGON_PID_HEAD_RE = /PIDs?(?:[:=] ?| (?:[:=] ?)?)[A-Z0-9-]+/iy;
const JARGON_PID_CONT_RE = /(?: ?[,;] ?| and )[A-Z0-9-]+/iy;
const JARGON_NEXT_ITEM_RE =
  / ?[,;] ?(?:FamilySearch |ark:\/|(?:aineistoId|fileId)(?:[:= ]|$)|PIDs?(?:[:= ]|$))/iy;
const JARGON_SEP_RE = / ?[,;/·] ?/y;

function isPureArchivalJargonParen(inner: string): boolean {
  const s = inner.replace(/\s+/g, ' ').trim();
  if (!s) return false;
  let i = 0;
  let items = 0;
  while (i < s.length) {
    const start = i;
    JARGON_FAMILYSEARCH_RE.lastIndex = i;
    if (JARGON_FAMILYSEARCH_RE.test(s)) {
      i = JARGON_FAMILYSEARCH_RE.lastIndex;
    }

    JARGON_ARK_RE.lastIndex = i;
    JARGON_ID_RE.lastIndex = i;
    JARGON_PID_HEAD_RE.lastIndex = i;
    if (JARGON_ARK_RE.test(s)) {
      i = JARGON_ARK_RE.lastIndex;
    } else if (JARGON_ID_RE.test(s)) {
      i = JARGON_ID_RE.lastIndex;
    } else if (JARGON_PID_HEAD_RE.test(s)) {
      i = JARGON_PID_HEAD_RE.lastIndex;
      while (i < s.length) {
        JARGON_NEXT_ITEM_RE.lastIndex = i;
        if (JARGON_NEXT_ITEM_RE.test(s)) {
          break;
        }
        JARGON_PID_CONT_RE.lastIndex = i;
        if (!JARGON_PID_CONT_RE.test(s)) {
          break;
        }
        i = JARGON_PID_CONT_RE.lastIndex;
      }
    } else {
      return false;
    }

    items += 1;
    JARGON_SEP_RE.lastIndex = i;
    if (JARGON_SEP_RE.test(s)) {
      i = JARGON_SEP_RE.lastIndex;
    }
    if (i <= start) {
      return false;
    }
  }
  return items > 0;
}

function stripParentheticalArchivalJargon(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const openIdx = text.indexOf('(', i);
    if (openIdx === -1) {
      out += text.slice(i);
      break;
    }
    const closeIdx = text.indexOf(')', openIdx + 1);
    if (closeIdx === -1) {
      out += text.slice(i);
      break;
    }
    const nextOpen = text.indexOf('(', openIdx + 1);
    if (nextOpen !== -1 && nextOpen < closeIdx) {
      out += text.slice(i, nextOpen);
      i = nextOpen;
      continue;
    }
    const inner = text.slice(openIdx + 1, closeIdx);
    if (isPureArchivalJargonParen(inner)) {
      out += text.slice(i, openIdx).trimEnd();
      i = closeIdx + 1;
    } else {
      out += text.slice(i, closeIdx + 1);
      i = closeIdx + 1;
    }
  }
  return out;
}

/**
 * Sanitizes raw archival machine tokens (`ark:/...`, `PIDs? ...`, `fileId`, `aineistoId`)
 * out of printed narrative prose runs while preserving intentional leading/trailing inter-run
 * whitespace so adjacent inline runs never concatenate.
 */
export function sanitizeNarrativeProseJargon(raw: string): string {
  if (!raw || !PROSE_JARGON_QUICK_RE.test(raw)) return raw;
  const hadLeadingSpace = /^\s/.test(raw);
  const hadTrailingSpace = /\s$/.test(raw);
  let cur = stripParentheticalArchivalJargon(raw.replace(/\s+/g, ' '))
    .replace(/\bFamilySearch ark:\/[^\s,;)\]]+/gi, '')
    .replace(/\bark:\/[^\s,;)\]]+/gi, '')
    .replace(/\baineistoId(?: ?[:=] ?| )\d+\b/gi, '')
    .replace(/\bfileId(?: ?[:=] ?| )\d+\b/gi, '')
    .replace(/\bbyte-identical(?: match)?[^.;)\]]*/gi, '')
    .replace(/\b(?:FamilySearch )?PIDs?(?: ?[:=] ?| )[A-Z0-9-]+(?: ?(?:,|and) ?[A-Z0-9-]+)*/g, '')
    .replace(/\bPIDs?\b/g, '')
    .replace(/\bstaged as an unproven[^.]*\.?/gi, '');

  for (let pass = 0; pass < 6; pass += 1) {
    const next = cur
      .replace(/\s+/g, ' ')
      .replace(/[,;·/|:] ?(?:image|file|pid|pids|ark) ?(?=[)\],;·/|:]|$)/gi, '')
      .replace(/([([]) ?[,;:·/|–—-]+ ?/g, '$1')
      .replace(/ ?[,;:·/|–—-]+ ?([)\]])/g, '$1')
      .replace(/ \/ ?(?=[([])/g, ' ')
      .replace(/ ?\/ ?([,.;:)\]])/g, '$1')
      .replace(/ ?\/ ?· ?/g, ' · ')
      .replace(/ ?· ?\/ ?/g, ' · ')
      .replace(/ ?\( ?\)/g, '')
      .replace(/ ?\[ ?\]/g, '')
      .replace(/(?:, ?){2,}/g, ', ')
      .replace(/(?:; ?){2,}/g, '; ')
      .replace(/(?<!:) ?\/(?: ?\/)+ ?/g, ' / ')
      .replace(/ ?\/ ?(?=[,.;:)\]]|$)/g, '')
      .replace(/ ([,.;:!?])/g, '$1')
      .replace(/\s+/g, ' ')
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
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const preCleaned = normalized
    .replace(/[.;,|]? ?\bSource: ?https?:\/\/\S+/gi, '')
    .replace(/ ?\| ?https?:\/\/\S+/gi, '')
    .replace(/ ?\( ?https?:\/\/[^()\s]+ ?\)/gi, '')
    .replace(/[,;]? ?https?:\/\/[^\s;)]+;?/gi, '')
    .replace(/ ?\|\?\S+/g, '')
    .replace(/ ?\((?:src|med|per|evt|pla)_[a-z0-9_]+\)/gi, '')
    .replace(/\.? ?Companion to (?:med|src)_[a-z0-9_]+\.?/gi, '')
    .replace(/ ?\([0-9a-f]{32,64}\)/gi, '')
    .replace(/ ?\(Public Domain[^()]*\)/gi, '')
    .replace(/ ?(?:via|\/) Wikimedia Commons/gi, '')
    .replace(
      /^(?:(?:early |late )?(?:(?:ca?\.|circa) ?)?(?:\d{4}s?|nineteenth-century) )?(?:u\.s\. |illinois |studio )?(?:daguerreotype|ambrotype\/photograph|ambrotype|photograph|studio portrait|portrait)(?:, ?| via )/i,
      ''
    )
    .replace(/;? ?all subjects confirmed deceased/gi, '')
    .replace(/; approved public[- ]obituary portrait[^;|.]*/gi, '')
    .replace(/ ?\( ?(?:image )?[^\s,()]*\.(?:jpe?g|png|webp|tiff?|pdf) ?\)/gi, '')
    .replace(/,? ?\bimage [^\s,)]+\.(?:jpe?g|png|webp|tiff?|pdf)\b/gi, '')
    .replace(/(?:, ?|(?<=^|[\s,(/]))[^\s,(/)]+\.(?:jpe?g|png|webp|tiff?|pdf)\b/gi, '')
    .replace(/(?<!\*)\*+([^*]+)\*+/g, '$1')
    .replace(/ ?-> ?/g, ' — ')
    .replace(/ ?\( ?© ?\/ ?\.?$/g, '');
  const stripped = stripRawArchivalJargon(
    trimTrailingChars(trimTrailingChars(preCleaned, ' /·|,;'), '.').trim()
  );
  return softWrapLongArchivalTokens(typographize(stripped));
}

export function cleanArchivalCaptionText(caption: string): string {
  const normalized = caption.replace(/\s+/g, ' ').trim();
  const preCleaned = normalized
    .replace(/;? ?all subjects confirmed deceased/gi, '')
    .replace(/,? ?captioned [‘'""][^‘’'""]+[’'""]/gi, '')
    .replace(/ ?\(LCCN [^\s()][^()]*\)/gi, '')
    .replace(/\([‘']([^()‘’']+)[’']\)/g, '(“$1”)');
  const cleaned = typographize(stripRawArchivalJargon(trimTrailingChars(preCleaned, '.').trim()));
  return softWrapLongArchivalTokens(cleaned);
}

const RE_NORDIC_PLACE_DIACRITIC_TRIGGER =
  /\b(?:Alvsborgs|Orebro|Hosjo|Carl Erik Sjogren|Anders Sjogren|Stina Nystrom|Vastergotland|Vastra Gotaland|Hjulsjo|Ostergotland|Osterbotten|Terjarv)\b/i;

export function restoreNordicPlaceDiacritics(text: string): string {
  if (!text || !RE_NORDIC_PLACE_DIACRITIC_TRIGGER.test(text)) {
    return text;
  }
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
  const normalized = caption.replace(/\s+/g, ' ').trim();
  return typographize(
    stripRawArchivalJargon(
      normalized
        .replace(/ ?\(LCCN [^\s()][^()]*\)/gi, '')
        .replace(/ ?\(HABS [^\s()][^()]*\)/gi, '')
        .replace(/, ?Historic American Buildings Survey$/gi, '')
        .replace(/, ?direct NARA catalog scan\b/gi, '')
        .replace(/\(Chronicling America, ?LCCN [^\s()][^()]*\)/gi, '(Chronicling America)')
        .trim()
    )
  ).replace(/”,/g, ',”');
}

export function hasBalancedParens(text: string): boolean {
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

const RE_LEADING_YEAR_PREFIX = /^(?:ca?\.|circa)?[\s\u00A0]*(\d{4})s?\s+/i;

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
    const leadMatch = RE_LEADING_YEAR_PREFIX.exec(cleanedProv);
    if (leadMatch && leadMatch[1] === yearMatch[1]) {
      cleanedProv = cleanedProv.slice(leadMatch[0].length).trim();
    }
  }
  const hasYearOrDecade = Boolean(
    yearMatch?.[1] &&
      (capLow.includes(yearMatch[1]) ||
        (decadeStr && capLow.includes(decadeStr)) ||
        cleanedProv?.includes(yearMatch[1]))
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
  const len = pages.length;
  if (len === 0) {
    return '';
  }
  const highlightPrincipal = asHtml && principalPages !== undefined && principalPages.size > 0;
  if (len === 1) {
    const first = pages[0];
    if (first === undefined) {
      return '';
    }
    const label = String(first);
    return highlightPrincipal && principalPages.has(first)
      ? `<strong class="idx-principal">${label}</strong>`
      : label;
  }

  let strictlyAscending = true;
  for (let i = 1; i < len; i += 1) {
    const curVal = pages[i];
    const prevVal = pages[i - 1];
    if (curVal === undefined || prevVal === undefined || curVal <= prevVal) {
      strictlyAscending = false;
      break;
    }
  }
  const ordered = strictlyAscending ? pages : pages.slice().sort((a, b) => a - b);

  const first = ordered[0];
  if (first === undefined) {
    return '';
  }

  let out = '';
  let start = first;
  let prev = first;
  const emitRange = (s: number, e: number): void => {
    const label = s === e ? String(s) : `${s}–${e}`;
    const formatted =
      highlightPrincipal && (principalPages.has(s) || principalPages.has(e))
        ? `<strong class="idx-principal">${label}</strong>`
        : label;
    out = out.length === 0 ? formatted : `${out}, ${formatted}`;
  };

  for (let i = 1; i < ordered.length; i += 1) {
    const cur = ordered[i];
    if (cur === undefined || cur === prev) {
      continue;
    }
    if (cur === prev + 1) {
      prev = cur;
    } else {
      emitRange(start, prev);
      start = cur;
      prev = cur;
    }
  }
  emitRange(start, prev);
  return out;
}
