import type { SourceRecord } from '@kinloom/core';
import { escapeHtml, typographize } from './bookTypography.js';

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
];

const TITLE_ITALIC_TRIGGER_RE =
  /History of |The General Armory|The Paternity of Abraham Lincoln|Nancy Hanks|Evening Star|Chronicling America|New York Times|Illinois State Journal|Sangamo Journal|Chicago Tribune|Lincoln Lore|Vital Records of |Register of Deeds|The Rariden Story|Bullitt County Marriages/;

const TITLE_ITALIC_LITERALS: readonly string[] = [
  'Internet Archive',
  'Find a Grave',
  'FamilySearch',
  'Newspapers.com',
];

const BOOK_IMPRINT_TITLE_RE =
  /(,\s+)([A-Z][^,;()<>]{5,89}?)(\s+\((?!negative\s+search)[^()]*?:[^()]*?\d{4}[^()]*?\))/g;

const ORPHAN_SLASH_TRIGGER_RE = /[/(]|\s[,.;:]/;
const RE_TRAILING_DOTS = /\.+$/;
const RE_NUMERIC_EN_DASH = /(?<![/:A-Za-z0-9._-])(\d+)-(\d+)(?![/:A-Za-z0-9._-])/g;
const RE_KY_IMPRINT = /,\s*KY:/g;
const RE_FEDERAL_CENSUS_RG = /federal\s+census|united\s+states\s+census|\b1[789]\d0\s+u\.?s\.?\s+census/i;
const RE_RECORD_GROUP_64 = /Record Group\s+64\b/gi;
const RE_LIBRARY_OF_VIRGINIA_DUP = /(Library of Virginia)([^.]*?)[,;]\s*Library of Virginia/gi;
const RE_NAID_IMG = /naid\s+(\d+)[^;.]*image\s+(\d+)/i;
const RE_IA_LEAF = /\(([a-z0-9]{8,})\)/i;
const RE_LEAF_NUM = /leaf\s+(n?\d+)/i;
const RE_MULTI_WS = /\s+/g;

/**
 * Applies CMOS/Evidence Explained HTML italicization to an already-formatted
 * plain citation string (used to avoid re-running full citation normalization
 * when plain text was already cached).
 */
export function formatEvidenceExplainedHtmlFromText(text: string): string {
  let html = escapeHtml(text);
  if (TITLE_ITALIC_TRIGGER_RE.test(html)) {
    for (const pat of TITLE_ITALIC_PATTERNS) {
      html = html.replace(pat, (m) => `<em>${m}</em>`);
    }
  }
  for (const title of TITLE_ITALIC_LITERALS) {
    if (html.includes(title)) {
      html = html.replaceAll(title, `<em>${title}</em>`);
    }
  }
  // General CMOS book-title rule: italicize capitalized titles immediately preceding a parenthetical imprint "(City: Publisher, Year)"
  if (html.includes('(') && html.includes(':')) {
    html = html.replace(BOOK_IMPRINT_TITLE_RE, (_m, pre: string, title: string, imprint: string) =>
      title.includes('<em>') ? `${pre}${title}${imprint}` : `${pre}<em>${title.trim()}</em>${imprint}`
    );
  }
  return html;
}

function cleanOrphanedCitationSlashes(value: string): string {
  if (!ORPHAN_SLASH_TRIGGER_RE.test(value)) {
    return value.trim();
  }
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
  let rawCitation = typographize(src.citation.trim());
  if (rawCitation.endsWith('.')) {
    rawCitation = rawCitation.replace(RE_TRAILING_DOTS, '');
  }
  if (rawCitation.includes('”,')) {
    rawCitation = rawCitation.replaceAll('”,', ',”');
  }
  rawCitation = cleanOrphanedCitationSlashes(rawCitation);
  // Convert remaining ASCII numeric page/line/year ranges to proper en-dashes while preserving URLs/DOIs/ARKs
  if (rawCitation.includes('-')) {
    rawCitation = rawCitation.replace(RE_NUMERIC_EN_DASH, '$1–$2');
  }
  // Expand postal abbreviation in imprint (e.g., Shepherdsville, KY: -> Shepherdsville, Kentucky:)
  if (rawCitation.includes('KY:')) {
    rawCitation = rawCitation.replace(RE_KY_IMPRINT, ', Kentucky:');
  }
  // Correct NARA Record Group 64 -> Record Group 29 on U.S. Federal Census citations
  if (rawCitation.includes('64') && RE_FEDERAL_CENSUS_RG.test(rawCitation)) {
    rawCitation = rawCitation.replace(RE_RECORD_GROUP_64, 'Record Group 29');
  }
  // Collapse accidental duplicate repository echoes inside raw citation strings (e.g. Library of Virginia)
  if (rawCitation.includes('Virginia') || rawCitation.includes('virginia')) {
    rawCitation = rawCitation.replace(RE_LIBRARY_OF_VIRGINIA_DUP, '$1$2');
  }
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

  return { text, html: formatEvidenceExplainedHtmlFromText(text) };
}

const DRAFT_PLACEHOLDER_RE = /compiled demo tree|local research queue|pending primary verification/i;
const DRAFT_PLACEHOLDER_CACHE = new WeakMap<SourceRecord, boolean>();

/**
 * Detects unverified demo/draft stub sources so they are never printed as authoritative
 * museum-grade endnotes.
 */
export function isDraftPlaceholderSource(src: SourceRecord): boolean {
  const cached = DRAFT_PLACEHOLDER_CACHE.get(src);
  if (cached !== undefined) {
    return cached;
  }
  const isDraft =
    DRAFT_PLACEHOLDER_RE.test(src.citation) ||
    (src.author ? DRAFT_PLACEHOLDER_RE.test(src.author) : false) ||
    (src.repository ? DRAFT_PLACEHOLDER_RE.test(src.repository) : false);
  DRAFT_PLACEHOLDER_CACHE.set(src, isDraft);
  return isDraft;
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
    const rawFormatted = getFormattedSource(src).text.toLowerCase();
    const formatted =
      rawFormatted.includes('  ') ||
      rawFormatted.includes('\n') ||
      rawFormatted.includes('\t') ||
      rawFormatted.includes('\u00a0')
        ? rawFormatted.replace(RE_MULTI_WS, ' ').trim()
        : rawFormatted.trim();
    if (formatted.includes('naid')) {
      const naidImg = RE_NAID_IMG.exec(formatted);
      if (naidImg?.[1] && naidImg[2]) {
        return `naid:${naidImg[1]}:img:${naidImg[2]}`;
      }
    }
    if (formatted.includes('leaf')) {
      const iaLeaf = RE_IA_LEAF.exec(formatted);
      const leafNum = RE_LEAF_NUM.exec(formatted);
      if (iaLeaf?.[1] && leafNum?.[1]) {
        return `ia:${iaLeaf[1]}:leaf:${leafNum[1]}`;
      }
    }
    return formatted;
  };

  const registerSource = (sourceId: string): number | null => {
    const existing = citedSourceNumbers.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const src = sourceById.get(sourceId);
    if (!src || isDraftPlaceholderSource(src)) {
      return null;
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
