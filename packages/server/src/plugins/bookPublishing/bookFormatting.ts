import { escapeXml, type Person, type SourceRecord } from '@kinloom/core';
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
 * Converts straight ASCII quotes, hyphens between years, and triple periods into
 * museum-grade typographic punctuation (Bringhurst / CMOS conventions).
 */
export function typographize(raw: string): string {
  if (!raw) {
    return '';
  }
  return raw
    .replaceAll('...', '…')
    .replaceAll(' -- ', ' — ')
    .replaceAll('--', '—')
    .replace(/(\d{4})-(\d{4})/g, '$1–$2')
    .replace(/(\d{4})-(\d{2})\b/g, '$1–$2')
    .replace(/(^|[\s([{\u2014\u2013])"([^\s"])/g, '$1“$2')
    .replaceAll('"', '”')
    .replace(/(^|[\s([{\u2014\u2013])'([^\s'])/g, '$1‘$2')
    .replaceAll("'", '’');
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
  const isApprox = trimmed.includes('~');
  const isUncertain = trimmed.includes('?');
  const cleaned = trimmed.replaceAll(/[~?]/g, '').split('T')[0] ?? '';

  const fullMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (fullMatch) {
    const year = Number(fullMatch[1]);
    const monthIdx = Number(fullMatch[2]) - 1;
    const day = Number(fullMatch[3]);
    const monthName = MONTHS_FULL[monthIdx];
    if (monthName && day >= 1 && day <= 31) {
      const prefix = isApprox ? 'c. ' : '';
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
      return `${isApprox ? 'c. ' : ''}${monthName} ${year}${isUncertain ? ' (uncertain)' : ''}`;
    }
  }

  const yMatch = /^(\d{4})$/.exec(cleaned);
  if (yMatch) {
    return `${isApprox ? 'c. ' : ''}${yMatch[1]}${isUncertain ? '?' : ''}`;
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
    ? '80 lb. archival coated white text stock'
    : '60 lb. archival uncoated white text stock';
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
 * Cleans web-scraper metadata tags (`via Wikimedia Commons`, `(Public Domain — PD-US)`)
 * and prevents duplicating a date that already appears in the caption.
 */
export function cleanArchivalProvenance(raw?: string | null): string {
  if (!raw?.trim()) return '';
  return typographize(
    raw
      .replace(/\s*\(Public Domain[^)]*\)/gi, '')
      .replace(/\s*via Wikimedia Commons/gi, '')
      .replace(/\s*·\s*$/g, '')
      .trim()
  );
}

export function cleanPlateTitle(caption: string): string {
  return typographize(caption.replace(/\s*\(LCCN\s+[^)]+\)/gi, '').trim());
}

export function formatUniquePlateMeta(
  caption: string,
  dateEdtf?: string | null,
  provenance?: string | null
): string {
  const capLow = caption.toLowerCase();
  const yearMatch = dateEdtf ? /(\d{4})/.exec(dateEdtf) : null;
  const datePart =
    dateEdtf && (!yearMatch?.[1] || !capLow.includes(yearMatch[1])) ? formatArchivalDate(dateEdtf) : '';
  let cleanedProv = cleanArchivalProvenance(provenance);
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
    const provLow = cleanedProv.toLowerCase();
    if (capLow.includes(provLow.slice(0, Math.min(24, provLow.length)))) {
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
    stripMarkdownLinksAndImages(md)
      .replaceAll(/^#{1,6}\s+/gm, '')
      .replaceAll(/[*_`~]/g, '')
      .replaceAll(/\r?\n{2,}/g, '\n\n')
      .trim()
  );
}

/**
 * Renders Markdown narrative prose into continuous, un-broken archival HTML paragraphs
 * (preserving bold/italic emphasis and unwrapping hard single-line breaks).
 */
export function renderMarkdownParagraphsHtml(
  md: string,
  options?: { readonly dropCapFirst?: boolean | undefined; readonly citeSuperscript?: string | undefined }
): string[] {
  const cleaned = stripMarkdownLinksAndImages(md).replaceAll(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return [];
  }

  const rawBlocks = cleaned
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const htmlBlocks: string[] = [];
  let appliedDropCap = false;

  for (const block of rawBlocks) {
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(block);
    if (headingMatch?.[1]) {
      htmlBlocks.push(`<h4 class="bio-subhead">${escapeHtml(typographize(headingMatch[1].trim()))}</h4>`);
      continue;
    }
    // Unwrap single newlines inside a paragraph so text flows cleanly with zero sawtooth orphans
    const joined = typographize(
      block
        .replaceAll(/\n+/g, ' ')
        .replaceAll(/\s{2,}/g, ' ')
        .trim()
    );
    if (!joined) {
      continue;
    }
    // Inline bold/italic conversion on escaped HTML
    let formatted = escapeHtml(joined)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

    const isFirstProse = !appliedDropCap && Boolean(options?.dropCapFirst);
    if (isFirstProse) {
      appliedDropCap = true;
    }
    const cls = isFirstProse ? 'bio-para bio-para-opening' : 'bio-para';
    htmlBlocks.push(`<p class="${cls}">${formatted}</p>`);
  }

  if (options?.citeSuperscript && htmlBlocks.length > 0) {
    const lastIdx = htmlBlocks.length - 1;
    const last = htmlBlocks[lastIdx];
    if (last?.endsWith('</p>')) {
      htmlBlocks[lastIdx] =
        `${last.slice(0, -4)}<sup class="cite-ref">${escapeHtml(options.citeSuperscript)}</sup></p>`;
    }
  }

  return htmlBlocks;
}

/**
 * Formats an archival SourceRecord into CMOS / Evidence Explained bibliographic prose
 * (removing raw middot dumps, nested double parentheses, and duplicate repository names).
 */
export function formatEvidenceExplainedSource(
  src: SourceRecord,
  asHtml = false
): { readonly text: string; readonly html: string } {
  let rawCitation = typographize(src.citation.trim()).replace(/\.+$/, '');
  // Collapse accidental duplicate repository echoes inside raw citation strings (e.g. Library of Virginia)
  rawCitation = rawCitation.replace(/(Library of Virginia)([^.]*?)[,;]\s*Library of Virginia/gi, '$1$2');
  const parts: string[] = [rawCitation];

  const lowerCit = rawCitation.toLowerCase();
  const extras: string[] = [];
  if (src.author?.trim() && !lowerCit.includes(src.author.trim().toLowerCase())) {
    extras.push(typographize(src.author.trim()));
  }
  if (src.publisher?.trim() && !lowerCit.includes(src.publisher.trim().toLowerCase())) {
    extras.push(typographize(src.publisher.trim()));
  }
  if (src.repository?.trim() && !lowerCit.includes(src.repository.trim().toLowerCase())) {
    extras.push(typographize(src.repository.trim()));
  }

  if (extras.length > 0) {
    parts.push(extras.join(', '));
  }

  // Deduplicate repeated institutional phrases (e.g. Library of Virginia, Library of Congress, NARA)
  const basePart = parts[0] ?? '';
  const dedupedParts: string[] = [basePart];
  const baseLower = basePart.toLowerCase();
  if (parts.length > 1) {
    const filteredExtras = extras.filter((ex) => {
      const exLow = ex.toLowerCase();
      if (baseLower.includes(exLow)) return false;
      if (
        exLow.includes('national archives') &&
        (baseLower.includes('national archives') || baseLower.includes('nara'))
      )
        return false;
      if (exLow.includes('library of congress') && baseLower.includes('library of congress')) return false;
      if (exLow.includes('library of virginia') && baseLower.includes('library of virginia')) return false;
      return true;
    });
    if (filteredExtras.length > 0) {
      dedupedParts.push(filteredExtras.join(', '));
    }
  }
  const text = `${dedupedParts.join('; ').replace(/\.+$/, '')}.`;

  // Italicize known book/newspaper titles in HTML output for CMOS fidelity
  let html = escapeHtml(text);
  const titlePatterns = [
    /History of the Town of Hingham(?:, Massachusetts)?/g,
    /The Paternity of Abraham Lincoln/g,
    /Nancy Hanks: The Story of Abraham Lincoln’s Mother/g,
    /Evening Star/g,
    /New York Times/g,
    /Illinois State Journal/g,
    /Sangamo Journal/g,
    /Chicago Tribune/g,
    /Lincoln Lore/g,
    /Vital Records of Hingham/g,
    /Register of Deeds/g,
  ];
  for (const pat of titlePatterns) {
    html = html.replace(pat, (m) => `<em>${m}</em>`);
  }

  return { text, html: asHtml ? html : text };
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
  const base = person.surname ? `${person.surname}, ${cleanPersonDisplayName(person.given_name)}` : cleanFull;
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

export function isRenderableImageUri(file?: string | null): boolean {
  if (!file?.trim()) {
    return false;
  }
  const f = file.trim();
  return (
    f.startsWith('data:image/') ||
    f.startsWith('http://') ||
    f.startsWith('https://') ||
    f.startsWith('/') ||
    /\.(?:jpe?g|png|webp|gif|svg)$/i.test(f)
  );
}
