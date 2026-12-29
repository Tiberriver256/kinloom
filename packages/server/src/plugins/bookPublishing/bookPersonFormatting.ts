import type { Person } from '@kinloom/core';
import { cleanPersonDisplayName, restoreNordicPlaceDiacritics } from './bookArchivalText.js';
import { typographize } from './bookTypography.js';

const RE_QUOTED_NICKNAME = /\s+“[^”]+”/g;
const RE_TRAILING_NAME_SUFFIX = /^\s+(?:Jr\.?|Sr\.?|II|III|IV|V|[A-Z][a-z]+)$/;
const RE_SINGLE_WS = /\s/;

function isJsWhitespaceCode(code: number): boolean {
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return true;
  if (code < 0xa0) return false;
  if (code === 0xa0) return true;
  return RE_SINGLE_WS.test(String.fromCharCode(code));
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
    const strippedNickFull =
      cleanFull.indexOf('“') === -1 ? cleanFull.trim() : cleanFull.replace(RE_QUOTED_NICKNAME, '').trim();
    // Extract full given + middle initial/name before surname (e.g. "Levi O. Todd" -> "Levi O.")
    // while avoiding trailing married surnames when `person.surname` is an internal maiden token ("Elizabeth Todd Edwards" -> "Elizabeth").
    const surLen = cleanSur.length;
    if (surLen > 0 && strippedNickFull.length >= surLen + 2) {
      let idx = strippedNickFull.indexOf(cleanSur, 2);
      while (idx !== -1) {
        if (isJsWhitespaceCode(strippedNickFull.charCodeAt(idx - 1))) {
          const afterIdx = idx + surLen;
          if (
            afterIdx === strippedNickFull.length ||
            RE_TRAILING_NAME_SUFFIX.test(strippedNickFull.slice(afterIdx))
          ) {
            const candidate = strippedNickFull.slice(0, idx).trim();
            if (candidate?.toLowerCase().startsWith(givenDisplay.toLowerCase())) {
              givenDisplay = candidate;
            }
            break;
          }
        }
        idx = strippedNickFull.indexOf(cleanSur, idx + 1);
      }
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
  const len = nums.length;
  if (len === 0) return '';
  if (len === 1) return String(nums[0]);
  if (len === 2) {
    const a = nums[0] as number;
    const b = nums[1] as number;
    if (a === b) return String(a);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return hi === lo + 1 ? `${lo}–${hi}` : `${lo},${hi}`;
  }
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

export interface NormalizeEventTitleProseOptions {
  readonly cleanPlaceName?: string | undefined;
  readonly baseCounty?: string | undefined;
  readonly restoreNordicDiacritics?: boolean | undefined;
  readonly alreadyTypographized?: boolean | undefined;
}

const RE_EVENT_TITLE_VERB_TRIGGER = /\b(?:[Rr]esided in|Graduated from|Attended)\b/;

/**
 * Normalizes event title typography, lowers mid-sentence prose verbs, and expands
 * trailing county abbreviations (e.g. "in Fayette" -> "in Fayette County") when
 * the linked place name provides the full county suffix.
 */
export function normalizeEventTitleProse(
  rawTitle: string,
  options?: NormalizeEventTitleProseOptions
): string {
  const typographized = options?.alreadyTypographized ? rawTitle : typographize(rawTitle);
  let evTitle = options?.restoreNordicDiacritics
    ? restoreNordicPlaceDiacritics(typographized)
    : typographized;
  if (RE_EVENT_TITLE_VERB_TRIGGER.test(evTitle)) {
    evTitle = evTitle
      .replace(/\bresided in Rural\b/gi, 'resided in rural township')
      .replace(/\bResided in\b/g, 'resided in')
      .replace(/\bGraduated from\b/g, 'graduated from')
      .replace(/\bAttended\b/g, 'attended');
  }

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
