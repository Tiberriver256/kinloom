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
