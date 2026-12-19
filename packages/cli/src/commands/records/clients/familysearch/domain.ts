import {
  assertSafeUrl,
  looksLikeHtmlErrorPage,
  parseRetryAfterMs,
  SsrfBlockedError,
} from '../../runtime/http.js';
import { collapseWhitespace } from '../../runtime/parse.js';
import { detectBotChallengeHtml, isPlainRecord } from '../../runtime/primitives.js';
import {
  FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR,
  FAMILYSEARCH_RECORD_PRIVACY_WARNING,
  FAMILYSEARCH_RECORD_TYPES,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchMemoryType,
  type FamilySearchRecordType,
  type FamilySearchUserSummary,
  type FsAncestryEntry,
  type FsAncestryResult,
  type FsCatalogDetailResult,
  type FsCatalogFilmNote,
  type FsCatalogItem,
  type FsCatalogParams,
  type FsCatalogResult,
  type FsFactSummary,
  type FsFilmFrame,
  type FsFilmResult,
  type FsMemoriesResult,
  type FsMemoryItem,
  type FsPersonResult,
  type FsRecordPerson,
  type FsRecordRelationship,
  type FsRecordRelationshipFact,
  type FsRecordResult,
  type FsRelatedPerson,
  type FsSearchHit,
  type FsSearchParams,
  type FsSearchResult,
  type FsSourceItem,
  type FsSourcesResult,
  type FsSpouseSummary,
} from './types.js';

const PID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{3}$/;
const BARE_RECORD_ID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{3,4}$/;
const NUMERIC_COLLECTION_ID_RE = /^\d+$/;
const SOURCE_MEMORY_URL_PATH_RE =
  /(?:^|\/)(?:photos\/artifacts|platform\/memories\/memories|memories\/memor(?:y|ies))\/(\d+)(?=$|\/)/i;
const ARK_RE = /^ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+$/;
const ANY_ARK_RE = /(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)/;
const PERSONA_ARK_RE = /(ark:\/61903\/1:1:[A-Za-z0-9._-]+)/;
const RECORD_ARK_RE = /(ark:\/61903\/1:2:[A-Za-z0-9._-]+)/;
const IMAGE_ARK_RE = /(ark:\/61903\/3:1:[A-Za-z0-9._-]+)/;
const TREE_PERSON_URL_PID_RE =
  /\/(?:platform\/tree\/persons|service\/tree\/tree-data\/v\d+\/person|tree\/person\/(?:details|vitals|sources|memories|collaborate))\/([A-Za-z0-9]{4}-[A-Za-z0-9]{3})(?:\/|$|\?)/i;
const SENSITIVE_FIELD_RE =
  /ssn|social[_\s-]*security|soc[_\s-]*sec|ss[_\s-]*(?:num|no|nbr|id)|(?:(?<![a-z])(?:tele)?phone|(?:source|home|work|cell|mobile|contact|business|office|personal|residential|day|evening|alt(?:ernate)?|other|landline|primary|secondary)[_\s-]*phone|telephone)(?!tic)|(?:(?<![a-z])|source[_\s-]*)tel[_\s-]*(?:num(?:ber)?|nbr|no)(?![a-z])/i;
const CAMEL_PHONE_FIELD_RE = /[a-z]Phone(?!tic)/;
const RECORD_PERSON_AGE_KEYS = [
  'age',
  'pr_age',
  'pr_age_orig',
  'pr_age_years',
  'pr_age_years_orig',
  'age_years',
  'age_orig',
] as const;
const RECORD_PERSON_BIRTH_DATE_KEYS = [
  'pr_bir_date',
  'pr_bir_date_orig',
  'pr_bir_date_alt_orig',
  'birth_date',
  'birthdate',
  'pr_bir_year',
  'pr_bir_year_orig',
  'birth_year',
  'birthyear',
  'pr_bir_year_est',
  'pr_bir_year_est_orig',
  'birth_year_est',
  'estimated_birth_year',
] as const;
const EXT_ID_FIELD_RE = /(?:^|[^a-z0-9])ext(?:ernal)?[_\s-]*id(?:$|[^a-z0-9])/i;
const SSN_VALUE_RE = /^(?:\d{3}[-\s]\d{2}[-\s]\d{4}|\d{9})$/;
const NUMIDENT_SSN_VALUE_RE = /^NUMIDENT\s*:\s*\d{3}-?\d{2}-?\d{4}$/i;
const EMBEDDED_NUMIDENT_SSN_RE = /\bNUMIDENT\s*:\s*\d{3}-?\d{2}-?\d{4}\b/gi;
const EMBEDDED_DASHED_SSN_RE = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;
const NUMIDENT_COLLECTION_ID = '5000016';
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const YEAR_ONLY_DATE_RE = /^\d{4}$/;
const PLAUSIBLE_NAME_DISALLOWED_RE = /[\d:=/?*<>()[\]{}"\\]/;
const RECORDS_QUERY_UNSUPPORTED_MSG =
  'FamilySearch historical records search (--scope records) does not support free-text --query alongside structured name fields. Use --collection, --country, --film-number, --place, --residence-place, --birth-place, or --death-place (or --dgs / --event-place / --event-year) instead.';
const RECORDS_QUERY_NOT_NAME_MSG =
  'FamilySearch historical records search (--scope records) does not support free-text --query (hr/v2/personas rejects q.any with HTTP 400). Use structured filters such as --given, --surname, --name, --collection, --country, --film-number, --dgs, --place, --residence-place, --birth-place, --death-place, --event-place, or --event-year.';
const EXT_DATA_PROMOTED_FACT_DATES: readonly {
  readonly extKey: string;
  readonly factType: 'Birth' | 'Death' | 'Burial';
}[] = [
  { extKey: 'PR_BIR_DATE_ALT_ORIG', factType: 'Birth' },
  { extKey: 'PR_DEA_DATE_ALT_ORIG', factType: 'Death' },
  { extKey: 'PR_BUR_DATE_ALT_ORIG', factType: 'Burial' },
];
const MARC_AUTHOR_ROLE_RE =
  /^(?:\[?\s*(?:(?:compiled|edited|written|transcribed|indexed|collected|prepared|extracted|abstracted|arranged|recorded|authored|translated|revised|copied|gathered)(?:\s+and\s+(?:compiled|edited|written|transcribed|indexed|collected|prepared|extracted|abstracted|arranged|recorded|authored|translated|revised|copied|gathered))*\s+)?by\s*\]?\s+)/i;
const NON_AUTHOR_STATEMENT_RE =
  /^(?:\d|vol(?:ume)?s?\.?\b|v\.\s*\d|pt\.?\b|part\b|bk\.?\b|book\b|no\.?\b|nos\.?\b|pp?\.?\s*\d|pages?\b|ser(?:ies)?\.?\b|sec(?:tion)?\.?\b|film\b|roll\b|reel\b|item\b|microfilm\b|appendix\b|supplement\b)/i;
const KEEP_TRAILING_PERIOD_RE = /(?:\b[A-Z]\.|\b(?:Jr|Sr|Dr|Mr|Mrs|Ms|Rev|Hon|Inc|Co|Ltd|Soc|Dept|Assn)\.)$/i;
const NOISY_INDEXED_FIELD_KEYS = new Set([
  'sortkey',
  'recordversion',
  'publicationstatus',
  'usermodified',
  'batchid',
  'cdsbatchid',
  'imsctlfileid',
]);
const IDENT_HOSTS = new Set([
  'ident.familysearch.org',
  'identbeta.familysearch.org',
  'identint.familysearch.org',
]);
const UNKNOWN_NAME_PLACEHOLDER_RE = /^<unknown>$/i;
const NAME_PART_ORDER: Readonly<Record<string, number>> = {
  prefix: 0,
  given: 1,
  surname: 2,
  suffix: 3,
};
const GENERIC_COUNTRY_PLACES = new Set([
  'united states',
  'united states of america',
  'usa',
  'u.s.a.',
  'u.s.',
  'us',
  'canada',
  'mexico',
  'united kingdom',
  'great britain',
  'england',
  'scotland',
  'wales',
  'ireland',
  'northern ireland',
  'germany',
  'france',
  'italy',
  'spain',
  'portugal',
  'netherlands',
  'the netherlands',
  'holland',
  'belgium',
  'switzerland',
  'austria',
  'poland',
  'sweden',
  'norway',
  'denmark',
  'finland',
  'russia',
  'ukraine',
  'czechia',
  'czech republic',
  'hungary',
  'greece',
  'australia',
  'new zealand',
  'china',
  'japan',
  'india',
  'brazil',
  'argentina',
  'south africa',
]);

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = collapseWhitespace(value);
  return cleaned.length > 0 ? cleaned : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}

function readRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const item of value) {
    if (isPlainRecord(item)) {
      out.push(item);
    }
  }
  return out;
}

function readLocalizedText(value: unknown): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    return direct;
  }
  for (const item of readRecordArray(value)) {
    const candidate = readNonEmptyString(item['value']);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function stripHtmlTags(raw: string): string {
  const withoutTags = raw
    .replace(/<(?:br|\/p|\/div|\/li|p|div|li)(?:\s[^>]*)?\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  const decoded = withoutTags
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
  return collapseWhitespace(decoded);
}

function cleanCitationText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = stripHtmlTags(raw);
  return cleaned.length > 0 ? cleaned : null;
}

function shortFactType(rawType: string): string {
  const trimmed = rawType.trim();
  if (/^data:[^,]*,/i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',');
    const payload = trimmed.slice(commaIdx + 1);
    let decoded: string;
    try {
      decoded = decodeURIComponent(payload);
    } catch {
      decoded = payload;
    }
    const cleaned = collapseWhitespace(decoded);
    return cleaned || 'Fact';
  }
  const slashIdx = trimmed.lastIndexOf('/');
  const tail = slashIdx === -1 ? trimmed : trimmed.slice(slashIdx + 1);
  return tail || 'Fact';
}

export function assertAllowedFamilySearchUrl(rawUrl: string): URL {
  try {
    return assertSafeUrl(rawUrl, FAMILYSEARCH_URL_POLICY);
  } catch (err: unknown) {
    if (err instanceof SsrfBlockedError) {
      throw new FamilySearchError('UNSUPPORTED_HOST', err.message, { exitCode: 2 });
    }
    throw err;
  }
}

export function extractPidFromCandidate(raw: unknown): string | null {
  const cleaned = readNonEmptyString(raw);
  if (!cleaned) {
    return null;
  }
  const upper = cleaned.toUpperCase();
  if (PID_RE.test(upper)) {
    return upper;
  }
  const urlMatch = TREE_PERSON_URL_PID_RE.exec(cleaned);
  if (urlMatch?.[1]) {
    return urlMatch[1].toUpperCase();
  }
  return null;
}

export function extractForwardedPersonPid(options: {
  readonly requestedPid: string;
  readonly forwardedIdHeader?: string | null | undefined;
  readonly locationHeader?: string | null | undefined;
  readonly responseUrl?: string | null | undefined;
  readonly payload?: unknown;
}): string | null {
  const requested = options.requestedPid.trim().toUpperCase();
  const check = (candidate: unknown): string | null => {
    const extracted = extractPidFromCandidate(candidate);
    return extracted && extracted !== requested ? extracted : null;
  };

  for (const direct of [options.forwardedIdHeader, options.locationHeader, options.responseUrl]) {
    const found = check(direct);
    if (found) {
      return found;
    }
  }

  const root = readRecord(options.payload);
  if (!root) {
    return null;
  }

  const persons = readRecordArray(root['persons']);
  if (persons.length > 0) {
    if (persons.some((person) => extractPidFromCandidate(person['id']) === requested)) {
      return null;
    }
    const surviving = check(persons[0]?.['id']);
    if (surviving) {
      return surviving;
    }
  }

  const data = readRecord(root['data']);
  const personObj = readRecord(root['person']) ?? (data ? readRecord(data['person']) : null);
  for (const container of [root, data, personObj]) {
    if (!container) {
      continue;
    }
    for (const key of ['forwardedId', 'survivingPersonId', 'redirectedTo', 'targetId', 'personId', 'id']) {
      const found = check(container[key]);
      if (found) {
        return found;
      }
    }
    const links = readRecord(container['links']);
    if (links) {
      for (const rel of ['person', 'self', 'canonical']) {
        const found = check(readLinkHref(links, rel));
        if (found) {
          return found;
        }
      }
    }
  }

  return null;
}

export function validatePid(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const match =
      /\/tree\/person\/(?:details|sources|memories|collaborate|vitals)\/([A-Za-z0-9]{4}-[A-Za-z0-9]{3})(?:\/|$)/i.exec(
        parsed.pathname
      );
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Could not extract a FamilySearch PID (XXXX-XXX) from URL '${raw}'.`,
      { exitCode: 2 }
    );
  }

  const upper = trimmed.toUpperCase();
  if (!PID_RE.test(upper)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch PID '${raw}'. Expected format XXXX-XXX (for example, KWC1-234).`,
      { exitCode: 2 }
    );
  }
  return upper;
}

export function parseArkOrUrl(
  raw: string,
  env: FamilySearchEnv = 'production'
): { readonly ark: string; readonly canonicalUrl: string } {
  const trimmed = raw.trim();
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const stripped = parsed.pathname.replace(/^\/+/, '');
    const arkMatch = /(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)/.exec(stripped);
    if (!arkMatch?.[1]) {
      throw new FamilySearchError(
        'INVALID_IDENTIFIER',
        `URL '${raw}' does not contain a valid FamilySearch ARK (ark:/61903/...).`,
        { exitCode: 2 }
      );
    }
    return {
      ark: arkMatch[1],
      canonicalUrl: `${webOrigin}/${arkMatch[1]}`,
    };
  }

  const normalized = trimmed.replace(/^\/+/, '');
  if (!ARK_RE.test(normalized)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch ARK '${raw}'. Expected format ark:/61903/1:1:ABCD-1234 or a FamilySearch ARK URL.`,
      { exitCode: 2 }
    );
  }
  return {
    ark: normalized,
    canonicalUrl: `${webOrigin}/${normalized}`,
  };
}

export function parseRecordTarget(
  raw: string,
  env: FamilySearchEnv = 'production'
): { readonly ark: string; readonly canonicalUrl: string } {
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (BARE_RECORD_ID_RE.test(upper)) {
    const ark = `ark:/61903/1:1:${upper}`;
    const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
    return {
      ark,
      canonicalUrl: `${webOrigin}/${ark}`,
    };
  }
  const parsed = parseArkOrUrl(raw, env);
  if (/^ark:\/61903\/3:1:/i.test(parsed.ark)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot read record '${parsed.ark}': FamilySearch 3:1 ARKs are digitized record image pages (record.image_url). Use 'kinloom familysearch download ${parsed.ark} --out <PATH>' to download a viewable scan, or pass a bare record ID (e.g. ABCD-1234) or persona/record ARK (ark:/61903/1:1:... or ark:/61903/1:2:...) to 'record'.`,
      { exitCode: 2 }
    );
  }
  return parsed;
}

export function buildRecordRequestUrl(ark: string, origin: string): string {
  const personaMatch = /^ark:\/61903\/1:1:([A-Za-z0-9._-]+)$/.exec(ark);
  if (personaMatch?.[1]) {
    return `${origin}/platform/records/personas/${encodeURIComponent(personaMatch[1])}`;
  }
  return `${origin}/${ark}`;
}

export type ParsedMemoryDownloadTarget =
  | { readonly kind: 'memory_id'; readonly memoryId: string }
  | { readonly kind: 'memory_ark'; readonly ark: string }
  | { readonly kind: 'record_image_ark'; readonly ark: string; readonly imageId: string }
  | {
      readonly kind: 'das_frame_locator';
      readonly locator: string;
      readonly dgsNumber: string;
      readonly frameName: string;
    }
  | { readonly kind: 'das_apid'; readonly apid: string }
  | { readonly kind: 'artifact_url'; readonly url: string };

export type ParsedFilmTarget =
  | { readonly kind: 'dgs'; readonly dgsNumber: string }
  | { readonly kind: 'image_ark'; readonly ark: string; readonly imageId: string }
  | { readonly kind: 'das_apid'; readonly apid: string };

export type DasApidNodeClassification =
  | {
      readonly kind: 'film_container';
      readonly dgsNumber: string;
      readonly filmNode: DasFilmNodeInfo;
    }
  | {
      readonly kind: 'apid_container';
      readonly filmApid: string;
      readonly totalImages: number;
      readonly restricted: boolean | null;
    }
  | {
      readonly kind: 'frame_with_dgs';
      readonly dgsNumber: string;
      readonly imageNumber: number | null;
      readonly currentImageArk: string | null;
    }
  | {
      readonly kind: 'needs_parent_lookup';
      readonly currentImageArk: string | null;
    };

export interface RecordImageNavigation {
  readonly apid: string | null;
  readonly prev_image_ark: string | null;
  readonly next_image_ark: string | null;
  readonly waypoint_image_index: number | null;
  readonly waypoint_image_count: number | null;
}

export interface DasParentDgsInfo {
  readonly dgs_number: string;
  readonly film_apid: string | null;
  readonly child_name: string;
  readonly image_number: number | null;
}

export interface DasFilmNodeInfo {
  readonly dgs_number: string;
  readonly film_apid: string | null;
  readonly total_images: number;
  readonly restricted: boolean | null;
}

export interface DasFrameIdentity {
  readonly dgs_number: string | null;
  readonly image_number: number | null;
}

const DAS_APID_RE = /^TH-\d+-\d+-\d+-\d+$/i;
const COMPOUND_DGS_SUFFIX_RE = /^(\d{5,12})(?:_[A-Za-z0-9-]+)+$/;
const DAS_FRAME_LOCATOR_RE =
  /^dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)[.:]([A-Za-z0-9][A-Za-z0-9._-]*)$/i;
const BARE_DGS_PREFIX_RE = /^dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)$/i;
const DGS_BARE_RE = /^(?:dgs:(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)|(\d{5,12})(?:_[A-Za-z0-9-]+)*)$/i;
const BARE_DOWNLOAD_ARK_RE = /^(3:[12]:[A-Za-z0-9._-]+)$/;
const BARE_IMAGE_ARK_RE = /^(3:1:[A-Za-z0-9._-]+)$/;
const DGS_CHILD_NAME_RE = /^(\d{1,12})_(\d+)$/;
const DGS_CHILD_PREFIX_RE = /^(\d{1,12})_(\d+)(.*)$/;
const DAS_URL_APID_RE = /\/das\/v2\/([^/?#]+)(?:\/|$)/i;

export function normalizeDgsNumber(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{1,9}$/.test(trimmed)) {
    return trimmed.padStart(9, '0');
  }
  if (/^\d{10,12}$/.test(trimmed)) {
    return trimmed;
  }
  const compoundMatch = COMPOUND_DGS_SUFFIX_RE.exec(trimmed);
  if (compoundMatch?.[1]) {
    const digits = compoundMatch[1];
    return digits.length <= 9 ? digits.padStart(9, '0') : digits;
  }
  return trimmed;
}

function normalizeDasFrameName(dgsNumber: string, rawFrameName: string): string {
  const trimmed = rawFrameName.trim();
  if (/^\d+$/.test(trimmed)) {
    const paddedFrame = trimmed.length < 5 ? trimmed.padStart(5, '0') : trimmed;
    return `${dgsNumber}_${paddedFrame}`;
  }
  const prefixed = DGS_CHILD_PREFIX_RE.exec(trimmed);
  if (prefixed?.[1] && prefixed[2]) {
    if (normalizeDgsNumber(prefixed[1]) === dgsNumber) {
      const paddedFrame = prefixed[2].length < 5 ? prefixed[2].padStart(5, '0') : prefixed[2];
      return `${dgsNumber}_${paddedFrame}${prefixed[3] ?? ''}`;
    }
  }
  return trimmed;
}

export function extractDasFrameIdentityFromName(rawName: string | null | undefined): DasFrameIdentity {
  const trimmed = rawName?.trim();
  if (!trimmed) {
    return { dgs_number: null, image_number: null };
  }
  const match = DGS_CHILD_NAME_RE.exec(trimmed);
  if (!match?.[1]) {
    return { dgs_number: null, image_number: null };
  }
  const parsedImageNum = match[2] ? Number.parseInt(match[2], 10) : Number.NaN;
  return {
    dgs_number: normalizeDgsNumber(match[1]),
    image_number: Number.isInteger(parsedImageNum) && parsedImageNum >= 1 ? parsedImageNum : null,
  };
}

function normalizeOptionalDgs(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? normalizeDgsNumber(trimmed) : null;
}

function normalizeOptionalPositiveInt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

export function extractDasFrameIdentityFromNode(
  payload: unknown,
  fallback?: DasFrameIdentity
): DasFrameIdentity {
  const root = readRecord(payload);
  const name = root ? readNonEmptyString(root['name']) : null;
  const fromName = extractDasFrameIdentityFromName(name);
  const fromOrder = normalizeOptionalPositiveInt(root ? readFiniteNumber(root['order']) : null);
  const fallbackDgs = normalizeOptionalDgs(fallback?.dgs_number);
  const fallbackImage = normalizeOptionalPositiveInt(fallback?.image_number);
  return {
    dgs_number: fallbackDgs ?? fromName.dgs_number ?? null,
    image_number: fromName.image_number ?? fallbackImage ?? fromOrder ?? null,
  };
}

export function resolveDownloadFrameIdentity(
  downloaded: { readonly dgsNumber: string | null; readonly imageNumber: number | null },
  fallback?: DasFrameIdentity
): DasFrameIdentity {
  return {
    dgs_number: normalizeOptionalDgs(downloaded.dgsNumber) ?? normalizeOptionalDgs(fallback?.dgs_number),
    image_number:
      normalizeOptionalPositiveInt(downloaded.imageNumber) ??
      normalizeOptionalPositiveInt(fallback?.image_number),
  };
}

export type RecordImageResolution =
  | { readonly status: 'available'; readonly apid: string | null; readonly distUrl: string }
  | { readonly status: 'restricted'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

function decodePathMemoryId(rawSegment: string, originalInput: string): string {
  let decoded = rawSegment;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    decoded = rawSegment;
  }
  const trimmed = decoded.trim();
  if (!trimmed || /[/\\?#\s]/.test(trimmed) || trimmed.includes('..')) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${originalInput}'.`, {
      exitCode: 2,
    });
  }
  return trimmed;
}

function classifyArkDownloadTarget(rawArk: string): ParsedMemoryDownloadTarget {
  const imageMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(rawArk);
  if (imageMatch?.[1]) {
    const imageId = imageMatch[1];
    return {
      kind: 'record_image_ark',
      ark: `ark:/61903/${imageId}`,
      imageId,
    };
  }
  return { kind: 'memory_ark', ark: rawArk };
}

function invalidDownloadTargetError(raw: string): FamilySearchError {
  return new FamilySearchError(
    'INVALID_ARGUMENT',
    `Invalid FamilySearch download target '${raw}'. Expected a DGS frame locator (for example, dgs:005157315.742, dgs:005157315:742, or dgs:005157315 --image 742), a record image or memory ARK (for example, ark:/61903/3:1:... or 3:1:...), a DAS APID (TH-...), a memory ID, or a FamilySearch URL.`,
    { exitCode: 2 }
  );
}

const MAX_DOWNLOAD_IMAGE_INDEX = 100_000;
const SINGLE_IMAGE_TOKEN_RE = /^(\d+)$/;
const RANGE_IMAGE_TOKEN_RE = /^(\d+)\s*(?:-|\.\.)\s*(\d+)$/;

function parsePositiveImageIndex(raw: string, rawSpec: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DOWNLOAD_IMAGE_INDEX) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' value '${rawSpec}'. Frame numbers must be integers between 1 and ${MAX_DOWNLOAD_IMAGE_INDEX}.`,
      { exitCode: 2 }
    );
  }
  return value;
}

export function parseDownloadImageSpec(
  rawSpec: string,
  maxTargets: number = FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
): readonly number[] {
  const trimmed = rawSpec.trim();
  if (!trimmed) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' value '${rawSpec}'. Expected comma-separated 1-based integers and/or inclusive ranges (for example, 10,12,15-18 or 10..15).`,
      { exitCode: 2 }
    );
  }

  const seen = new Set<number>();
  const ordered: number[] = [];
  const addFrame = (frame: number): void => {
    if (seen.has(frame)) {
      return;
    }
    if (ordered.length >= maxTargets) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Too many frames in '--images' ('${rawSpec}'). Maximum download batch size is ${maxTargets}.`,
        { exitCode: 2 }
      );
    }
    seen.add(frame);
    ordered.push(frame);
  };

  for (const rawToken of trimmed.split(',')) {
    const token = rawToken.trim();
    if (!token) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid '--images' value '${rawSpec}'. Empty entry found; expected 1-based integers or inclusive ranges (for example, 10,12,15-18).`,
        { exitCode: 2 }
      );
    }
    const singleMatch = SINGLE_IMAGE_TOKEN_RE.exec(token);
    if (singleMatch?.[1]) {
      addFrame(parsePositiveImageIndex(singleMatch[1], rawSpec));
      continue;
    }
    const rangeMatch = RANGE_IMAGE_TOKEN_RE.exec(token);
    if (rangeMatch?.[1] && rangeMatch[2]) {
      const start = parsePositiveImageIndex(rangeMatch[1], rawSpec);
      const end = parsePositiveImageIndex(rangeMatch[2], rawSpec);
      if (start > end) {
        throw new FamilySearchError(
          'INVALID_ARGUMENT',
          `Invalid '--images' range '${token}' in '${rawSpec}'. Range start (${start}) must be <= end (${end}).`,
          { exitCode: 2 }
        );
      }
      if (end - start + 1 > maxTargets) {
        throw new FamilySearchError(
          'INVALID_ARGUMENT',
          `Range '${token}' in '--images' requests ${end - start + 1} frames, exceeding the maximum download batch size of ${maxTargets}.`,
          { exitCode: 2 }
        );
      }
      for (let frame = start; frame <= end; frame += 1) {
        addFrame(frame);
      }
      continue;
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--images' entry '${token}' in '${rawSpec}'. Expected 1-based integers and/or inclusive ranges (for example, 10,12,15-18 or 10..15).`,
      { exitCode: 2 }
    );
  }

  return ordered;
}

export function resolveDownloadTargetsWithImages(
  rawTarget: string,
  rawSpec: string,
  maxTargets: number = FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
): readonly { readonly target: string; readonly parsed: ParsedMemoryDownloadTarget }[] {
  const trimmed = rawTarget.trim();
  const bareDgsMatch = BARE_DGS_PREFIX_RE.exec(trimmed);
  const bareDgsDigits = bareDgsMatch?.[1] ?? bareDgsMatch?.[2];
  if (!bareDgsDigits) {
    if (DAS_FRAME_LOCATOR_RE.test(trimmed)) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Cannot combine '--images' with target '${rawTarget}' because it already specifies a film frame. Pass a bare DGS target such as '--dgs 009999999 --images 10,12,15-18'.`,
        { exitCode: 2 }
      );
    }
    if (/^dgs:/i.test(trimmed)) {
      throw invalidDownloadTargetError(rawTarget);
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Option '--images' is only supported for bare DGS targets (for example, '--dgs 009999999 --images 10,12,15-18' or 'dgs:009999999 --images 10..15').`,
      { exitCode: 2 }
    );
  }
  const normalizedDgs = normalizeDgsNumber(bareDgsDigits);
  const frames = parseDownloadImageSpec(rawSpec, maxTargets);
  return frames.map((frame) => {
    const resolvedTarget = `dgs:${normalizedDgs}:${frame}`;
    return { target: resolvedTarget, parsed: parseMemoryDownloadTarget(resolvedTarget) };
  });
}

export function resolveDownloadTargetWithImage(
  rawTarget: string,
  image?: number
): { readonly target: string; readonly parsed: ParsedMemoryDownloadTarget } {
  const trimmed = rawTarget.trim();
  if (image === undefined) {
    return { target: trimmed, parsed: parseMemoryDownloadTarget(trimmed) };
  }
  if (!Number.isInteger(image) || image < 1) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--image' value '${String(image)}'. Expected a positive 1-based integer frame index.`,
      { exitCode: 2 }
    );
  }
  const bareDgsMatch = BARE_DGS_PREFIX_RE.exec(trimmed);
  const bareDgsDigits = bareDgsMatch?.[1] ?? bareDgsMatch?.[2];
  if (bareDgsDigits) {
    const resolvedTarget = `dgs:${normalizeDgsNumber(bareDgsDigits)}:${image}`;
    return { target: resolvedTarget, parsed: parseMemoryDownloadTarget(resolvedTarget) };
  }
  if (DAS_FRAME_LOCATOR_RE.test(trimmed)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--image' with target '${rawTarget}' because it already specifies a film frame. Pass either 'dgs:<DGS> --image <N>' or 'dgs:<DGS>:<N>'.`,
      { exitCode: 2 }
    );
  }
  if (/^dgs:/i.test(trimmed)) {
    throw invalidDownloadTargetError(rawTarget);
  }
  throw new FamilySearchError(
    'INVALID_ARGUMENT',
    `Option '--image' is only supported for bare DGS targets (for example, 'dgs:001122334 --image 5').`,
    { exitCode: 2 }
  );
}

export function parseMemoryDownloadTarget(raw: string): ParsedMemoryDownloadTarget {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${raw}'.`, {
      exitCode: 2,
    });
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const platformMatch = /^\/platform\/memories\/memories\/([^/?#]+)(?:\/.*)?$/i.exec(parsed.pathname);
    if (platformMatch?.[1]) {
      return { kind: 'memory_id', memoryId: decodePathMemoryId(platformMatch[1], raw) };
    }
    const webMatch = /^\/memories\/memory\/([^/?#]+)(?:\/.*)?$/i.exec(parsed.pathname);
    if (webMatch?.[1]) {
      return { kind: 'memory_id', memoryId: decodePathMemoryId(webMatch[1], raw) };
    }
    const arkMatch = /^(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)$/i.exec(
      parsed.pathname.replace(/^\/+|\/+$/g, '')
    );
    if (arkMatch?.[1]) {
      return classifyArkDownloadTarget(arkMatch[1]);
    }
    return { kind: 'artifact_url', url: parsed.toString() };
  }

  if (/^\/?ark:/i.test(trimmed)) {
    const normalized = trimmed.replace(/^\/+/, '');
    if (!ARK_RE.test(normalized) || normalized.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return classifyArkDownloadTarget(normalized);
  }

  if (/^3:[12]:/.test(trimmed)) {
    const bareMatch = BARE_DOWNLOAD_ARK_RE.exec(trimmed);
    if (!bareMatch?.[1] || trimmed.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return classifyArkDownloadTarget(`ark:/61903/${bareMatch[1]}`);
  }

  if (/^dgs:/i.test(trimmed)) {
    const dasLocatorMatch = DAS_FRAME_LOCATOR_RE.exec(trimmed);
    const locatorDgsDigits = dasLocatorMatch?.[1] ?? dasLocatorMatch?.[2];
    const locatorFrame = dasLocatorMatch?.[3];
    if (!locatorDgsDigits || !locatorFrame || locatorFrame.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    const normalizedDgs = normalizeDgsNumber(locatorDgsDigits);
    const normalizedFrame = normalizeDasFrameName(normalizedDgs, locatorFrame);
    return {
      kind: 'das_frame_locator',
      locator: `dgs:${normalizedDgs}.${normalizedFrame}`,
      dgsNumber: normalizedDgs,
      frameName: normalizedFrame,
    };
  }

  if (DAS_APID_RE.test(trimmed)) {
    return { kind: 'das_apid', apid: trimmed.toUpperCase() };
  }

  if (/^memory:/i.test(trimmed)) {
    const stripped = trimmed.slice('memory:'.length).trim();
    if (!stripped || /[/\\?#\s:]/.test(stripped) || stripped.includes('..')) {
      throw invalidDownloadTargetError(raw);
    }
    return { kind: 'memory_id', memoryId: stripped };
  }

  if (/[/\\?#\s]/.test(trimmed) || trimmed.includes('..')) {
    throw new FamilySearchError('INVALID_IDENTIFIER', `Invalid FamilySearch memory id '${raw}'.`, {
      exitCode: 2,
    });
  }

  return { kind: 'memory_id', memoryId: trimmed };
}

export function buildFilmViewerUrl(env: FamilySearchEnv, dgsNumber: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/en/records/images/search-results?imageGroupNumbers=${encodeURIComponent(dgsNumber)}`;
}

export function buildFilmFrameViewerUrl(
  env: FamilySearchEnv,
  dgsNumber: string,
  imageNumber: number
): string {
  const normalizedDgs = normalizeDgsNumber(dgsNumber);
  const frameIndex = Number.isInteger(imageNumber) && imageNumber >= 1 ? imageNumber - 1 : 0;
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/search/film/${encodeURIComponent(normalizedDgs)}?i=${frameIndex}`;
}

export function buildRmsFilmViewerUrl(env: FamilySearchEnv, apid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/records/images/image-details?rmsId=${encodeURIComponent(apid)}`;
}

export function buildRmsFilmFrameViewerUrl(env: FamilySearchEnv, apid: string, imageNumber: number): string {
  const frameIndex = Number.isInteger(imageNumber) && imageNumber >= 1 ? imageNumber - 1 : 0;
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/records/images/image-details?rmsId=${encodeURIComponent(apid)}&imageIndex=${frameIndex}`;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function assertAllowedFamilySearchOrigin(rawOrigin: string, label: string): string {
  const trimmed = rawOrigin.trim();
  if (!trimmed || hasControlCharacter(rawOrigin)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch ${label} '${rawOrigin}'. Expected an https://*.familysearch.org origin.`,
      { exitCode: 2 }
    );
  }
  const parsed = assertAllowedFamilySearchUrl(trimmed);
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch ${label} '${rawOrigin}'. Expected an https://*.familysearch.org origin without credentials, path, query, or fragment.`,
      { exitCode: 2 }
    );
  }
  return parsed.origin;
}

export function parseFilmTarget(raw: string, _env: FamilySearchEnv = 'production'): ParsedFilmTarget {
  const trimmed = raw.trim();
  if (!trimmed || hasControlCharacter(trimmed)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 007621645), dgs:<DGS>, a 3:1 image ARK (ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...).`,
      { exitCode: 2 }
    );
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const dgsParam =
      parsed.searchParams.get('imageGroupNumbers') ??
      parsed.searchParams.get('dgs') ??
      parsed.searchParams.get('filmNumber');
    if (dgsParam) {
      const firstDgs = dgsParam.split(',')[0]?.trim() ?? '';
      const dgsMatch = DGS_BARE_RE.exec(firstDgs);
      const matchedDgs = dgsMatch?.[1] ?? dgsMatch?.[2] ?? dgsMatch?.[3];
      if (matchedDgs) {
        return { kind: 'dgs', dgsNumber: normalizeDgsNumber(matchedDgs) };
      }
    }
    const rmsIdParam = (parsed.searchParams.get('rmsId') ?? parsed.searchParams.get('rmsid'))?.trim();
    if (rmsIdParam && DAS_APID_RE.test(rmsIdParam)) {
      return { kind: 'das_apid', apid: rmsIdParam.toUpperCase() };
    }
    const filmPathMatch = /\/(?:search\/)?film\/(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:\/|$)/i.exec(parsed.pathname);
    if (filmPathMatch?.[1]) {
      return { kind: 'dgs', dgsNumber: normalizeDgsNumber(filmPathMatch[1]) };
    }
    const dasUrlMatch = DAS_URL_APID_RE.exec(parsed.pathname);
    if (dasUrlMatch?.[1] && DAS_APID_RE.test(dasUrlMatch[1])) {
      return { kind: 'das_apid', apid: dasUrlMatch[1].toUpperCase() };
    }
    const stripped = parsed.pathname.replace(/^\/+/, '');
    const imgMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(stripped);
    if (imgMatch?.[1] && !stripped.includes('..')) {
      return {
        kind: 'image_ark',
        ark: `ark:/61903/${imgMatch[1]}`,
        imageId: imgMatch[1],
      };
    }
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `URL '${raw}' is not a FamilySearch DGS film URL, rmsId=TH-... URL, or 3:1 image ARK URL.`,
      { exitCode: 2 }
    );
  }

  if (/^\/?ark:/i.test(trimmed)) {
    const normalized = trimmed.replace(/^\/+/, '');
    if (!ARK_RE.test(normalized) || normalized.includes('..')) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 005157315 or dgs:005157315) or a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...).`,
        { exitCode: 2 }
      );
    }
    const imgMatch = /^ark:\/61903\/(3:1:[A-Za-z0-9._-]+)$/i.exec(normalized);
    if (!imgMatch?.[1]) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Unsupported ARK '${normalized}' for 'film'. Pass a digitized image ARK (ark:/61903/3:1:... or 3:1:...) or a DGS number (for example, 007621645).`,
        { exitCode: 2 }
      );
    }
    return {
      kind: 'image_ark',
      ark: `ark:/61903/${imgMatch[1]}`,
      imageId: imgMatch[1],
    };
  }

  if (/^3:[12]:/.test(trimmed)) {
    const bareImgMatch = BARE_IMAGE_ARK_RE.exec(trimmed);
    if (bareImgMatch?.[1] && !trimmed.includes('..')) {
      return {
        kind: 'image_ark',
        ark: `ark:/61903/${bareImgMatch[1]}`,
        imageId: bareImgMatch[1],
      };
    }
    if (BARE_DOWNLOAD_ARK_RE.test(trimmed) && !trimmed.includes('..')) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Unsupported ARK 'ark:/61903/${trimmed}' for 'film'. Pass a digitized image ARK (ark:/61903/3:1:... or 3:1:...) or a DGS number (for example, 007621645).`,
        { exitCode: 2 }
      );
    }
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 005157315 or dgs:005157315) or a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...).`,
      { exitCode: 2 }
    );
  }

  if (DAS_APID_RE.test(trimmed)) {
    return { kind: 'das_apid', apid: trimmed.toUpperCase() };
  }

  const dgsMatch = DGS_BARE_RE.exec(trimmed);
  const matchedDgs = dgsMatch?.[1] ?? dgsMatch?.[2] ?? dgsMatch?.[3];
  if (matchedDgs) {
    return { kind: 'dgs', dgsNumber: normalizeDgsNumber(matchedDgs) };
  }

  if (/^dgs:/i.test(trimmed)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid FamilySearch film target '${raw}'. Expected a DGS film number (for example, 005157315 or dgs:005157315), a 3:1 image ARK (for example, ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...). For a specific frame locator such as dgs:005157315.742 or dgs:005157315:742, use 'kinloom familysearch download'.`,
      { exitCode: 2 }
    );
  }

  throw new FamilySearchError(
    'INVALID_IDENTIFIER',
    `Invalid FamilySearch film target '${raw}'. Expected a DGS number (for example, 007621645), dgs:<DGS>, a 3:1 image ARK (ark:/61903/3:1:... or 3:1:...), or a DAS APID (TH-...).`,
    { exitCode: 2 }
  );
}

const NAV_PREV_LINK_RELS = ['prev', 'previous', 'prev-image', 'previous-image'] as const;
const NAV_NEXT_LINK_RELS = ['next', 'next-image'] as const;
const NAV_PREV_ARK_KEYS = [
  'prevImageArk',
  'prev_image_ark',
  'previousImageArk',
  'prevArk',
  'prev_ark',
] as const;
const NAV_NEXT_ARK_KEYS = ['nextImageArk', 'next_image_ark', 'nextArk', 'next_ark'] as const;
const NAV_NESTED_KEYS = ['filmState', 'imageData', 'metadata', 'data'] as const;
const LINK_VALUE_KEYS = ['href', 'uri', 'url', 'template', 'ark'] as const;

function extractNavArkCandidate(raw: unknown): string | null {
  const text = readNonEmptyString(raw);
  if (!text) {
    return null;
  }
  const extracted = extractImageArkFromCandidate(text);
  if (extracted) {
    return extracted;
  }
  const bare = BARE_IMAGE_ARK_RE.exec(text);
  return bare?.[1] ? `ark:/61903/${bare[1]}` : null;
}

function extractNavLinkArk(
  root: Record<string, unknown>,
  rels: readonly string[],
  arkKeys: readonly string[]
): string | null {
  const relSet = new Set(rels);
  const inspectEntry = (entry: unknown): string | null => {
    const rec = readRecord(entry);
    if (!rec) {
      return extractNavArkCandidate(entry);
    }
    for (const key of LINK_VALUE_KEYS) {
      const found = extractNavArkCandidate(rec[key]);
      if (found) {
        return found;
      }
    }
    return null;
  };

  const rawLinks = root['links'];
  if (Array.isArray(rawLinks)) {
    for (const item of readRecordArray(rawLinks)) {
      const rel = readNonEmptyString(item['rel'])?.toLowerCase();
      if (rel && relSet.has(rel)) {
        const found = inspectEntry(item);
        if (found) {
          return found;
        }
      }
    }
  } else {
    const links = readRecord(rawLinks);
    if (links) {
      for (const rel of rels) {
        const found = inspectEntry(links[rel]);
        if (found) {
          return found;
        }
      }
    }
  }

  for (const item of readRecordArray(root['link'])) {
    const rel = readNonEmptyString(item['rel'])?.toLowerCase();
    if (rel && relSet.has(rel)) {
      const found = inspectEntry(item);
      if (found) {
        return found;
      }
    }
  }

  const containers: Record<string, unknown>[] = [root];
  for (const nestedKey of NAV_NESTED_KEYS) {
    const nested = readRecord(root[nestedKey]);
    if (nested) {
      containers.push(nested);
    }
  }
  for (const container of containers) {
    for (const key of arkKeys) {
      const found = extractNavArkCandidate(container[key]);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

export const MAX_DIRECT_OFFSET_LINK_HOPS = 5;

export async function resolveAdjacentRecordImageArkByLinks(options: {
  readonly initialArk: string;
  readonly initialNav: RecordImageNavigation;
  readonly offset: number;
  readonly fetchImageMeta: (ark: string) => Promise<unknown>;
}): Promise<string | null> {
  const steps = Math.abs(options.offset);
  if (steps === 0 || steps > MAX_DIRECT_OFFSET_LINK_HOPS) {
    return null;
  }
  const pickNext = (nav: RecordImageNavigation): string | null =>
    options.offset > 0 ? nav.next_image_ark : nav.prev_image_ark;
  let currentArk = pickNext(options.initialNav);
  if (!currentArk || currentArk === options.initialArk) {
    return null;
  }
  const visited = new Set<string>([options.initialArk, currentArk]);
  for (let hop = 1; hop < steps; hop += 1) {
    let stepMeta: unknown;
    try {
      stepMeta = await options.fetchImageMeta(currentArk);
    } catch (err: unknown) {
      if (
        err instanceof FamilySearchError &&
        (err.errorCode === 'ANTI_BOT_CHALLENGE' || err.errorCode === 'SESSION_EXPIRED')
      ) {
        throw err;
      }
      return null;
    }
    const nextArk = pickNext(extractRecordImageNavigation(stepMeta));
    if (!nextArk || visited.has(nextArk)) {
      return null;
    }
    visited.add(nextArk);
    currentArk = nextArk;
  }
  return currentArk;
}

export function extractRecordImageNavigation(payload: unknown): RecordImageNavigation {
  const root = readRecord(payload);
  if (!root) {
    return {
      apid: null,
      prev_image_ark: null,
      next_image_ark: null,
      waypoint_image_index: null,
      waypoint_image_count: null,
    };
  }

  const links = readRecord(root['links']);
  const selfLink = links ? readRecord(links['self']) : null;
  const rawOffset = selfLink ? readFiniteNumber(selfLink['offset']) : null;
  const rawResults = selfLink ? readFiniteNumber(selfLink['results']) : null;

  let apid = readNonEmptyString(root['apid']);
  if (!apid && links) {
    for (const rel of [
      'image-parents',
      'image-node',
      'image-stream-image-dist',
      'stream-image-dist',
      'image-dist',
    ]) {
      const href = readLinkHref(links, rel);
      const match = href ? DAS_URL_APID_RE.exec(href) : null;
      if (match?.[1]) {
        apid = match[1];
        break;
      }
    }
  }
  if (!apid) {
    for (const linkItem of readRecordArray(root['link'])) {
      const href = readNonEmptyString(linkItem['href']);
      const match = href ? DAS_URL_APID_RE.exec(href) : null;
      if (match?.[1]) {
        apid = match[1];
        break;
      }
    }
  }

  return {
    apid,
    prev_image_ark: extractNavLinkArk(root, NAV_PREV_LINK_RELS, NAV_PREV_ARK_KEYS),
    next_image_ark: extractNavLinkArk(root, NAV_NEXT_LINK_RELS, NAV_NEXT_ARK_KEYS),
    waypoint_image_index:
      rawOffset !== null && Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : null,
    waypoint_image_count:
      rawResults !== null && Number.isInteger(rawResults) && rawResults >= 0 ? rawResults : null,
  };
}

export function parseDasParentsResponse(payload: unknown): DasParentDgsInfo | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const parents = readRecordArray(root['parents']);
  const dgsParent =
    parents.find((entry) => (readNonEmptyString(entry['nameSpace']) ?? '').toLowerCase() === 'dgs') ??
    parents[0];
  if (!dgsParent) {
    return null;
  }
  const childName = readNonEmptyString(dgsParent['childName']);
  if (!childName) {
    return null;
  }
  const match = DGS_CHILD_NAME_RE.exec(childName);
  if (!match?.[1]) {
    return null;
  }
  const parsedImageNum = match[2] ? Number.parseInt(match[2], 10) : Number.NaN;
  return {
    dgs_number: normalizeDgsNumber(match[1]),
    film_apid: readNonEmptyString(dgsParent['parentApid']),
    child_name: childName,
    image_number: Number.isInteger(parsedImageNum) && parsedImageNum >= 1 ? parsedImageNum : null,
  };
}

export function parseDasFilmNodeResponse(payload: unknown, fallbackDgs: string): DasFilmNodeInfo {
  const root = readRecord(payload);
  const name = root ? readNonEmptyString(root['name']) : null;
  const filmApid = root ? readNonEmptyString(root['apid']) : null;
  const childCount = root ? readFiniteNumber(root['childCount']) : null;
  const dgsNumber = normalizeDgsNumber(name && /^\d{1,12}$/.test(name) ? name : fallbackDgs);
  const accessStatus = parseDasAccessControlStatus(payload, `DGS film ${dgsNumber}`);
  const restricted =
    accessStatus.state === 'restricted' ? true : accessStatus.state === 'unrestricted' ? false : null;
  return {
    dgs_number: dgsNumber,
    film_apid: filmApid,
    total_images: childCount !== null && Number.isInteger(childCount) && childCount >= 0 ? childCount : 0,
    restricted,
  };
}

export function classifyDasApidNode(payload: unknown, apid: string): DasApidNodeClassification {
  const root = readRecord(payload);
  if (!root || Object.keys(root).length === 0) {
    return { kind: 'needs_parent_lookup', currentImageArk: null };
  }
  const name = readNonEmptyString(root['name']);
  const childCount = readFiniteNumber(root['childCount']);
  const resolvedApid = readNonEmptyString(root['apid']) ?? apid;
  if (name && /^\d{1,12}$/.test(name)) {
    const dgsNumber = normalizeDgsNumber(name);
    const parsedNode = parseDasFilmNodeResponse(payload, dgsNumber);
    return {
      kind: 'film_container',
      dgsNumber: parsedNode.dgs_number,
      filmNode: {
        ...parsedNode,
        film_apid: parsedNode.film_apid ?? resolvedApid,
      },
    };
  }
  if (childCount !== null && Number.isInteger(childCount) && childCount > 0) {
    const accessStatus = parseDasAccessControlStatus(payload, `DAS film ${resolvedApid}`);
    const restricted =
      accessStatus.state === 'restricted' ? true : accessStatus.state === 'unrestricted' ? false : null;
    return {
      kind: 'apid_container',
      filmApid: resolvedApid,
      totalImages: childCount,
      restricted,
    };
  }
  const currentImageArk = extractDasNodeArk(payload);
  const frameIdentity = extractDasFrameIdentityFromNode(payload);
  if (frameIdentity.dgs_number) {
    return {
      kind: 'frame_with_dgs',
      dgsNumber: frameIdentity.dgs_number,
      imageNumber: frameIdentity.image_number,
      currentImageArk,
    };
  }
  return { kind: 'needs_parent_lookup', currentImageArk };
}

export function extractDgsNumberFromDasChildren(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  for (const child of readRecordArray(root['children'])) {
    const fromName = extractDasFrameIdentityFromName(readNonEmptyString(child['name'])).dgs_number;
    if (fromName) {
      return fromName;
    }
    const rawLocator = readNonEmptyString(child['locator']);
    if (rawLocator) {
      const locatorMatch = DAS_FRAME_LOCATOR_RE.exec(rawLocator);
      const locatorDgs = locatorMatch?.[1] ?? locatorMatch?.[2];
      if (locatorDgs) {
        return normalizeDgsNumber(locatorDgs);
      }
    }
  }
  return null;
}

export function buildDasApidUnresolvableError(apid: string): FamilySearchError {
  return new FamilySearchError(
    'IMAGE_UNAVAILABLE',
    `DAS APID '${apid}' did not expose a parent DGS film or browsable film children in FamilySearch DAS metadata.`,
    {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: `Download this image directly with 'kinloom familysearch download ${apid} --out <PATH>' or locate its parent DGS film with 'kinloom familysearch catalog'.`,
    }
  );
}

const DAS_ARK_EXPLICIT_KEYS = [
  'ark',
  'imageArk',
  'image_ark',
  'frameArk',
  'frame_ark',
  'arkName',
  'arkId',
  'ark_id',
  'digitalArtifactArk',
  'digital_artifact_ark',
  'currentImageArk',
  'current_image_ark',
  'pal',
  'persistentIdentifier',
  'persistentId',
  'id',
  'imageId',
  'image_id',
] as const;

const DAS_ARK_URL_KEYS = ['about', 'uri', 'url', 'webUrl', 'viewerUrl', 'href', 'resource'] as const;
const DAS_ARK_NESTED_KEYS = [
  'metadata',
  'properties',
  'artifact',
  'image',
  'node',
  'data',
  'filmState',
  'imageData',
  'imageMetadata',
  'imageMeta',
  'filmGroup',
  'digitalArtifact',
  'digital_artifact',
  'sourceDescription',
] as const;
const DAS_ARK_SKIP_LINK_RELS = new Set([
  'prev',
  'previous',
  'prev-image',
  'previous-image',
  'next',
  'next-image',
  'parent',
  'parents',
  'first',
  'last',
]);

export function extractDasNodeArk(payload: unknown): string | null {
  let fallbackArk: string | null = null;

  const inspectString = (raw: unknown, allowBareImageArk: boolean): string | null => {
    const text = readNonEmptyString(raw);
    if (!text) {
      return null;
    }
    const imageArk = extractImageArkFromCandidate(text);
    if (imageArk) {
      return imageArk;
    }
    if (allowBareImageArk) {
      const bare = BARE_IMAGE_ARK_RE.exec(text);
      if (bare?.[1]) {
        return `ark:/61903/${bare[1]}`;
      }
    }
    if (!fallbackArk) {
      fallbackArk = extractArkFromText(text);
    }
    return null;
  };

  const inspectLinkEntry = (entry: unknown, rel?: string): string | null => {
    if (rel && DAS_ARK_SKIP_LINK_RELS.has(rel.toLowerCase())) {
      return null;
    }
    const linkObj = readRecord(entry);
    if (!linkObj) {
      return inspectString(entry, false);
    }
    const entryRel = readNonEmptyString(linkObj['rel']);
    if (entryRel && DAS_ARK_SKIP_LINK_RELS.has(entryRel.toLowerCase())) {
      return null;
    }
    for (const key of LINK_VALUE_KEYS) {
      const found = inspectString(linkObj[key], key === 'ark');
      if (found) {
        return found;
      }
    }
    return null;
  };

  const inspectRecord = (record: Record<string, unknown>, depth: number): string | null => {
    for (const key of DAS_ARK_EXPLICIT_KEYS) {
      const found = inspectString(record[key], true);
      if (found) {
        return found;
      }
    }
    for (const key of DAS_ARK_URL_KEYS) {
      const found = inspectString(record[key], false);
      if (found) {
        return found;
      }
    }

    const rawLinks = record['links'];
    if (Array.isArray(rawLinks)) {
      for (const linkItem of rawLinks) {
        const found = inspectLinkEntry(linkItem);
        if (found) {
          return found;
        }
      }
    } else {
      const links = readRecord(rawLinks);
      if (links) {
        for (const [rel, val] of Object.entries(links)) {
          const found = inspectLinkEntry(val, rel);
          if (found) {
            return found;
          }
        }
      }
    }

    for (const linkItem of readRecordArray(record['link'])) {
      const found = inspectLinkEntry(linkItem);
      if (found) {
        return found;
      }
    }

    const rawIdentifiers = record['identifiers'];
    if (Array.isArray(rawIdentifiers)) {
      for (const item of rawIdentifiers) {
        if (typeof item === 'string') {
          const found = inspectString(item, true);
          if (found) {
            return found;
          }
        } else {
          const itemRec = readRecord(item);
          if (itemRec) {
            for (const key of ['value', 'uri', 'href', 'resource', 'ark']) {
              const found = inspectString(itemRec[key], true);
              if (found) {
                return found;
              }
            }
          }
        }
      }
    } else {
      for (const idStr of extractAllIdentifierStrings(record)) {
        const found = inspectString(idStr, true);
        if (found) {
          return found;
        }
      }
    }

    for (const desc of readRecordArray(record['sourceDescriptions'])) {
      const found = extractImageArkFromSourceDescription(desc) ?? inspectString(desc['about'], false);
      if (found) {
        return found;
      }
    }

    if (depth < 3) {
      for (const key of DAS_ARK_NESTED_KEYS) {
        const nested = readRecord(record[key]);
        if (nested) {
          const found = inspectRecord(nested, depth + 1);
          if (found) {
            return found;
          }
        }
      }
    }

    return null;
  };

  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  return inspectRecord(root, 0) ?? fallbackArk;
}

export function parseDasFilmChildrenResponse(
  payload: unknown,
  dgsNumber: string | null,
  env: FamilySearchEnv,
  options?: {
    readonly parentRestricted?: boolean | null | undefined;
    readonly filmApid?: string | null | undefined;
  }
): FsFilmFrame[] {
  const root = readRecord(payload);
  if (!root) {
    return [];
  }
  const normalizedDgs = dgsNumber ? normalizeDgsNumber(dgsNumber) : null;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const frames: FsFilmFrame[] = [];
  for (const child of readRecordArray(root['children'])) {
    const apid = readNonEmptyString(child['apid']);
    const name = readNonEmptyString(child['name']);
    if (!apid || !name) {
      continue;
    }
    const locator =
      readNonEmptyString(child['locator']) ?? (normalizedDgs ? `dgs:${normalizedDgs}.${name}` : apid);
    const orderRaw = readFiniteNumber(child['order']);
    let imageNumber: number | null =
      orderRaw !== null && Number.isInteger(orderRaw) && orderRaw >= 1 ? orderRaw : null;
    if (imageNumber === null) {
      const childMatch = DGS_CHILD_NAME_RE.exec(name);
      if (childMatch?.[2]) {
        const parsedNum = Number.parseInt(childMatch[2], 10);
        if (Number.isInteger(parsedNum) && parsedNum >= 1) {
          imageNumber = parsedNum;
        }
      }
    }
    if (imageNumber === null) {
      imageNumber = frames.length + 1;
    }
    const frameArk = extractDasNodeArk(child);
    const frameRestricted = parseDasFrameRestricted(child, locator);
    const restricted =
      frameRestricted !== null ? frameRestricted : options?.parentRestricted === false ? false : null;
    frames.push({
      image_number: imageNumber,
      name,
      apid,
      locator,
      ark: frameArk,
      viewer_url: frameArk
        ? `${webOrigin}/${frameArk}`
        : normalizedDgs
          ? buildFilmFrameViewerUrl(env, normalizedDgs, imageNumber)
          : buildRmsFilmFrameViewerUrl(env, options?.filmApid ?? apid, imageNumber),
      restricted,
    });
  }
  return frames;
}

export function resolveDasNodeDownload(payload: unknown, targetLabel: string): RecordImageResolution {
  const root = readRecord(payload);
  if (!root || Object.keys(root).length === 0) {
    return {
      status: 'unavailable',
      reason: `No DAS image node metadata returned for '${targetLabel}'.`,
    };
  }
  const classified = classifyDasErrorPayload(root, targetLabel);
  if (classified) {
    return {
      status: classified.errorCode === 'IMAGE_RESTRICTED' ? 'restricted' : 'unavailable',
      reason: classified.message,
    };
  }
  return resolveRecordImageDownload(root, targetLabel);
}

export function assembleFilmResult(options: {
  readonly dgsNumber: string | null;
  readonly filmApid: string | null;
  readonly totalImages: number;
  readonly start: number;
  readonly limit: number;
  readonly fetchedFrames: readonly FsFilmFrame[];
  readonly filmRestricted?: boolean | null | undefined;
  readonly currentImageNumber: number | null;
  readonly currentImageArk: string | null;
  readonly prevImageArk: string | null;
  readonly nextImageArk: string | null;
  readonly waypointImageIndex: number | null;
  readonly waypointImageCount: number | null;
  readonly env: FamilySearchEnv;
  readonly transport: FamilySearchAuthMode;
}): FsFilmResult {
  const normalizedDgs =
    options.dgsNumber && options.dgsNumber.trim().length > 0 ? normalizeDgsNumber(options.dgsNumber) : null;
  const filmViewerUrl = normalizedDgs
    ? buildFilmViewerUrl(options.env, normalizedDgs)
    : buildRmsFilmViewerUrl(options.env, options.filmApid ?? '');
  const webOrigin = FAMILYSEARCH_ENDPOINTS[options.env].webOrigin;
  const annotateFrame = (frame: FsFilmFrame): FsFilmFrame => {
    if (options.currentImageNumber === null) {
      return frame;
    }
    let assignedArk: string | null = null;
    if (frame.image_number === options.currentImageNumber && options.currentImageArk) {
      assignedArk = options.currentImageArk;
    } else if (frame.image_number === options.currentImageNumber - 1 && options.prevImageArk) {
      assignedArk = options.prevImageArk;
    } else if (frame.image_number === options.currentImageNumber + 1 && options.nextImageArk) {
      assignedArk = options.nextImageArk;
    }
    if (!assignedArk) {
      return frame;
    }
    const frameFallbackViewerUrl = normalizedDgs
      ? buildFilmFrameViewerUrl(options.env, normalizedDgs, frame.image_number)
      : buildRmsFilmFrameViewerUrl(options.env, options.filmApid ?? frame.apid, frame.image_number);
    return {
      ...frame,
      ark: assignedArk,
      viewer_url:
        frame.viewer_url === filmViewerUrl || frame.viewer_url === frameFallbackViewerUrl
          ? `${webOrigin}/${assignedArk}`
          : frame.viewer_url,
    };
  };

  const currentImageNumber = options.currentImageNumber;
  const annotatedAll = options.fetchedFrames.map(annotateFrame);
  const frames = annotatedAll.slice(0, options.limit);
  const prevFrame =
    currentImageNumber !== null && currentImageNumber > 1
      ? (annotatedAll.find((f) => f.image_number === currentImageNumber - 1) ?? null)
      : null;
  const nextFrame =
    currentImageNumber !== null
      ? (annotatedAll.find((f) => f.image_number === currentImageNumber + 1) ?? null)
      : null;
  const totalImages = Math.max(
    options.totalImages,
    frames.length > 0 ? (frames[frames.length - 1]?.image_number ?? 0) : 0
  );
  const lastReturned = frames.length > 0 ? (frames[frames.length - 1]?.image_number ?? 0) : 0;
  const restrictedCount = frames.filter((frame) => frame.restricted === true).length;
  const restricted: boolean | null =
    restrictedCount > 0 || options.filmRestricted === true
      ? true
      : frames.length > 0 || options.filmRestricted === false
        ? false
        : null;
  const warnings: string[] =
    restrictedCount > 0
      ? [
          `DAS manifest is readable, but ${restrictedCount} of ${frames.length} returned frame(s) report restricted access. Raw DGS frame downloads may fail with IMAGE_RESTRICTED (HTTP 403) and require a FamilySearch Center, affiliate library, or partner authorization.`,
        ]
      : options.filmRestricted === true
        ? [
            'DAS manifest reports restricted access on this film. Raw DGS frame downloads may fail with IMAGE_RESTRICTED (HTTP 403) and require a FamilySearch Center, affiliate library, or partner authorization.',
          ]
        : [];

  return {
    ok: true,
    dgs_number: normalizedDgs,
    film_apid: options.filmApid,
    total_images: totalImages,
    start: options.start,
    limit: options.limit,
    returned: frames.length,
    truncated: totalImages > 0 && lastReturned < totalImages,
    restricted,
    warnings,
    current_image_number: options.currentImageNumber,
    current_image_ark: options.currentImageArk,
    prev_image_ark: options.prevImageArk ?? prevFrame?.ark ?? null,
    next_image_ark: options.nextImageArk ?? nextFrame?.ark ?? null,
    prev_frame: prevFrame,
    next_frame: nextFrame,
    waypoint_image_index: options.waypointImageIndex,
    waypoint_image_count: options.waypointImageCount,
    frames,
    url: filmViewerUrl,
    transport: options.transport,
  };
}

export interface ResolveFamilySearchFilmJsonRequest {
  readonly url: string;
  readonly accept: string;
  readonly resourceLabel: string;
}

export async function resolveFamilySearchFilm(options: {
  readonly parsedTarget: ParsedFilmTarget;
  readonly filmOptions: { readonly start?: number | undefined; readonly limit: number };
  readonly env: FamilySearchEnv;
  readonly transport: FamilySearchAuthMode;
  readonly imageMetaOrigin: string;
  readonly dasOrigin: string;
  readonly imageMetaAccept: string;
  readonly dasAccept: string;
  readonly fetchJson: (request: ResolveFamilySearchFilmJsonRequest) => Promise<unknown>;
}): Promise<FsFilmResult> {
  const {
    parsedTarget,
    filmOptions,
    env,
    transport,
    imageMetaOrigin,
    dasOrigin,
    imageMetaAccept,
    dasAccept,
    fetchJson,
  } = options;

  const safeImageMetaOrigin = assertAllowedFamilySearchOrigin(imageMetaOrigin, 'imageMetaOrigin');
  const safeDasOrigin = assertAllowedFamilySearchOrigin(dasOrigin, 'dasOrigin');
  if (!Number.isInteger(filmOptions.limit) || filmOptions.limit < 1) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid film limit '${String(filmOptions.limit)}'. Expected a positive integer.`,
      { exitCode: 2 }
    );
  }
  if (filmOptions.start !== undefined && (!Number.isInteger(filmOptions.start) || filmOptions.start < 1)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid film start '${String(filmOptions.start)}'. Expected a positive integer.`,
      { exitCode: 2 }
    );
  }

  let dgsNumber: string;
  let preloadedFilmNode: DasFilmNodeInfo | null = null;
  let filmApid: string | null = null;
  let currentImageNumber: number | null = null;
  let currentImageArk: string | null = null;
  let prevImageArk: string | null = null;
  let nextImageArk: string | null = null;
  let waypointImageIndex: number | null = null;
  let waypointImageCount: number | null = null;

  switch (parsedTarget.kind) {
    case 'dgs': {
      if (!/^\d{1,12}$/.test(parsedTarget.dgsNumber)) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch DGS number '${parsedTarget.dgsNumber}'.`,
          { exitCode: 2 }
        );
      }
      dgsNumber = parsedTarget.dgsNumber;
      break;
    }
    case 'image_ark': {
      if (!/^ark:\/61903\/3:1:[A-Za-z0-9._-]+$/i.test(parsedTarget.ark) || parsedTarget.ark.includes('..')) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch image ARK '${parsedTarget.ark}'.`,
          { exitCode: 2 }
        );
      }
      currentImageArk = parsedTarget.ark;
      const imgMeta = await fetchJson({
        url: `${safeImageMetaOrigin}/${parsedTarget.ark}`,
        accept: imageMetaAccept,
        resourceLabel: parsedTarget.ark,
      });
      const resolution = resolveRecordImageDownload(imgMeta, parsedTarget.ark);
      if (resolution.status === 'restricted') {
        throw new FamilySearchError('IMAGE_RESTRICTED', resolution.reason, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const nav = extractRecordImageNavigation(imgMeta);
      prevImageArk = nav.prev_image_ark;
      nextImageArk = nav.next_image_ark;
      waypointImageIndex = nav.waypoint_image_index;
      waypointImageCount = nav.waypoint_image_count;
      if (!nav.apid) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Image '${parsedTarget.ark}' did not expose a DAS APID to resolve its parent DGS film.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const parentsData = await fetchJson({
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(nav.apid)}/parents`,
        accept: dasAccept,
        resourceLabel: parsedTarget.ark,
      });
      const parentInfo = parseDasParentsResponse(parentsData);
      if (!parentInfo) {
        throw new FamilySearchError(
          'IMAGE_UNAVAILABLE',
          `Image '${parsedTarget.ark}' did not expose a parent DGS film in DAS metadata.`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      dgsNumber = parentInfo.dgs_number;
      filmApid = parentInfo.film_apid;
      currentImageNumber = parentInfo.image_number;
      break;
    }
    case 'das_apid': {
      if (!DAS_APID_RE.test(parsedTarget.apid)) {
        throw new FamilySearchError(
          'INVALID_IDENTIFIER',
          `Invalid FamilySearch DAS APID '${parsedTarget.apid}'.`,
          { exitCode: 2 }
        );
      }
      const apidNodeData = await fetchJson({
        url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}`,
        accept: dasAccept,
        resourceLabel: parsedTarget.apid,
      });
      const apidError = classifyDasErrorPayload(apidNodeData, parsedTarget.apid);
      if (apidError) {
        throw new FamilySearchError(apidError.errorCode, apidError.message, {
          exitCode: 1,
          requiresInteractiveHuman: false,
          hint: apidError.hint,
          ...(apidError.status !== undefined ? { status: apidError.status } : {}),
        });
      }
      const classification = classifyDasApidNode(apidNodeData, parsedTarget.apid);
      switch (classification.kind) {
        case 'film_container': {
          dgsNumber = classification.dgsNumber;
          preloadedFilmNode = classification.filmNode;
          filmApid = classification.filmNode.film_apid;
          break;
        }
        case 'apid_container': {
          const start = filmOptions.start ?? 1;
          const childrenData = await fetchJson({
            url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/children?pos=${start - 1}&count=${filmOptions.limit}`,
            accept: dasAccept,
            resourceLabel: parsedTarget.apid,
          });
          const discoveredDgs = extractDgsNumberFromDasChildren(childrenData);
          const fetchedFrames = parseDasFilmChildrenResponse(childrenData, discoveredDgs, env, {
            parentRestricted: classification.restricted,
            filmApid: classification.filmApid,
          });
          assertDasFilmFramesAvailable({
            dgsNumber: discoveredDgs,
            filmApid: classification.filmApid,
            totalImages: classification.totalImages,
            start,
            fetchedFrames,
            childrenData,
          });
          return assembleFilmResult({
            dgsNumber: discoveredDgs,
            filmApid: classification.filmApid,
            totalImages: classification.totalImages,
            start,
            limit: filmOptions.limit,
            fetchedFrames,
            filmRestricted: classification.restricted,
            currentImageNumber: null,
            currentImageArk: null,
            prevImageArk: null,
            nextImageArk: null,
            waypointImageIndex: null,
            waypointImageCount: null,
            env,
            transport,
          });
        }
        case 'frame_with_dgs': {
          dgsNumber = classification.dgsNumber;
          currentImageNumber = classification.imageNumber;
          currentImageArk = classification.currentImageArk;
          break;
        }
        case 'needs_parent_lookup': {
          currentImageArk = classification.currentImageArk;
          const parentsData = await fetchJson({
            url: `${safeDasOrigin}/das/v2/${encodeURIComponent(parsedTarget.apid)}/parents`,
            accept: dasAccept,
            resourceLabel: parsedTarget.apid,
          });
          const parentInfo = parseDasParentsResponse(parentsData);
          if (!parentInfo) {
            throw buildDasApidUnresolvableError(parsedTarget.apid);
          }
          dgsNumber = parentInfo.dgs_number;
          filmApid = parentInfo.film_apid;
          currentImageNumber = parentInfo.image_number;
          break;
        }
        default: {
          const _exhaustiveClassification: never = classification;
          throw new Error(`Unhandled DAS APID classification: ${String(_exhaustiveClassification)}`);
        }
      }
      break;
    }
    default: {
      const _exhaustiveTarget: never = parsedTarget;
      throw new Error(`Unhandled film target: ${String(_exhaustiveTarget)}`);
    }
  }

  const encodedDgs = encodeURIComponent(`dgs:${dgsNumber}`);
  const dgsLabel = `dgs:${dgsNumber}`;
  let filmNode: DasFilmNodeInfo;
  if (preloadedFilmNode) {
    filmNode = preloadedFilmNode;
  } else {
    const nodeData = await fetchJson({
      url: `${safeDasOrigin}/das/v2/${encodedDgs}`,
      accept: dasAccept,
      resourceLabel: dgsLabel,
    });
    assertDasFilmNodeAccessible(nodeData, dgsNumber);
    filmNode = parseDasFilmNodeResponse(nodeData, dgsNumber);
  }
  const start = filmOptions.start ?? (currentImageNumber !== null ? Math.max(1, currentImageNumber - 1) : 1);
  const fetchCount =
    currentImageNumber !== null && filmOptions.start === undefined
      ? Math.max(filmOptions.limit, 3)
      : filmOptions.limit;
  const childrenData = await fetchJson({
    url: `${safeDasOrigin}/das/v2/${encodedDgs}/children?pos=${start - 1}&count=${fetchCount}`,
    accept: dasAccept,
    resourceLabel: dgsLabel,
  });
  const fetchedFrames = parseDasFilmChildrenResponse(childrenData, filmNode.dgs_number, env, {
    parentRestricted: filmNode.restricted,
  });
  assertDasFilmFramesAvailable({
    dgsNumber: filmNode.dgs_number,
    filmApid: filmNode.film_apid ?? filmApid,
    totalImages: filmNode.total_images,
    start,
    fetchedFrames,
    childrenData,
  });

  return assembleFilmResult({
    dgsNumber: filmNode.dgs_number,
    filmApid: filmNode.film_apid ?? filmApid,
    totalImages: filmNode.total_images,
    start,
    limit: filmOptions.limit,
    fetchedFrames,
    filmRestricted: filmNode.restricted,
    currentImageNumber,
    currentImageArk,
    prevImageArk,
    nextImageArk,
    waypointImageIndex,
    waypointImageCount,
    env,
    transport,
  });
}

export function buildRecordImageDirectDownloadUrl(
  webOrigin: string,
  apid: string | null,
  imageId: string
): string {
  const dasId = apid?.trim() || imageId;
  return `${webOrigin}/das/v2/${encodeURIComponent(dasId)}/dist.jpg?redirect=false`;
}

type DasAccessControlStatus =
  | { readonly state: 'restricted'; readonly reason: string }
  | { readonly state: 'unrestricted' }
  | { readonly state: 'unknown' };

function inspectAccessFlags(obj: Record<string, unknown>, label: string): DasAccessControlStatus {
  if (obj['authorized'] === false) {
    return {
      state: 'restricted',
      reason: `'${label}' is restricted by FamilySearch access controls (authorized=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['allowDownload'] === false) {
    return {
      state: 'restricted',
      reason: `'${label}' does not permit download under FamilySearch access controls (allowDownload=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['restricted'] === true && obj['authorized'] !== true) {
    return {
      state: 'restricted',
      reason: `'${label}' is restricted by FamilySearch rights or partner controls (restricted=true). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
    };
  }
  if (obj['authorized'] === true || obj['restricted'] === false) {
    return { state: 'unrestricted' };
  }
  return { state: 'unknown' };
}

function parseDasAccessControlStatus(payload: unknown, label: string): DasAccessControlStatus {
  const root = readRecord(payload);
  if (!root) {
    return { state: 'unknown' };
  }

  const rightsList: string[] = [];
  const collectRights = (value: unknown): void => {
    if (typeof value === 'string') {
      const cleaned = readNonEmptyString(value);
      if (cleaned) rightsList.push(cleaned);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        const cleaned = readNonEmptyString(item);
        if (cleaned) rightsList.push(cleaned);
      }
    }
  };
  collectRights(root['rights']);
  for (const desc of readRecordArray(root['sourceDescriptions'])) {
    collectRights(desc['rights']);
  }

  let sawUnrestricted = false;
  for (const rightsUri of rightsList) {
    if (!rightsUri.toLowerCase().includes('accesscontrol')) {
      continue;
    }
    let parsedRights: URL;
    try {
      parsedRights = new URL(rightsUri);
    } catch {
      continue;
    }
    const authorized = parsedRights.searchParams.get('authorized')?.toLowerCase();
    const allowDownload = parsedRights.searchParams.get('allowDownload')?.toLowerCase();
    const restricted = parsedRights.searchParams.get('restricted')?.toLowerCase();
    if (authorized === 'false') {
      return {
        state: 'restricted',
        reason: `'${label}' is restricted by FamilySearch access controls (authorized=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (allowDownload === 'false') {
      return {
        state: 'restricted',
        reason: `'${label}' does not permit download under FamilySearch access controls (allowDownload=false). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (restricted === 'true' && authorized !== 'true') {
      return {
        state: 'restricted',
        reason: `'${label}' is restricted by FamilySearch rights or partner controls (restricted=true). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      };
    }
    if (authorized === 'true' || restricted === 'false') {
      sawUnrestricted = true;
    }
  }

  const accessControl = readRecord(root['accessControl']);
  if (accessControl) {
    const acStatus = inspectAccessFlags(accessControl, label);
    if (acStatus.state === 'restricted') {
      return acStatus;
    }
    if (acStatus.state === 'unrestricted') {
      sawUnrestricted = true;
    }
  }

  const readPermissionField = (value: unknown): string | null => {
    const direct = readNonEmptyString(value);
    if (direct) {
      return direct;
    }
    if (Array.isArray(value)) {
      const joined = value
        .map((entry) => readNonEmptyString(entry))
        .filter((entry): entry is string => entry !== null)
        .join(':');
      return joined || null;
    }
    return null;
  };
  const rawPermission = readPermissionField(root['permission']) ?? readPermissionField(root['permissions']);
  if (rawPermission) {
    const permClassified = classifyDasPermissionString(rawPermission, label);
    if (permClassified) {
      return { state: 'restricted', reason: permClassified.message };
    }
    const permTokens = rawPermission
      .split(/[:,\s]+/)
      .map((token) => token.trim())
      .filter(Boolean);
    if (permTokens.some((token) => /^ThemisPrmAnyone$/i.test(token))) {
      sawUnrestricted = true;
    }
  }

  const directStatus = inspectAccessFlags(root, label);
  if (directStatus.state === 'restricted') {
    return directStatus;
  }
  if (directStatus.state === 'unrestricted' || sawUnrestricted) {
    return { state: 'unrestricted' };
  }

  return { state: 'unknown' };
}

function parseDasFrameRestricted(child: Record<string, unknown>, label: string): boolean | null {
  const status = parseDasAccessControlStatus(child, label);
  if (status.state === 'restricted') {
    return true;
  }
  return status.state === 'unrestricted' ? false : null;
}

export function extractAccessControlRestriction(payload: unknown, label: string): string | null {
  const status = parseDasAccessControlStatus(payload, label);
  return status.state === 'restricted' ? status.reason : null;
}

export interface DasErrorClassification {
  readonly errorCode: 'IMAGE_RESTRICTED' | 'NOT_FOUND' | 'IMAGE_UNAVAILABLE';
  readonly message: string;
  readonly hint: string;
  readonly status?: number | undefined;
}

const DAS_FORBIDDEN_TEXT_RE =
  /\b(?:forbidden|access\s+to\s+artifact\s+denied|access\s+denied|not\s+authorized|unauthorized|restricted)\b/i;
const DAS_NOT_FOUND_TEXT_RE = /\b(?:not\s+found|does\s+not\s+exist|no\s+such\s+artifact|retired|gone)\b/i;

function extractDgsNumberFromLabel(label: string): string | null {
  const match = /\b(?:dgs(?:\s+film)?[:\s]+)?(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i.exec(label);
  return match?.[1] ? normalizeDgsNumber(match[1]) : null;
}

export function buildDasFilmErrorHint(
  errorCode: 'IMAGE_RESTRICTED' | 'NOT_FOUND' | 'IMAGE_UNAVAILABLE',
  dgsOrLabel: string,
  detail?: string
): string {
  const dgs = extractDgsNumberFromLabel(dgsOrLabel);
  const dgsRef = dgs ?? dgsOrLabel;
  if (errorCode === 'IMAGE_RESTRICTED') {
    const mentionsAffiliateOrFhc = Boolean(detail && /ThemisPrmAffiliate|ThemisPrmFhlc/i.test(detail));
    const accessRequirement = mentionsAffiliateOrFhc
      ? 'This film requires a FamilySearch affiliate library or FamilySearch Center (ThemisPrmAffiliate/ThemisPrmFhlc).'
      : 'Catalog available_online: true only means the film is digitized; viewing raw DAS images requires a FamilySearch Center, affiliate library, or partner authorization.';
    return dgs
      ? `${accessRequirement} Search indexed transcripts with 'kinloom familysearch search --scope records --dgs ${dgs}' or open the viewer URL at an authorized location.`
      : `${accessRequirement} Open the viewer URL at an authorized location or search indexed transcripts by collection and name.`;
  }
  if (errorCode === 'NOT_FOUND') {
    if (detail && /exceeds total images/i.test(detail)) {
      return `Retry 'kinloom familysearch film ${dgsRef}' with a --start value within the reported total_images range.`;
    }
    if (DAS_APID_RE.test(dgsOrLabel.trim())) {
      const normalizedApid = dgsOrLabel.trim().toUpperCase();
      return `DAS APID '${normalizedApid}' was not found as a film node. Try 'kinloom familysearch download ${normalizedApid} --out <PATH>' or locate the DGS with 'kinloom familysearch catalog'.`;
    }
    return `Verify the DGS number with 'kinloom familysearch catalog --id <ID>' or check whether the reel is microfilm-only (available_online: false) and not digitized in DAS.`;
  }
  return dgs
    ? `DAS did not return browsable frames for DGS ${dgs}. Inspect 'kinloom familysearch catalog --id <ID>' for film rights and holdings, or search indexed records with 'kinloom familysearch search --scope records --dgs ${dgs}'.`
    : `DAS did not return browsable frames for '${dgsRef}'. Inspect 'kinloom familysearch catalog --id <ID>' for film rights and holdings.`;
}

function classifyDasPermissionString(rawPermission: string, label: string): DasErrorClassification | null {
  const tokens = rawPermission
    .split(/[:,\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const hasPublicGrant = tokens.some((token) => /^ThemisPrmAnyone$/i.test(token));
  if (hasPublicGrant) {
    return null;
  }
  const hasAffiliate = tokens.some((token) => /^ThemisPrmAffiliate$/i.test(token));
  const hasFhlc = tokens.some((token) => /^ThemisPrmFhlc$/i.test(token));
  const hasNoAccess = tokens.some((token) => /^(?:ThemisPrmNoAccess|CdsPrmNoAccess)$/i.test(token));
  if (hasAffiliate || hasFhlc || hasNoAccess) {
    const scopeText =
      hasAffiliate && hasFhlc
        ? 'a FamilySearch affiliate library or FamilySearch Center'
        : hasAffiliate
          ? 'a FamilySearch affiliate library'
          : hasFhlc
            ? 'a FamilySearch Center'
            : 'authorized FamilySearch or partner access';
    return {
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
      message: `'${label}' is restricted by FamilySearch DAS permissions (${rawPermission}). Viewing requires ${scopeText}.`,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, rawPermission),
    };
  }
  return null;
}

export function classifyDasErrorPayload(payload: unknown, label: string): DasErrorClassification | null {
  if (typeof payload === 'string') {
    return classifyDasPermissionString(payload, label);
  }
  const root = readRecord(payload);
  if (!root) {
    return null;
  }

  const restrictedReason = extractAccessControlRestriction(root, label);
  if (restrictedReason) {
    return {
      errorCode: 'IMAGE_RESTRICTED',
      message: restrictedReason,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, restrictedReason),
    };
  }

  const readPermissionField = (value: unknown): string | null => {
    const direct = readNonEmptyString(value);
    if (direct) {
      return direct;
    }
    if (Array.isArray(value)) {
      const joined = value
        .map((entry) => readNonEmptyString(entry))
        .filter((entry): entry is string => entry !== null)
        .join(':');
      return joined || null;
    }
    return null;
  };
  const rawPermission = readPermissionField(root['permission']) ?? readPermissionField(root['permissions']);
  if (rawPermission) {
    const permClassification = classifyDasPermissionString(rawPermission, label);
    if (permClassification) {
      return permClassification;
    }
  }

  const statusNum = readFiniteNumber(root['status'] ?? root['statusCode']);
  const errorName = readNonEmptyString(root['error'] ?? root['errorCode']);
  const errorMsg = readNonEmptyString(root['message'] ?? root['errorMessage'] ?? root['detail']);
  const combined = [errorName, errorMsg].filter(Boolean).join(': ');

  if (statusNum === 403 || (combined && DAS_FORBIDDEN_TEXT_RE.test(combined))) {
    return {
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
      message: `'${label}' is restricted by FamilySearch DAS (${combined || 'HTTP 403 Forbidden'}). Viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
      hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, combined),
    };
  }

  if (statusNum === 404 || statusNum === 410 || (combined && DAS_NOT_FOUND_TEXT_RE.test(combined))) {
    const code = statusNum === 410 ? 410 : 404;
    return {
      errorCode: 'NOT_FOUND',
      status: code,
      message: `'${label}' was not found or is not digitized online in FamilySearch DAS (${combined || `HTTP ${code}`}).`,
      hint: buildDasFilmErrorHint('NOT_FOUND', label, combined),
    };
  }

  if (errorName || (statusNum !== null && statusNum >= 400)) {
    const statusSuffix = statusNum !== null ? ` (status ${statusNum})` : '';
    const detailSuffix = combined ? `: ${combined}` : '';
    return {
      errorCode: 'IMAGE_UNAVAILABLE',
      ...(statusNum !== null ? { status: statusNum } : {}),
      message: `FamilySearch DAS returned an error for '${label}'${statusSuffix}${detailSuffix}.`,
      hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', label, combined),
    };
  }

  return null;
}

export function assertDasFilmNodeAccessible(nodeData: unknown, dgsNumber: string): void {
  const label = `DGS film ${dgsNumber}`;
  const classified = classifyDasErrorPayload(nodeData, label);
  if (classified) {
    throw new FamilySearchError(classified.errorCode, classified.message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: classified.hint,
      ...(classified.status !== undefined ? { status: classified.status } : {}),
    });
  }
  const root = readRecord(nodeData);
  if (!root || Object.keys(root).length === 0) {
    throw new FamilySearchError(
      'IMAGE_UNAVAILABLE',
      `DGS film '${dgsNumber}' returned an empty DAS manifest (0 digitized frames); the reel may be undigitized, unavailable online, or restricted to a FamilySearch Center or affiliate library.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', dgsNumber),
      }
    );
  }
}

export function assertDasFilmFramesAvailable(options: {
  readonly dgsNumber: string | null;
  readonly filmApid?: string | null | undefined;
  readonly totalImages: number;
  readonly start: number;
  readonly fetchedFrames: readonly FsFilmFrame[];
  readonly childrenData: unknown;
}): void {
  const ref = options.dgsNumber ?? options.filmApid ?? '(unknown)';
  const label = options.dgsNumber ? `DGS film ${options.dgsNumber}` : `DAS film ${ref}`;
  const targetDesc = options.dgsNumber ? `DGS film '${options.dgsNumber}'` : `DAS film '${ref}'`;
  const classified = classifyDasErrorPayload(options.childrenData, label);
  if (classified) {
    throw new FamilySearchError(classified.errorCode, classified.message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: classified.hint,
      ...(classified.status !== undefined ? { status: classified.status } : {}),
    });
  }
  if (options.fetchedFrames.length > 0) {
    return;
  }
  if (options.totalImages > 0 && options.start > options.totalImages) {
    const message = `Requested start image ${options.start} exceeds total images (${options.totalImages}) for ${targetDesc}.`;
    throw new FamilySearchError('NOT_FOUND', message, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: buildDasFilmErrorHint('NOT_FOUND', ref, message),
    });
  }
  if (options.totalImages > 0) {
    throw new FamilySearchError(
      'IMAGE_UNAVAILABLE',
      `${targetDesc} reported ${options.totalImages} image(s) in DAS metadata but returned 0 frames starting at image ${options.start}; frames are unavailable online or restricted to a FamilySearch Center or affiliate library.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', ref),
      }
    );
  }
  throw new FamilySearchError(
    'IMAGE_UNAVAILABLE',
    `${targetDesc} returned 0 digitized frames from FamilySearch DAS; the reel may be undigitized, unavailable online, or restricted to a FamilySearch Center or affiliate library.`,
    {
      exitCode: 1,
      requiresInteractiveHuman: false,
      hint: buildDasFilmErrorHint('IMAGE_UNAVAILABLE', ref),
    }
  );
}

export function resolveRecordImageDownload(payload: unknown, ark: string): RecordImageResolution {
  const root = readRecord(payload);
  if (!root) {
    return {
      status: 'unavailable',
      reason: `No image metadata payload returned for '${ark}'.`,
    };
  }

  const restrictedReason = extractAccessControlRestriction(root, ark);
  if (restrictedReason) {
    return {
      status: 'restricted',
      reason: restrictedReason,
    };
  }

  let candidateDistUrl: string | null = null;
  const linksMap = readRecord(root['links']);
  if (linksMap) {
    candidateDistUrl =
      readLinkHref(linksMap, 'image-stream-image-dist') ??
      readLinkHref(linksMap, 'stream-image-dist') ??
      readLinkHref(linksMap, 'image-dist');
  }
  if (!candidateDistUrl) {
    for (const linkItem of readRecordArray(root['link'])) {
      const rel = (readNonEmptyString(linkItem['rel']) ?? '').toLowerCase();
      const href = readNonEmptyString(linkItem['href']);
      if (
        href &&
        (rel === 'stream-image-dist' ||
          rel === 'image-stream-image-dist' ||
          rel === 'image-dist' ||
          /\/dist\.jpg(?:[?#]|$)/i.test(href))
      ) {
        candidateDistUrl = href;
        break;
      }
    }
  }

  if (!candidateDistUrl) {
    return {
      status: 'unavailable',
      reason: `No downloadable image stream (dist.jpg) is exposed for '${ark}'. The scan may be partner-restricted or unavailable for direct download.`,
    };
  }

  const safeDistUrl = assertAllowedFamilySearchUrl(candidateDistUrl).toString();
  const apidFromRoot = readNonEmptyString(root['apid']);
  const apidFromUrl = /\/das\/v2\/([^/?#]+)\/dist\.jpg(?:[?#]|$)/i.exec(safeDistUrl)?.[1] ?? null;
  return {
    status: 'available',
    apid: apidFromRoot ?? apidFromUrl,
    distUrl: safeDistUrl,
  };
}

export const FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES = 3;
export const FAMILYSEARCH_RATE_LIMIT_BASE_DELAY_MS = 500;
export const FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS = 15_000;

export function computeRateLimitDelayMs(options: {
  readonly retryIndex: number;
  readonly retryAfterHeader?: string | null | undefined;
  readonly nowMs: number;
  readonly random?: (() => number) | undefined;
  readonly baseDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
}): number {
  const maxDelayMs = Math.max(0, options.maxDelayMs ?? FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS);
  const retryAfter = parseRetryAfterMs(options.retryAfterHeader ?? null, options.nowMs, maxDelayMs);
  if (retryAfter !== undefined) {
    return Math.max(0, Math.min(maxDelayMs, retryAfter));
  }
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? FAMILYSEARCH_RATE_LIMIT_BASE_DELAY_MS);
  const retryIndex = Math.max(0, Math.floor(options.retryIndex));
  const rawExp = Math.min(maxDelayMs, baseDelayMs * 2 ** retryIndex);
  const rawRand = options.random ? options.random() : Math.random();
  const clampedRand = Number.isFinite(rawRand) ? Math.min(1, Math.max(0, rawRand)) : 0.5;
  return Math.max(0, Math.min(maxDelayMs, Math.round(rawExp * (0.5 + 0.5 * clampedRand))));
}

const DOWNLOAD_MIME_EXTENSIONS: Readonly<
  Record<string, { readonly canonical: string; readonly accepted: readonly string[] }>
> = {
  'application/pdf': { canonical: '.pdf', accepted: ['.pdf'] },
  'image/jpeg': { canonical: '.jpg', accepted: ['.jpg', '.jpeg'] },
  'image/jpg': { canonical: '.jpg', accepted: ['.jpg', '.jpeg'] },
  'image/png': { canonical: '.png', accepted: ['.png'] },
  'image/gif': { canonical: '.gif', accepted: ['.gif'] },
  'image/webp': { canonical: '.webp', accepted: ['.webp'] },
  'image/tiff': { canonical: '.tif', accepted: ['.tif', '.tiff'] },
  'image/bmp': { canonical: '.bmp', accepted: ['.bmp'] },
  'image/svg+xml': { canonical: '.svg', accepted: ['.svg'] },
  'audio/mpeg': { canonical: '.mp3', accepted: ['.mp3'] },
  'audio/wav': { canonical: '.wav', accepted: ['.wav'] },
  'audio/x-wav': { canonical: '.wav', accepted: ['.wav'] },
  'audio/wave': { canonical: '.wav', accepted: ['.wav'] },
  'audio/mp4': { canonical: '.m4a', accepted: ['.m4a', '.mp4'] },
  'audio/x-m4a': { canonical: '.m4a', accepted: ['.m4a', '.mp4'] },
  'audio/ogg': { canonical: '.ogg', accepted: ['.ogg'] },
  'video/mp4': { canonical: '.mp4', accepted: ['.mp4'] },
  'video/webm': { canonical: '.webm', accepted: ['.webm'] },
  'text/plain': { canonical: '.txt', accepted: ['.txt'] },
  'text/html': { canonical: '.html', accepted: ['.html', '.htm'] },
  'application/json': { canonical: '.json', accepted: ['.json'] },
  'application/zip': { canonical: '.zip', accepted: ['.zip'] },
};

function extractLowercaseFileExtension(filePath: string): string {
  const trimmed = filePath.trim();
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const baseName = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === baseName.length - 1) {
    return '';
  }
  return baseName.slice(lastDot).toLowerCase();
}

export interface FsDownloadExtensionCheck {
  readonly extension_mismatch: boolean;
  readonly suggested_extension: string | null;
}

function sanitizeDownloadFilenameToken(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'item';
}

export function inferDownloadExtension(contentType: string): string {
  const normalizedMime = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  const spec = Object.hasOwn(DOWNLOAD_MIME_EXTENSIONS, normalizedMime)
    ? DOWNLOAD_MIME_EXTENSIONS[normalizedMime]
    : undefined;
  return spec?.canonical ?? '.bin';
}

export function buildDownloadOutputFilename(options: {
  readonly parsedTarget: ParsedMemoryDownloadTarget;
  readonly resolvedIdentity: DasFrameIdentity;
  readonly ark: string | null;
  readonly contentType: string;
  readonly urlHash?: string | undefined;
  readonly usedNames?: Set<string> | undefined;
}): string {
  const ext = inferDownloadExtension(options.contentType);
  let stem: string;
  const target = options.parsedTarget;
  switch (target.kind) {
    case 'das_frame_locator': {
      const dgs = options.resolvedIdentity.dgs_number ?? target.dgsNumber;
      const imageNum =
        options.resolvedIdentity.image_number ??
        extractDasFrameIdentityFromName(target.frameName).image_number;
      stem =
        imageNum !== null
          ? `dgs-${dgs}-img-${String(imageNum).padStart(4, '0')}`
          : `dgs-${dgs}-${sanitizeDownloadFilenameToken(target.frameName)}`;
      break;
    }
    case 'record_image_ark':
    case 'memory_ark': {
      const rawArk = options.ark ?? target.ark;
      const arkId = rawArk.replace(/^ark:\/61903\//i, '');
      stem = `ark-${sanitizeDownloadFilenameToken(arkId)}`;
      break;
    }
    case 'memory_id': {
      stem = `memory-${sanitizeDownloadFilenameToken(target.memoryId)}`;
      break;
    }
    case 'das_apid': {
      if (options.resolvedIdentity.dgs_number && options.resolvedIdentity.image_number !== null) {
        stem = `dgs-${options.resolvedIdentity.dgs_number}-img-${String(options.resolvedIdentity.image_number).padStart(4, '0')}`;
      } else {
        stem = `apid-${sanitizeDownloadFilenameToken(target.apid)}`;
      }
      break;
    }
    case 'artifact_url': {
      stem = `artifact-${sanitizeDownloadFilenameToken(options.urlHash ?? target.url)}`;
      break;
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }

  const used = options.usedNames;
  let candidate = `${stem}${ext}`;
  if (!used) {
    return candidate;
  }
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}${ext}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function checkDownloadExtensionMismatch(
  contentType: string,
  outputPath: string
): FsDownloadExtensionCheck {
  const normalizedMime = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  const spec = Object.hasOwn(DOWNLOAD_MIME_EXTENSIONS, normalizedMime)
    ? DOWNLOAD_MIME_EXTENSIONS[normalizedMime]
    : undefined;
  if (!spec) {
    return { extension_mismatch: false, suggested_extension: null };
  }
  const actualExt = extractLowercaseFileExtension(outputPath);
  if (actualExt && spec.accepted.includes(actualExt)) {
    return { extension_mismatch: false, suggested_extension: null };
  }
  return { extension_mismatch: true, suggested_extension: spec.canonical };
}

export function assertValidBinaryDownloadResponse(res: {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}): void {
  if (res.status === 204) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch returned HTTP 204 (no content) for ${res.url}; no binary media is available.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: 204 }
    );
  }
  if (res.status === 429) {
    throw new FamilySearchError(
      'RATE_LIMITED',
      `FamilySearch rate limited download request (HTTP 429) for ${res.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
    );
  }
  if (res.status === 404) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch resource not found (HTTP 404): ${res.url}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: 404,
    });
  }
  if (res.status === 410) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch resource is retired or gone (HTTP 410): ${res.url}`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        status: 410,
      }
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Download failed with HTTP ${res.status} for ${res.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  if (res.bytes.length === 0) {
    throw new FamilySearchError('TRANSPORT_ERROR', `Download returned an empty 0-byte body for ${res.url}.`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: res.status,
    });
  }
  const mediaType = (res.contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (
    mediaType === 'text/html' ||
    mediaType === 'application/xhtml+xml' ||
    looksLikeHtmlErrorPage(res.bytes)
  ) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected media bytes from ${res.url}, but received an HTML page (${res.contentType}).`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  if (mediaType === 'application/json' || mediaType.endsWith('+json')) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected binary media from ${res.url}, but received JSON (${res.contentType}).`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
}

export function detectFamilySearchChallenge(html: string, headers?: Headers): boolean {
  if (headers) {
    if ((headers.get('cf-mitigated') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
    if ((headers.get('x-amzn-waf-action') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
  }
  if (detectBotChallengeHtml(html)) {
    return true;
  }
  const sample = html.slice(0, 8192).toLowerCase();
  return (
    sample.includes('pardon our interruption') ||
    sample.includes('visid_incap') ||
    sample.includes('_incapsula_resource') ||
    sample.includes('incap_ses')
  );
}

export function detectFamilySearchLoginRedirect(url: string, html?: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (IDENT_HOSTS.has(host)) {
      return true;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.startsWith('/auth/') || lowerPath.startsWith('/cis-web/oauth2/')) {
      return true;
    }
  } catch {
    // Non-URL input falls through to HTML inspection.
  }

  if (html) {
    const sample = html.slice(0, 8192).toLowerCase();
    if (
      sample.includes('ident.familysearch.org/cis-web/oauth2') ||
      (sample.includes('<title>sign in') && sample.includes('familysearch'))
    ) {
      return true;
    }
  }
  return false;
}

export function buildPersonWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/details/${encodeURIComponent(pid)}`;
}

export function buildSourcesWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/sources/${encodeURIComponent(pid)}`;
}

export function buildAncestryWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/pedigree/landscape/${encodeURIComponent(pid)}`;
}

export function buildMemoriesWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/memories/${encodeURIComponent(pid)}`;
}

function escapeGedcomXTerm(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').trim();
}

export function parseYearOrRange(raw: string): { readonly from: string; readonly to: string } | null {
  const trimmed = raw.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return { from: trimmed, to: trimmed };
  }
  const rangeMatch = /^(\d{4})\s*-\s*(\d{4})$/.exec(trimmed);
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const start = Number.parseInt(rangeMatch[1], 10);
    const end = Number.parseInt(rangeMatch[2], 10);
    if (start <= end) {
      return { from: rangeMatch[1], to: rangeMatch[2] };
    }
  }
  return null;
}

export function splitCombinedName(raw: string): {
  readonly given?: string | undefined;
  readonly surname?: string | undefined;
} {
  const cleaned = collapseWhitespace(raw);
  if (!cleaned) {
    return {};
  }
  const tokens = cleaned.split(' ');
  if (tokens.length === 1) {
    return { surname: tokens[0] };
  }
  const surname = tokens.at(-1);
  const given = tokens.slice(0, -1).join(' ');
  return { given, surname };
}

function resolveEffectiveSearchFields(params: FsSearchParams): {
  readonly given?: string | undefined;
  readonly surname?: string | undefined;
  readonly residualQuery?: string | undefined;
} {
  let given = params.given?.trim() || undefined;
  let surname = params.surname?.trim() || undefined;
  let residualQuery: string | undefined;

  if (params.name?.trim()) {
    const split = splitCombinedName(params.name);
    given ??= split.given;
    surname ??= split.surname;
  }

  if (params.query?.trim()) {
    if (!given && !surname) {
      const split = splitCombinedName(params.query);
      given = split.given;
      surname = split.surname;
    } else {
      residualQuery = params.query.trim();
    }
  }

  return { given, surname, residualQuery };
}

function setSearchFilterParam(
  qs: URLSearchParams,
  key: string,
  value: string | undefined,
  exact?: boolean,
  require?: boolean
): void {
  const trimmed = value?.trim();
  if (!trimmed) {
    return;
  }
  qs.set(key, trimmed);
  if (exact) {
    qs.set(`${key}.exact`, 'on');
  }
  if (require) {
    qs.set(`${key}.require`, 'on');
  }
}

function appendYearRangeParams(
  qs: URLSearchParams,
  prefix: string,
  rawYear: string | undefined,
  exact?: boolean,
  require?: boolean
): void {
  const trimmed = rawYear?.trim();
  if (!trimmed) {
    return;
  }
  const range = parseYearOrRange(trimmed);
  if (range) {
    qs.set(`${prefix}.from`, range.from);
    qs.set(`${prefix}.to`, range.to);
    if (exact) {
      qs.set(`${prefix}.exact`, 'on');
    }
    if (require) {
      qs.set(`${prefix}.require`, 'on');
    }
  }
}

function hasParentSearchFilter(params: FsSearchParams): boolean {
  return Boolean(
    params.fatherGiven?.trim() ||
      params.fatherSurname?.trim() ||
      params.motherGiven?.trim() ||
      params.motherSurname?.trim()
  );
}

function hasRelativeSearchFilter(params: FsSearchParams): boolean {
  return Boolean(hasParentSearchFilter(params) || params.spouseGiven?.trim() || params.spouseSurname?.trim());
}

function shouldDowngradeNumidentParentExact(
  params: FsSearchParams,
  collectionId: string | undefined
): boolean {
  return (
    params.scope === 'records' &&
    collectionId === NUMIDENT_COLLECTION_ID &&
    Boolean(params.exact || params.exactRelatives) &&
    hasParentSearchFilter(params)
  );
}

const BROAD_RECORDS_HINT_THRESHOLD = 100;

function buildBroadEventYearRelativesHint(params: FsSearchParams, total: number): string | undefined {
  if (
    params.scope === 'records' &&
    params.eventYear?.trim() &&
    hasRelativeSearchFilter(params) &&
    !params.exact &&
    !params.exactYear &&
    total > BROAD_RECORDS_HINT_THRESHOLD
  ) {
    return 'Broad records result set (>100 hits) with --event-year and relative filters without --exact-year; FamilySearch can rank cross-century matches unless --exact-year is passed. Retry with --exact-year (and optionally --exact-relatives) to tighten results.';
  }
  return undefined;
}

function buildBroadPlaceHint(params: FsSearchParams, total: number): string | undefined {
  if (
    params.scope === 'records' &&
    resolveAnyPlace(params) &&
    !params.exact &&
    !params.exactPlace &&
    total > BROAD_RECORDS_HINT_THRESHOLD
  ) {
    return 'Broad records result set (>100 hits) with --place without --exact-place; FamilySearch can return cross-region matches unless --exact-place is passed. Retry with --exact-place (or narrow with --collection <ID>) to restrict results to that locality.';
  }
  return undefined;
}

function buildRecordsSearchHint(params: FsSearchParams, total: number): string | undefined {
  return buildBroadEventYearRelativesHint(params, total) ?? buildBroadPlaceHint(params, total);
}

function collectSearchWarnings(params: FsSearchParams, total?: number): readonly string[] {
  const filmFilters = resolveSearchFilmFilters(params);
  const warnings = [...filmFilters.warnings];
  const collectionId = validateCollectionId(params.collection);
  if (shouldDowngradeNumidentParentExact(params, collectionId)) {
    warnings.push(
      'Collection 5000016 (NUMIDENT) indexes parents without gender, so q.father*.exact=on and q.mother*.exact=on return 0 hits on hr/v2/personas. Applied .require=on on parent name filters instead; verify mother vs father roles client-side.'
    );
  }
  if (
    params.scope === 'records' &&
    filmFilters.filmNumber &&
    hasRelativeSearchFilter(params) &&
    !params.exact &&
    !params.exactRelatives
  ) {
    warnings.push(
      'FamilySearch ranks rather than hard-filters relative names on a DGS or film reel unless --exact-relatives is passed; add --exact-relatives to require matching parent or spouse names.'
    );
  }
  if (total !== undefined) {
    const broadHint = buildRecordsSearchHint(params, total);
    if (broadHint) {
      warnings.push(broadHint);
    }
  }
  return warnings;
}

export function isPlausiblePersonalNameQuery(raw: string): boolean {
  const cleaned = collapseWhitespace(raw);
  if (!cleaned || PLAUSIBLE_NAME_DISALLOWED_RE.test(cleaned)) {
    return false;
  }
  if (!/\p{L}/u.test(cleaned)) {
    return false;
  }
  const tokens = cleaned.split(' ');
  return tokens.length >= 1 && tokens.length <= 5;
}

const SEARCH_RECORD_TYPE_ALIASES: Readonly<Record<string, FamilySearchRecordType>> = {
  '0': 'Birth',
  birth: 'Birth',
  births: 'Birth',
  birthregistration: 'Birth',
  baptism: 'Birth',
  christening: 'Birth',
  '1': 'Marriage',
  marriage: 'Marriage',
  marriages: 'Marriage',
  marriageregistration: 'Marriage',
  marriagebanns: 'Marriage',
  marriagelicense: 'Marriage',
  marriagecontract: 'Marriage',
  marriagenotice: 'Marriage',
  divorce: 'Marriage',
  '2': 'Death',
  death: 'Death',
  deaths: 'Death',
  deathregistration: 'Death',
  burial: 'Death',
  cremation: 'Death',
  obituary: 'Death',
  obituaries: 'Death',
  '3': 'Census',
  census: 'Census',
  residence: 'Census',
  '4': 'Migration',
  migration: 'Migration',
  immigration: 'Migration',
  emigration: 'Migration',
  naturalization: 'Migration',
  passenger: 'Migration',
  arrival: 'Migration',
  departure: 'Migration',
  passportapplication: 'Migration',
  bordercrossing: 'Migration',
  '5': 'Military',
  military: 'Military',
  militarydraftregistration: 'Military',
  militaryinduction: 'Military',
  militaryservice: 'Military',
  militarydischarge: 'Military',
  militaryaward: 'Military',
  draftregistration: 'Military',
  draft: 'Military',
  pension: 'Military',
  '6': 'Probate',
  probate: 'Probate',
  will: 'Probate',
  wills: 'Probate',
  '7': 'Other',
  other: 'Other',
  land: 'Other',
  tax: 'Other',
  vital: 'Other',
};

export function normalizeSearchEventType(raw: string | undefined): FamilySearchRecordType | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const lookupKey = trimmed.toLowerCase().replace(/[\s_-]+/g, '');
  const normalized = SEARCH_RECORD_TYPE_ALIASES[lookupKey];
  if (!normalized) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid --event-type value '${raw}'. Valid FamilySearch record types: ${FAMILYSEARCH_RECORD_TYPES.join(', ')} (or numeric codes 0-7).`,
      { exitCode: 2 }
    );
  }
  return normalized;
}

function resolveEventYearFieldPrefix(
  eventType: FamilySearchRecordType | undefined,
  birthYear: string | undefined,
  deathYear: string | undefined
):
  | 'anyDate'
  | 'birthLikeDate'
  | 'marriageLikeDate'
  | 'deathLikeDate'
  | 'residenceLikeDate'
  | 'otherLikeDate' {
  if (eventType === 'Census') {
    return 'residenceLikeDate';
  }
  if (eventType === 'Marriage') {
    return 'marriageLikeDate';
  }
  if (eventType === 'Migration' || eventType === 'Military') {
    return 'otherLikeDate';
  }
  if (eventType === 'Birth' && !birthYear?.trim()) {
    return 'birthLikeDate';
  }
  if (eventType === 'Death' && !deathYear?.trim()) {
    return 'deathLikeDate';
  }
  return 'anyDate';
}

function resolveEventPlaceFieldPrefix(
  eventType: FamilySearchRecordType | undefined,
  residencePlace: string | undefined,
  birthPlace: string | undefined,
  deathPlace: string | undefined
): 'anyPlace' | 'birthLikePlace' | 'marriageLikePlace' | 'deathLikePlace' | 'residenceLikePlace' {
  if (eventType === 'Census' && !residencePlace?.trim()) {
    return 'residenceLikePlace';
  }
  if (eventType === 'Marriage') {
    return 'marriageLikePlace';
  }
  if (eventType === 'Birth' && !birthPlace?.trim()) {
    return 'birthLikePlace';
  }
  if (eventType === 'Death' && !deathPlace?.trim()) {
    return 'deathLikePlace';
  }
  return 'anyPlace';
}

export function assertValidRecordsSearchParams(params: FsSearchParams): void {
  const normalizedEventType = normalizeSearchEventType(params.eventType);
  if (params.scope !== 'records') {
    if (normalizedEventType) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        "Option '--event-type' is only supported on '--scope records' (historical records search).",
        { exitCode: 2 }
      );
    }
    return;
  }
  resolveSearchFilmFilters(params);
  const trimmedQuery = params.query?.trim();
  if (!trimmedQuery) {
    return;
  }
  const hasStructuredName = Boolean(params.given?.trim() || params.surname?.trim() || params.name?.trim());
  if (hasStructuredName) {
    throw new FamilySearchError('INVALID_ARGUMENT', RECORDS_QUERY_UNSUPPORTED_MSG, { exitCode: 2 });
  }
  if (!isPlausiblePersonalNameQuery(trimmedQuery)) {
    throw new FamilySearchError('INVALID_ARGUMENT', RECORDS_QUERY_NOT_NAME_MSG, { exitCode: 2 });
  }
}

function resolveAnyPlace(params: FsSearchParams): string | undefined {
  return params.place?.trim() || params.eventPlace?.trim() || undefined;
}

export function validateCollectionId(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!NUMERIC_COLLECTION_ID_RE.test(trimmed)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid --collection value '${raw}'. Expected a numeric FamilySearch collection ID (for example, 2215693).`,
      { exitCode: 2 }
    );
  }
  return trimmed;
}

export function extractSourceMemoryId(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'familysearch.org' && !host.endsWith('.familysearch.org')) {
      return null;
    }
    const match = SOURCE_MEMORY_URL_PATH_RE.exec(parsed.pathname);
    return match?.[1] ?? null;
  }
  if (trimmed.startsWith('/')) {
    const qIdx = trimmed.search(/[?#]/);
    const pathname = qIdx === -1 ? trimmed : trimmed.slice(0, qIdx);
    const match = SOURCE_MEMORY_URL_PATH_RE.exec(pathname);
    return match?.[1] ?? null;
  }
  return null;
}

const SEARCH_DGS_RE = /^(?:dgs:)?(?:(\d{1,12})|(\d{5,12})(?:_[A-Za-z0-9-]+)+)$/i;
const CATALOG_FHL_FILM_RE = /^(?:(?:film|fhl):)?(\d{1,12})$/i;

export interface ResolvedSearchFilmFilters {
  readonly filmNumber?: string | undefined;
  readonly requireFilm: boolean;
  readonly warnings: readonly string[];
}

export function normalizeSearchDgs(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const match = SEARCH_DGS_RE.exec(trimmed);
  const digits = match?.[1] ?? match?.[2];
  if (!digits) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid --dgs value '${raw}'. Expected a numeric digital film (DGS) number (for example, 001122334, dgs:001122334, or 001122334_002_M9SC-D2K).`,
      { exitCode: 2 }
    );
  }
  return normalizeDgsNumber(digits);
}

export function normalizeCatalogFilmNumber(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const fhlMatch = CATALOG_FHL_FILM_RE.exec(trimmed);
  if (fhlMatch?.[1]) {
    return fhlMatch[1];
  }
  const dgsMatch = SEARCH_DGS_RE.exec(trimmed);
  const dgsDigits = dgsMatch?.[1] ?? dgsMatch?.[2];
  if (dgsDigits) {
    return normalizeDgsNumber(dgsDigits);
  }
  throw new FamilySearchError(
    'INVALID_ARGUMENT',
    `Invalid --film-number value '${raw}'. Expected a numeric FHL microfilm number or DGS number (for example, 803226 or 005165796).`,
    { exitCode: 2 }
  );
}

export function resolveCatalogFilmNumbers(
  params: Pick<FsCatalogParams, 'filmNumber' | 'dgs'>
): readonly string[] {
  const filmNumber = normalizeCatalogFilmNumber(params.filmNumber);
  const dgs = normalizeSearchDgs(params.dgs);
  if (filmNumber && dgs) {
    if (filmNumber === dgs || normalizeDgsNumber(filmNumber) === dgs) {
      return [dgs];
    }
    return [filmNumber, dgs];
  }
  const single = filmNumber ?? dgs;
  return single ? [single] : [];
}

export function resolveSearchFilmFilters(
  params: Pick<FsSearchParams, 'filmNumber' | 'dgs'>
): ResolvedSearchFilmFilters {
  const rawFilmTrimmed = params.filmNumber?.trim() || undefined;
  const rawFilmCompound = rawFilmTrimmed ? COMPOUND_DGS_SUFFIX_RE.exec(rawFilmTrimmed) : null;
  const rawFilm = rawFilmCompound?.[1] ? normalizeDgsNumber(rawFilmCompound[1]) : rawFilmTrimmed;
  const normalizedDgs = normalizeSearchDgs(params.dgs);

  if (rawFilm && normalizedDgs) {
    const rawFilmNormalized = normalizeDgsNumber(rawFilm);
    const sameFilm =
      rawFilm === normalizedDgs ||
      (/^\d{9,12}$/.test(rawFilmNormalized) && rawFilmNormalized === normalizedDgs);
    if (!sameFilm) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Conflicting film filters: --film-number ('${rawFilm}') and --dgs ('${normalizedDgs}') both map to q.filmNumber on FamilySearch hr/v2/personas, which accepts only one film number per query.`,
        { exitCode: 2 }
      );
    }
    return {
      filmNumber: normalizedDgs,
      requireFilm: true,
      warnings: [],
    };
  }

  const effectiveFilm = normalizedDgs ?? rawFilm;
  return {
    filmNumber: effectiveFilm,
    requireFilm: effectiveFilm !== undefined,
    warnings: [],
  };
}

export function buildSearchQueryParams(params: FsSearchParams): URLSearchParams {
  assertValidRecordsSearchParams(params);
  const collectionId = validateCollectionId(params.collection);
  const filmFilters = resolveSearchFilmFilters(params);
  const eventType = normalizeSearchEventType(params.eventType);
  const qs = new URLSearchParams();
  const { given, surname } = resolveEffectiveSearchFields(params);
  const anyPlace = resolveAnyPlace(params);
  const isRecords = params.scope === 'records';
  const eventYearField = isRecords
    ? resolveEventYearFieldPrefix(eventType, params.birthYear, params.deathYear)
    : 'anyDate';
  const eventPlaceField = isRecords
    ? resolveEventPlaceFieldPrefix(eventType, params.residencePlace, params.birthPlace, params.deathPlace)
    : 'anyPlace';

  const surnameExact = Boolean(params.exact || params.exactSurname);
  const yearExact = Boolean(params.exact || params.exactYear);
  const placeExact = Boolean(params.exact || params.exactPlace);
  const relativesExact = Boolean(params.exact || params.exactRelatives);
  const downgradeNumidentParentExact = shouldDowngradeNumidentParentExact(params, collectionId);
  const parentExact = relativesExact && !downgradeNumidentParentExact;
  const parentRequire = downgradeNumidentParentExact;

  setSearchFilterParam(qs, 'q.givenName', given, params.exact);
  setSearchFilterParam(qs, 'q.surname', surname, surnameExact);
  setSearchFilterParam(qs, `q.${eventPlaceField}`, anyPlace, placeExact, isRecords);
  appendYearRangeParams(qs, `q.${eventYearField}`, params.eventYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.residenceLikePlace', params.residencePlace, placeExact);
  setSearchFilterParam(qs, 'q.birthLikePlace', params.birthPlace, placeExact);
  appendYearRangeParams(qs, 'q.birthLikeDate', params.birthYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.deathLikePlace', params.deathPlace, placeExact);
  appendYearRangeParams(qs, 'q.deathLikeDate', params.deathYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.fatherGivenName', params.fatherGiven, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.fatherSurname', params.fatherSurname, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.motherGivenName', params.motherGiven, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.motherSurname', params.motherSurname, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.spouseGivenName', params.spouseGiven, relativesExact);
  setSearchFilterParam(qs, 'q.spouseSurname', params.spouseSurname, relativesExact);
  if (isRecords && eventType) qs.set('f.recordType', eventType);
  if (collectionId) qs.set('q.collectionId', collectionId);
  if (filmFilters.filmNumber) {
    qs.set('q.filmNumber', filmFilters.filmNumber);
    if (isRecords && filmFilters.requireFilm) {
      qs.set('q.filmNumber.require', 'on');
    }
  }
  if (params.country?.trim()) qs.set('f.recordCountry', params.country.trim());
  if (params.exact || params.exactSurname || params.exactYear || params.exactPlace || params.exactRelatives) {
    qs.set('m.queryRequireDefault', 'on');
  }
  qs.set('count', String(params.limit));
  if (params.offset !== undefined && params.offset > 0) {
    qs.set('offset', String(params.offset));
  }
  return qs;
}

function appendGedcomXYearClauses(clauses: string[], prefix: string, rawYear: string | undefined): void {
  const trimmed = rawYear?.trim();
  if (!trimmed) {
    return;
  }
  const range = parseYearOrRange(trimmed);
  clauses.push(`${prefix}.from:+${range ? range.from : trimmed}`);
  clauses.push(`${prefix}.to:+${range ? range.to : trimmed}`);
}

export function buildGedcomXSearchQuery(params: FsSearchParams): string {
  const collectionId = validateCollectionId(params.collection);
  const filmFilters = resolveSearchFilmFilters(params);
  const eventType = normalizeSearchEventType(params.eventType);
  const isRecords = params.scope === 'records';
  const eventYearField = isRecords
    ? resolveEventYearFieldPrefix(eventType, params.birthYear, params.deathYear)
    : 'anyDate';
  const eventPlaceField = isRecords
    ? resolveEventPlaceFieldPrefix(eventType, params.residencePlace, params.birthPlace, params.deathPlace)
    : 'anyPlace';
  const clauses: string[] = [];
  const { given, surname, residualQuery } = resolveEffectiveSearchFields(params);
  const anyPlace = resolveAnyPlace(params);
  if (given) {
    clauses.push(`givenName:"${escapeGedcomXTerm(given)}"`);
  }
  if (surname) {
    clauses.push(`surname:"${escapeGedcomXTerm(surname)}"`);
  }
  if (anyPlace) {
    clauses.push(`${eventPlaceField}:"${escapeGedcomXTerm(anyPlace)}"`);
  }
  if (isRecords && eventType) {
    clauses.push(`recordType:"${eventType}"`);
  }
  appendGedcomXYearClauses(clauses, eventYearField, params.eventYear);
  if (params.residencePlace?.trim()) {
    clauses.push(`residenceLikePlace:"${escapeGedcomXTerm(params.residencePlace)}"`);
  }
  if (params.birthPlace?.trim()) {
    clauses.push(`birthLikePlace:"${escapeGedcomXTerm(params.birthPlace)}"`);
  }
  appendGedcomXYearClauses(clauses, 'birthLikeDate', params.birthYear);
  if (params.deathPlace?.trim()) {
    clauses.push(`deathLikePlace:"${escapeGedcomXTerm(params.deathPlace)}"`);
  }
  appendGedcomXYearClauses(clauses, 'deathLikeDate', params.deathYear);
  if (params.fatherGiven?.trim()) {
    clauses.push(`fatherGivenName:"${escapeGedcomXTerm(params.fatherGiven)}"`);
  }
  if (params.fatherSurname?.trim()) {
    clauses.push(`fatherSurname:"${escapeGedcomXTerm(params.fatherSurname)}"`);
  }
  if (params.motherGiven?.trim()) {
    clauses.push(`motherGivenName:"${escapeGedcomXTerm(params.motherGiven)}"`);
  }
  if (params.motherSurname?.trim()) {
    clauses.push(`motherSurname:"${escapeGedcomXTerm(params.motherSurname)}"`);
  }
  if (params.spouseGiven?.trim()) {
    clauses.push(`spouseGivenName:"${escapeGedcomXTerm(params.spouseGiven)}"`);
  }
  if (params.spouseSurname?.trim()) {
    clauses.push(`spouseSurname:"${escapeGedcomXTerm(params.spouseSurname)}"`);
  }
  if (collectionId) {
    clauses.push(`collectionId:${collectionId}`);
  }
  if (filmFilters.filmNumber) {
    clauses.push(`filmNumber:"${escapeGedcomXTerm(filmFilters.filmNumber)}"`);
  }
  if (params.country?.trim()) {
    clauses.push(`recordCountry:"${escapeGedcomXTerm(params.country)}"`);
  }
  if (params.exact) {
    clauses.push('exact:on');
  } else {
    if (params.exactSurname) {
      clauses.push('surnameExact:on');
    }
    if (params.exactYear) {
      clauses.push('yearExact:on');
    }
    if (params.exactPlace) {
      clauses.push('placeExact:on');
    }
    if (params.exactRelatives) {
      clauses.push('relativesExact:on');
    }
  }
  if (residualQuery && params.scope !== 'records') {
    clauses.push(residualQuery);
  }
  return clauses.join(' ').trim();
}

export function buildSearchWebUrl(env: FamilySearchEnv, params: FsSearchParams): string {
  const collectionId = validateCollectionId(params.collection);
  const filmFilters = resolveSearchFilmFilters(params);
  const eventType = normalizeSearchEventType(params.eventType);
  const pathSegment = params.scope === 'tree' ? 'tree' : 'record';
  const isRecords = params.scope === 'records';
  const eventYearField = isRecords
    ? resolveEventYearFieldPrefix(eventType, params.birthYear, params.deathYear)
    : 'anyDate';
  const eventPlaceField = isRecords
    ? resolveEventPlaceFieldPrefix(eventType, params.residencePlace, params.birthPlace, params.deathPlace)
    : 'anyPlace';
  const qs = new URLSearchParams();
  const { given, surname, residualQuery } = resolveEffectiveSearchFields(params);
  const anyPlace = resolveAnyPlace(params);
  const surnameExact = Boolean(params.exact || params.exactSurname);
  const yearExact = Boolean(params.exact || params.exactYear);
  const placeExact = Boolean(params.exact || params.exactPlace);
  const relativesExact = Boolean(params.exact || params.exactRelatives);
  const downgradeNumidentParentExact = shouldDowngradeNumidentParentExact(params, collectionId);
  const parentExact = relativesExact && !downgradeNumidentParentExact;
  const parentRequire = downgradeNumidentParentExact;

  setSearchFilterParam(qs, 'q.givenName', given, params.exact);
  setSearchFilterParam(qs, 'q.surname', surname, surnameExact);
  setSearchFilterParam(qs, `q.${eventPlaceField}`, anyPlace, placeExact, isRecords);
  appendYearRangeParams(qs, `q.${eventYearField}`, params.eventYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.residenceLikePlace', params.residencePlace, placeExact);
  setSearchFilterParam(qs, 'q.birthLikePlace', params.birthPlace, placeExact);
  appendYearRangeParams(qs, 'q.birthLikeDate', params.birthYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.deathLikePlace', params.deathPlace, placeExact);
  appendYearRangeParams(qs, 'q.deathLikeDate', params.deathYear, yearExact, isRecords);
  setSearchFilterParam(qs, 'q.fatherGivenName', params.fatherGiven, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.fatherSurname', params.fatherSurname, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.motherGivenName', params.motherGiven, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.motherSurname', params.motherSurname, parentExact, parentRequire);
  setSearchFilterParam(qs, 'q.spouseGivenName', params.spouseGiven, relativesExact);
  setSearchFilterParam(qs, 'q.spouseSurname', params.spouseSurname, relativesExact);
  if (isRecords && eventType) qs.set('f.recordType', eventType);
  if (collectionId) qs.set('f.collectionId', collectionId);
  if (filmFilters.filmNumber) {
    qs.set('q.filmNumber', filmFilters.filmNumber);
    if (isRecords && filmFilters.requireFilm) {
      qs.set('q.filmNumber.require', 'on');
    }
  }
  if (params.country?.trim()) qs.set('f.recordCountry', params.country.trim());
  if (params.exact || params.exactSurname || params.exactYear || params.exactPlace || params.exactRelatives) {
    qs.set('m.queryRequireDefault', 'on');
  }
  if (residualQuery && params.scope !== 'records') qs.set('q.any', residualQuery);
  const encoded = qs.toString();
  const base = `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/search/${pathSegment}/results`;
  return encoded ? `${base}?${encoded}` : base;
}

function tokenizeCatalogKeywords(raw: string): string[] {
  const tokens: string[] = [];
  const tokenRe = /"([^"]+)"|(\S+)/g;
  for (const match of raw.matchAll(tokenRe)) {
    const phrase = match[1]?.trim();
    const word = match[2]?.trim();
    if (phrase) {
      tokens.push(phrase);
    } else if (word) {
      const cleaned = word.replaceAll('"', '').trim();
      if (cleaned) {
        tokens.push(cleaned);
      }
    }
  }
  return tokens;
}

export function buildCatalogSearchQuery(params: FsCatalogParams): string {
  const clauses: string[] = [];
  if (params.place?.trim()) {
    clauses.push(`+place:"${escapeGedcomXTerm(params.place)}"`);
  }
  if (params.title?.trim()) {
    clauses.push(`+title:"${escapeGedcomXTerm(params.title)}"`);
  }
  if (params.subject?.trim()) {
    clauses.push(`+subject:"${escapeGedcomXTerm(params.subject)}"`);
  }
  if (params.query?.trim()) {
    for (const token of tokenizeCatalogKeywords(params.query)) {
      clauses.push(`+keywords:"${escapeGedcomXTerm(token)}"`);
    }
  }
  if (params.surname?.trim()) {
    clauses.push(`+surname:"${escapeGedcomXTerm(params.surname)}"`);
  }
  if (params.author?.trim()) {
    clauses.push(`+author:"${escapeGedcomXTerm(params.author)}"`);
  }
  for (const film of resolveCatalogFilmNumbers(params)) {
    clauses.push(`+film_number:"${escapeGedcomXTerm(film)}"`);
  }
  return clauses.join(' ');
}

export function buildCatalogWebUrl(env: FamilySearchEnv, params: FsCatalogParams): string {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const films = resolveCatalogFilmNumbers(params);
  if (params.wiki) {
    const searchTerms = [
      params.query,
      params.title,
      params.subject,
      params.place,
      params.surname,
      params.author,
      ...films,
    ]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(' ')
      .trim();
    return `${webOrigin}/en/wiki/index.php?${new URLSearchParams({ search: searchTerms }).toString()}`;
  }
  const qs = new URLSearchParams();
  if (params.query?.trim()) qs.set('query', params.query.trim());
  if (params.title?.trim()) qs.set('title', params.title.trim());
  if (params.subject?.trim()) qs.set('subject', params.subject.trim());
  if (params.place?.trim()) qs.set('place', params.place.trim());
  if (params.surname?.trim()) qs.set('surname', params.surname.trim());
  if (params.author?.trim()) qs.set('author', params.author.trim());
  for (const film of films) {
    qs.append('film_number', film);
  }
  if (params.offset !== undefined && params.offset > 0) qs.set('offset', String(params.offset));
  return `${webOrigin}/search/catalog/results?${qs.toString()}`;
}

export function normalizeMemoryType(
  rawResourceType: string | null,
  contentType: string | null
): FamilySearchMemoryType {
  const combined = `${rawResourceType ?? ''} ${contentType ?? ''}`.toLowerCase();
  if (combined.includes('audio') || combined.includes('mp3') || combined.includes('wav')) {
    return 'audio';
  }
  if (combined.includes('story') || combined.includes('text/plain') || combined.includes('text/html')) {
    return 'story';
  }
  if (combined.includes('document') || combined.includes('pdf') || combined.includes('application/')) {
    return 'document';
  }
  return 'photo';
}

function extractNameFromParts(rawParts: unknown): string | null {
  const parts = readRecordArray(rawParts);
  if (parts.length === 0) {
    return null;
  }
  const extracted: { readonly text: string; readonly rank: number; readonly index: number }[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) {
      continue;
    }
    const text = readNonEmptyString(part['value']) ?? extractFirstFieldText(part['fields']);
    if (!text) {
      continue;
    }
    const rawType = readNonEmptyString(part['type']);
    const shortType = rawType ? shortFactType(rawType).toLowerCase() : '';
    const rank = Object.hasOwn(NAME_PART_ORDER, shortType) ? (NAME_PART_ORDER[shortType] ?? 4) : 4;
    extracted.push({ text, rank, index });
  }
  if (extracted.length === 0) {
    return null;
  }
  const hasTypedPart = extracted.some((item) => item.rank < 4);
  const ordered = hasTypedPart
    ? [...extracted].sort((a, b) => a.rank - b.rank || a.index - b.index)
    : extracted;
  const joined = collapseWhitespace(ordered.map((item) => item.text).join(' '));
  return joined.length > 0 ? joined : null;
}

function extractNameFromForm(form: Record<string, unknown>): string | null {
  const fullText = readNonEmptyString(form['fullText']);
  if (fullText && !UNKNOWN_NAME_PLACEHOLDER_RE.test(fullText)) {
    return fullText;
  }
  return extractNameFromParts(form['parts']);
}

function isResolvedPersonName(name: string | null | undefined): name is string {
  return Boolean(name && name !== '(unknown name)' && !UNKNOWN_NAME_PLACEHOLDER_RE.test(name));
}

function replaceUnknownTitlePrefix(title: string | null, resolvedName: string | null): string | null {
  if (!title || !isResolvedPersonName(resolvedName)) {
    return title;
  }
  if (/^<unknown>\s*,/i.test(title)) {
    return title.replace(/^<unknown>(?=\s*,)/i, resolvedName);
  }
  if (UNKNOWN_NAME_PLACEHOLDER_RE.test(title)) {
    return resolvedName;
  }
  return title;
}

function extractPersonName(person: Record<string, unknown>): string {
  const display = readRecord(person['display']);
  const displayName = display ? readNonEmptyString(display['name']) : null;
  if (displayName && !UNKNOWN_NAME_PLACEHOLDER_RE.test(displayName)) {
    return displayName;
  }
  for (const nameObj of readRecordArray(person['names'])) {
    for (const form of readRecordArray(nameObj['nameForms'])) {
      const candidate = extractNameFromForm(form);
      if (candidate) {
        return candidate;
      }
    }
  }
  return '(unknown name)';
}

function extractPersonGender(person: Record<string, unknown>): string | null {
  const display = readRecord(person['display']);
  const displayGender = display ? readNonEmptyString(display['gender']) : null;
  if (displayGender) {
    return displayGender;
  }
  const gender = readRecord(person['gender']);
  const rawType = gender ? readNonEmptyString(gender['type']) : null;
  return rawType ? shortFactType(rawType) : null;
}

export function extractArkFromText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const match = ANY_ARK_RE.exec(raw);
  return match?.[1] ?? null;
}

function extractFieldValueText(field: Record<string, unknown>): string | null {
  const values = readRecordArray(field['values']);
  const originals: string[] = [];
  const interpreted: string[] = [];
  const fallback: string[] = [];
  for (const val of values) {
    const text = readNonEmptyString(val['text']);
    if (!text) {
      continue;
    }
    const valType = (readNonEmptyString(val['type']) ?? '').toLowerCase();
    if (valType.endsWith('/original') || valType === 'original') {
      originals.push(text);
    } else if (valType.endsWith('/interpreted') || valType === 'interpreted') {
      interpreted.push(text);
    } else {
      fallback.push(text);
    }
  }
  const chosen = originals.length > 0 ? originals : interpreted.length > 0 ? interpreted : fallback;
  if (chosen.length === 0) {
    return null;
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of chosen) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique.join('; ');
}

function extractTypedFieldText(rawFields: unknown, targetTail: string): string | null {
  const target = targetTail.toLowerCase();
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    if (rawType && shortFactType(rawType).toLowerCase() === target) {
      const text = extractFieldValueText(field);
      if (text) {
        return text;
      }
    }
  }
  return null;
}

function extractFirstFieldText(rawFields: unknown, preferredTail?: string): string | null {
  if (preferredTail) {
    const matched = extractTypedFieldText(rawFields, preferredTail);
    if (matched) {
      return matched;
    }
  }
  for (const field of readRecordArray(rawFields)) {
    const text = extractFieldValueText(field);
    if (text) {
      return text;
    }
  }
  return null;
}

function normalizeFieldFilterToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/orig$/, '');
}

function isSensitiveFieldKey(raw: string): boolean {
  return SENSITIVE_FIELD_RE.test(raw) || CAMEL_PHONE_FIELD_RE.test(raw);
}

function isDisallowedIndexedFieldKey(raw: string): boolean {
  if (FORBIDDEN_OBJECT_KEYS.has(raw) || isSensitiveFieldKey(raw)) {
    return true;
  }
  const token = normalizeFieldFilterToken(raw);
  if (!token) {
    return true;
  }
  return NOISY_INDEXED_FIELD_KEYS.has(token) || token.endsWith('sortkey');
}

function isSensitiveSsnValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  if (SSN_VALUE_RE.test(trimmed) || NUMIDENT_SSN_VALUE_RE.test(trimmed)) {
    return true;
  }
  const parts = trimmed
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return (
    parts.length > 1 && parts.every((part) => SSN_VALUE_RE.test(part) || NUMIDENT_SSN_VALUE_RE.test(part))
  );
}

function containsEmbeddedSsn(raw: string): boolean {
  EMBEDDED_NUMIDENT_SSN_RE.lastIndex = 0;
  if (EMBEDDED_NUMIDENT_SSN_RE.test(raw)) {
    return true;
  }
  EMBEDDED_DASHED_SSN_RE.lastIndex = 0;
  return EMBEDDED_DASHED_SSN_RE.test(raw);
}

export function scrubSsnText(raw: string): string {
  return raw.replace(EMBEDDED_NUMIDENT_SSN_RE, '[REDACTED]').replace(EMBEDDED_DASHED_SSN_RE, '[REDACTED]');
}

function scrubNullableSsnText(raw: string | null): string | null {
  return raw === null ? null : scrubSsnText(raw);
}

function shouldStripIndexedField(key: string, text: string): boolean {
  if (isSensitiveSsnValue(text)) {
    return true;
  }
  return EXT_ID_FIELD_RE.test(key) && containsEmbeddedSsn(text);
}

function appendIndexedFieldEntry(out: Record<string, string>, key: string, text: string): void {
  if (
    FORBIDDEN_OBJECT_KEYS.has(key) ||
    isDisallowedIndexedFieldKey(key) ||
    shouldStripIndexedField(key, text)
  ) {
    return;
  }
  const safeText = scrubSsnText(text);
  const existing = Object.hasOwn(out, key) ? out[key] : undefined;
  if (!existing) {
    out[key] = safeText;
    return;
  }
  const existingParts = existing.split('; ').map((part) => part.toLowerCase());
  const newParts = safeText.split('; ').filter((part) => !existingParts.includes(part.toLowerCase()));
  if (newParts.length > 0) {
    out[key] = `${existing}; ${newParts.join('; ')}`;
  }
}

function parseExtDataEntries(field: Record<string, unknown>): Record<string, string> {
  const values = readRecordArray(field['values']);
  const originals: string[] = [];
  const interpreted: string[] = [];
  const fallback: string[] = [];
  for (const val of values) {
    const rawText = typeof val['text'] === 'string' ? val['text'].trim() : '';
    if (!rawText) {
      continue;
    }
    const valType = (readNonEmptyString(val['type']) ?? '').toLowerCase();
    if (valType.endsWith('/original') || valType === 'original') {
      originals.push(rawText);
    } else if (valType.endsWith('/interpreted') || valType === 'interpreted') {
      interpreted.push(rawText);
    } else {
      fallback.push(rawText);
    }
  }

  const orderedTexts = [...originals, ...interpreted, ...fallback];
  const entries: Record<string, string> = {};
  for (const rawText of orderedTexts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      continue;
    }
    if (!isPlainRecord(parsed)) {
      continue;
    }
    for (const rawKey of Object.keys(parsed)) {
      if (!Object.hasOwn(parsed, rawKey)) {
        continue;
      }
      const key = collapseWhitespace(rawKey);
      if (!key || FORBIDDEN_OBJECT_KEYS.has(key) || isDisallowedIndexedFieldKey(key)) {
        continue;
      }
      const rawVal = parsed[rawKey];
      const text =
        typeof rawVal === 'string'
          ? readNonEmptyString(rawVal)
          : typeof rawVal === 'number' && Number.isFinite(rawVal)
            ? String(rawVal)
            : null;
      if (!text || shouldStripIndexedField(key, text)) {
        continue;
      }
      if (!Object.hasOwn(entries, key)) {
        entries[key] = scrubSsnText(text);
      }
    }
  }
  return entries;
}

function extractIndexedFields(rawFields: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    const values = readRecordArray(field['values']);
    const labelIds = values
      .map((v) => readNonEmptyString(v['labelId']))
      .filter((v): v is string => v !== null);

    if ((rawType && isSensitiveFieldKey(rawType)) || labelIds.some((label) => isSensitiveFieldKey(label))) {
      continue;
    }

    const shortType = rawType ? shortFactType(rawType) : null;
    const candidateKey = shortType && shortType.toLowerCase() !== 'field' ? shortType : (labelIds[0] ?? null);
    if (!candidateKey) {
      continue;
    }
    if (
      normalizeFieldFilterToken(candidateKey) === 'extdata' ||
      labelIds.some((label) => normalizeFieldFilterToken(label) === 'extdata')
    ) {
      const extEntries = parseExtDataEntries(field);
      for (const [extKey, extVal] of Object.entries(extEntries)) {
        appendIndexedFieldEntry(out, extKey, extVal);
      }
      continue;
    }
    if (
      isDisallowedIndexedFieldKey(candidateKey) ||
      labelIds.some((label) => isDisallowedIndexedFieldKey(label))
    ) {
      continue;
    }

    const text = extractFieldValueText(field);
    if (!text) {
      continue;
    }

    appendIndexedFieldEntry(out, candidateKey, text);
  }
  return out;
}

function promoteExtDataDatesOnFacts(
  facts: readonly FsFactSummary[],
  extSources: readonly Readonly<Record<string, string>>[]
): FsFactSummary[] {
  const extLookup = new Map<string, string>();
  for (const source of extSources) {
    for (const [key, value] of Object.entries(source)) {
      const lower = key.toLowerCase();
      if (!extLookup.has(lower)) {
        extLookup.set(lower, value);
      }
    }
  }

  const next: FsFactSummary[] = [...facts];
  for (const { extKey, factType } of EXT_DATA_PROMOTED_FACT_DATES) {
    const extDate = extLookup.get(extKey.toLowerCase());
    if (!extDate) {
      continue;
    }
    const idx = next.findIndex((fact) => fact.type.toLowerCase() === factType.toLowerCase());
    if (idx === -1) {
      next.push({ type: factType, date: extDate, place: null, value: null });
      continue;
    }
    const existing = next[idx];
    if (!existing) {
      continue;
    }
    if (existing.date === null) {
      next[idx] = { ...existing, date: extDate };
      continue;
    }
    if (YEAR_ONLY_DATE_RE.test(existing.date.trim()) && !YEAR_ONLY_DATE_RE.test(extDate.trim())) {
      next[idx] = { ...existing, date: extDate };
    }
  }
  return next;
}

export function normalizePlaceText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const segments = raw
    .split(',')
    .map((part) => collapseWhitespace(part))
    .filter((part) => part.length > 0);
  return segments.length > 0 ? segments.join(', ') : null;
}

function selectMoreSpecificPlace(displayPlace: string | null, factPlace: string | null): string | null {
  const cleanDisplay = normalizePlaceText(displayPlace);
  const cleanFact = normalizePlaceText(factPlace);
  if (!cleanDisplay) {
    return cleanFact;
  }
  if (!cleanFact) {
    return cleanDisplay;
  }
  const displaySegments = cleanDisplay.split(', ');
  const factSegments = cleanFact.split(', ');
  if (
    displaySegments.length === 1 &&
    GENERIC_COUNTRY_PLACES.has(cleanDisplay.toLowerCase()) &&
    factSegments.length > 1
  ) {
    return cleanFact;
  }
  return cleanDisplay;
}

function selectMostSpecificFactPlace(facts: readonly FsFactSummary[]): string | null {
  let best: string | null = null;
  let bestSegments = 0;
  for (const fact of facts) {
    const cleaned = normalizePlaceText(fact.place);
    if (!cleaned) {
      continue;
    }
    const segCount = cleaned.split(', ').length;
    if (
      best === null ||
      segCount > bestSegments ||
      (segCount === bestSegments && cleaned.length > best.length)
    ) {
      best = cleaned;
      bestSegments = segCount;
    }
  }
  return best;
}

function extractFactSummary(rawFact: Record<string, unknown>): FsFactSummary | null {
  const rawType = readNonEmptyString(rawFact['type']) ?? 'Fact';
  const shortType = shortFactType(rawType);
  if (isSensitiveFieldKey(rawType) || isSensitiveFieldKey(shortType)) {
    return null;
  }
  const dateObj = readRecord(rawFact['date']);
  const placeObj = readRecord(rawFact['place']);
  const date =
    (dateObj
      ? (readNonEmptyString(dateObj['original']) ??
        extractFirstFieldText(dateObj['fields'], 'Date') ??
        readLocalizedText(dateObj['normalized']) ??
        readNonEmptyString(dateObj['formal']))
      : readNonEmptyString(rawFact['date'])) ?? extractTypedFieldText(rawFact['fields'], 'Date');
  const rawPlace =
    (placeObj
      ? (readNonEmptyString(placeObj['original']) ??
        extractFirstFieldText(placeObj['fields'], 'Place') ??
        readLocalizedText(placeObj['normalized']))
      : readNonEmptyString(rawFact['place'])) ?? extractTypedFieldText(rawFact['fields'], 'Place');
  const place = normalizePlaceText(rawPlace);
  const rawValue = readNonEmptyString(rawFact['value']);
  const valueIsSensitive = rawValue !== null && isSensitiveSsnValue(rawValue);
  const value = valueIsSensitive ? null : scrubNullableSsnText(rawValue);
  if (valueIsSensitive && date === null && place === null) {
    return null;
  }
  return { type: shortType, date, place, value };
}

function extractFacts(container: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  for (const rawFact of readRecordArray(container['facts'])) {
    const summary = extractFactSummary(rawFact);
    if (summary) {
      facts.push(summary);
    }
  }
  return facts;
}

function factSummaryKey(fact: FsFactSummary): string {
  return [
    fact.type.toLowerCase(),
    fact.date?.toLowerCase() ?? '',
    fact.place?.toLowerCase() ?? '',
    fact.value?.toLowerCase() ?? '',
  ].join('\0');
}

function mergeUniqueFacts(
  existing: readonly FsFactSummary[],
  additions: readonly FsFactSummary[]
): readonly FsFactSummary[] {
  if (additions.length === 0) {
    return existing;
  }
  const seen = new Set(existing.map(factSummaryKey));
  const merged = [...existing];
  let changed = false;
  for (const fact of additions) {
    const key = factSummaryKey(fact);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(fact);
      changed = true;
    }
  }
  return changed ? merged : existing;
}

function extractVital(
  person: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  kind: 'birth' | 'death'
): { readonly date: string | null; readonly place: string | null } {
  const display = readRecord(person['display']);
  const displayDate = display ? readNonEmptyString(display[`${kind}Date`]) : null;
  const displayPlace = display ? normalizePlaceText(readNonEmptyString(display[`${kind}Place`])) : null;
  const matchingFacts = facts.filter((f) => f.type.toLowerCase() === kind);
  const matchingDate = matchingFacts.find((f) => f.date !== null)?.date ?? null;
  const matchingPlace = selectMostSpecificFactPlace(matchingFacts);
  return {
    date: displayDate ?? matchingDate,
    place: selectMoreSpecificPlace(displayPlace, matchingPlace),
  };
}

function extractResourceId(ref: unknown): string | null {
  const rec = readRecord(ref);
  if (!rec) {
    return null;
  }
  const resourceId = readNonEmptyString(rec['resourceId']);
  if (resourceId) {
    return resourceId.toUpperCase();
  }
  const resource = readNonEmptyString(rec['resource']);
  if (!resource) {
    return null;
  }
  const match = /([A-Za-z0-9]{4}-[A-Za-z0-9]{3})$/.exec(resource);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function isExplicitlySignedOutUserPayload(payload: unknown): boolean {
  const root = readRecord(payload);
  if (!root) {
    return false;
  }
  const data = readRecord(root['data']);
  for (const container of [root, data]) {
    if (!container) {
      continue;
    }
    if (
      container['authenticated'] === false ||
      container['loggedIn'] === false ||
      container['isLoggedIn'] === false
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeCurrentUser(payload: unknown): FamilySearchUserSummary {
  const root = readRecord(payload);
  if (!root) {
    return {};
  }
  const users = readRecordArray(root['users']);
  const data = readRecord(root['data']);
  const first = users[0] ?? readRecord(data?.['user']) ?? data ?? readRecord(root['user']) ?? root;
  const id =
    readNonEmptyString(first['id']) ??
    readNonEmptyString(first['cisId']) ??
    readNonEmptyString(first['treeUserId']) ??
    undefined;
  const contactName =
    readNonEmptyString(first['contactName']) ?? readNonEmptyString(first['displayName']) ?? undefined;
  const personId =
    readNonEmptyString(first['personId'])?.toUpperCase() ??
    readNonEmptyString(first['treePersonId'])?.toUpperCase() ??
    undefined;
  if (id || contactName || personId) {
    return {
      id,
      contact_name: contactName,
      person_id: personId,
    };
  }
  const persons = readRecordArray(root['persons']);
  const firstPerson = persons[0];
  if (firstPerson) {
    const display = readRecord(firstPerson['display']);
    return {
      id: undefined,
      contact_name:
        (display ? readNonEmptyString(display['name']) : null) ??
        readNonEmptyString(firstPerson['name']) ??
        undefined,
      person_id: readNonEmptyString(firstPerson['id'])?.toUpperCase() ?? undefined,
    };
  }
  return {};
}

function extractCoupleMarriage(rel: Record<string, unknown>): {
  readonly date: string | null;
  readonly place: string | null;
} {
  const facts = extractFacts(rel);
  const marriageFacts = facts.filter((fact) => fact.type.toLowerCase() === 'marriage');
  const date = marriageFacts.find((fact) => fact.date !== null)?.date ?? null;
  const place = selectMostSpecificFactPlace(marriageFacts);
  return { date, place };
}

export function normalizePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  if (persons.length === 0) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const relativeMetaByPid = new Map<
    string,
    { readonly name: string; readonly living: boolean | null; readonly lifespan: string | null }
  >();
  for (const p of persons) {
    const id = readNonEmptyString(p['id'])?.toUpperCase();
    if (id) {
      const pDisplay = readRecord(p['display']);
      relativeMetaByPid.set(id, {
        name: extractPersonName(p),
        living: typeof p['living'] === 'boolean' ? p['living'] : null,
        lifespan: pDisplay ? readNonEmptyString(pDisplay['lifespan']) : null,
      });
    }
  }

  const target = persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === pid) ?? persons[0];
  if (!target) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const targetPid = readNonEmptyString(target['id'])?.toUpperCase() ?? pid;
  const display = readRecord(target['display']);
  const living = target['living'] === true;
  const facts = extractFacts(target);
  const birth = extractVital(target, facts, 'birth');
  const death = extractVital(target, facts, 'death');

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsSpouseSummary>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  const addRel = (
    map: Map<string, FsRelatedPerson>,
    relPid: string | null,
    relationship: 'parent' | 'child'
  ): void => {
    if (!relPid || relPid === targetPid || map.has(relPid)) {
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    map.set(relPid, {
      pid: relPid,
      name: meta?.name ?? null,
      relationship,
      living: meta?.living ?? null,
      lifespan: meta?.lifespan ?? null,
    });
  };

  const addSpouse = (
    relPid: string | null,
    marriage: { readonly date: string | null; readonly place: string | null }
  ): void => {
    if (!relPid || relPid === targetPid) {
      return;
    }
    const existing = spousesMap.get(relPid);
    if (existing) {
      spousesMap.set(relPid, {
        ...existing,
        marriage_date: existing.marriage_date ?? marriage.date,
        marriage_place: selectMoreSpecificPlace(existing.marriage_place, marriage.place),
      });
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    spousesMap.set(relPid, {
      pid: relPid,
      name: meta?.name ?? null,
      relationship: 'spouse',
      living: meta?.living ?? null,
      lifespan: meta?.lifespan ?? null,
      marriage_date: marriage.date,
      marriage_place: marriage.place,
    });
  };

  for (const rel of root ? readRecordArray(root['childAndParentsRelationships']) : []) {
    const childPid = extractResourceId(rel['child']);
    const parent1Pid = extractResourceId(rel['parent1']) ?? extractResourceId(rel['father']);
    const parent2Pid = extractResourceId(rel['parent2']) ?? extractResourceId(rel['mother']);
    if (childPid === targetPid) {
      addRel(parentsMap, parent1Pid, 'parent');
      addRel(parentsMap, parent2Pid, 'parent');
    }
    if (parent1Pid === targetPid || parent2Pid === targetPid) {
      addRel(childrenMap, childPid, 'child');
    }
  }

  for (const rel of root ? readRecordArray(root['relationships']) : []) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractResourceId(rel['person1']);
    const p2 = extractResourceId(rel['person2']);
    if (type.includes('couple')) {
      const marriage = extractCoupleMarriage(rel);
      if (p1 === targetPid) addSpouse(p2, marriage);
      if (p2 === targetPid) addSpouse(p1, marriage);
    } else if (type.includes('parentchild')) {
      if (p2 === targetPid) addRel(parentsMap, p1, 'parent');
      if (p1 === targetPid) addRel(childrenMap, p2, 'child');
    }
  }

  return {
    ok: true,
    id: targetPid,
    pid: targetPid,
    name: extractPersonName(target),
    gender: extractPersonGender(target),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan: display ? readNonEmptyString(display['lifespan']) : null,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

const SOURCE_PLACEHOLDER_TITLE_RE = /^(?:<\s*unknown\s*>|unknown|\(untitled source\))[\s,.;:-]*$/i;
const SOURCE_UNKNOWN_PREFIX_RE = /^<\s*unknown\s*>\s*[,;:-]\s*(.+)$/i;

function extractFallbackTitleFromCitation(citation: string | null): string | null {
  if (!citation) {
    return null;
  }
  const cleaned = collapseWhitespace(citation);
  if (!cleaned) {
    return null;
  }
  const quotedMatch = /^["'\u201c]([^"'\u201d]{3,160})["'\u201d]/.exec(cleaned);
  const collection = quotedMatch?.[1]?.replace(/[,.;:\s]+$/, '').trim() || null;
  const entryMatch = /\)\s*,?\s*(Entry for [^.;]{3,120})/i.exec(cleaned);
  const entrySummary = entryMatch?.[1]?.replace(/[,.;:\s]+$/, '').trim() || null;
  if (collection && entrySummary) {
    const combined = `${collection} (${entrySummary})`;
    return combined.length <= 180 ? combined : `${combined.slice(0, 177).trimEnd()}...`;
  }
  if (collection) {
    return collection;
  }
  const stripped = collapseWhitespace(
    cleaned.replace(/\(https?:\/\/[^)]+\)/gi, '').replace(/https?:\/\/\S+/gi, '')
  );
  const firstClause = stripped
    .split(/[.;]\s+/)[0]
    ?.replace(/[,.;:\s]+$/, '')
    .trim();
  if (firstClause && firstClause.length >= 3) {
    return firstClause.length <= 140 ? firstClause : `${firstClause.slice(0, 137).trimEnd()}...`;
  }
  return null;
}

function extractFallbackTitleFromLocator(
  ark: string | null,
  url: string | null,
  memoryId: string | null
): string | null {
  if (ark) {
    if (/^ark:\/61903\/3:1:/i.test(ark)) return `FamilySearch Image (${ark})`;
    if (/^ark:\/61903\/3:2:/i.test(ark)) return `FamilySearch Memory (${ark})`;
    if (/^ark:\/61903\/1:[12]:/i.test(ark)) return `FamilySearch Record (${ark})`;
    return `FamilySearch Source (${ark})`;
  }
  if (memoryId) {
    return `FamilySearch Memory (${memoryId})`;
  }
  if (url) {
    try {
      const parsed = new URL(url);
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const label = cleanPath && cleanPath !== '/' ? `${parsed.hostname}${cleanPath}` : parsed.hostname;
      return `Source (${label})`;
    } catch {
      return null;
    }
  }
  return null;
}

function resolveSourceTitle(
  rawTitle: string | null,
  citation: string | null,
  ark: string | null,
  url: string | null,
  memoryId: string | null
): string {
  const trimmed = rawTitle ? collapseWhitespace(rawTitle) : null;
  if (trimmed) {
    const unknownPrefix = SOURCE_UNKNOWN_PREFIX_RE.exec(trimmed);
    if (unknownPrefix?.[1]) {
      const suffix = unknownPrefix[1].trim();
      if (suffix && !SOURCE_PLACEHOLDER_TITLE_RE.test(suffix)) {
        return suffix;
      }
    } else if (!SOURCE_PLACEHOLDER_TITLE_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return (
    extractFallbackTitleFromCitation(citation) ??
    extractFallbackTitleFromLocator(ark, url, memoryId) ??
    '(untitled source)'
  );
}

function normalizeSourceUrlForDedupe(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const sortedParams = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    const query = new URLSearchParams(sortedParams).toString();
    return `${parsed.origin.toLowerCase()}${cleanPath}${query ? `?${query}` : ''}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function mergeDuplicateSourceItem(existing: FsSourceItem, incoming: FsSourceItem): FsSourceItem {
  const seenNotes = new Set(existing.notes.map((n) => collapseWhitespace(n).toLowerCase()));
  const mergedNotes = [...existing.notes];
  for (const note of incoming.notes) {
    const key = collapseWhitespace(note).toLowerCase();
    if (key && !seenNotes.has(key)) {
      seenNotes.add(key);
      mergedNotes.push(note);
    }
  }
  return {
    id: existing.id,
    title: existing.title,
    citation: existing.citation ?? incoming.citation,
    url: existing.url ?? incoming.url,
    ark: existing.ark ?? incoming.ark,
    memory_id: existing.memory_id ?? incoming.memory_id,
    notes: mergedNotes,
    modified: existing.modified ?? incoming.modified,
  };
}

function deduplicateSourceItems(items: readonly FsSourceItem[]): FsSourceItem[] {
  const deduped: FsSourceItem[] = [];
  const indexByLocatorTitle = new Map<string, number[]>();
  const seenUnlocated = new Set<string>();

  for (const item of items) {
    const normTitle = collapseWhitespace(item.title).toLowerCase();
    const normCitation = item.citation ? collapseWhitespace(item.citation).toLowerCase() : '';
    const locator = item.ark
      ? `ark:${item.ark.toLowerCase()}`
      : item.memory_id
        ? `mem:${item.memory_id.toLowerCase()}`
        : item.url
          ? `url:${normalizeSourceUrlForDedupe(item.url)}`
          : null;

    if (locator === null) {
      const notesKey = item.notes.map((n) => collapseWhitespace(n).toLowerCase()).join('\0');
      const key = `${normTitle}\0${normCitation}\0${notesKey}`;
      if (seenUnlocated.has(key)) {
        continue;
      }
      seenUnlocated.add(key);
      deduped.push(item);
      continue;
    }

    const bucketKey = `${locator}\0${normTitle}`;
    const candidateIndices = indexByLocatorTitle.get(bucketKey);
    let merged = false;
    if (candidateIndices) {
      for (const idx of candidateIndices) {
        const existing = deduped[idx];
        if (!existing) {
          continue;
        }
        const existingCitation = existing.citation ? collapseWhitespace(existing.citation).toLowerCase() : '';
        if (existingCitation === normCitation || !existingCitation || !normCitation) {
          deduped[idx] = mergeDuplicateSourceItem(existing, item);
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      const nextIdx = deduped.length;
      deduped.push(item);
      if (candidateIndices) {
        candidateIndices.push(nextIdx);
      } else {
        indexByLocatorTitle.set(bucketKey, [nextIdx]);
      }
    }
  }

  return deduped;
}

const SOURCE_METADATA_API_PATH_RE = /\/platform\/sources\/descriptions\/[^/?#]+(?:\/|$)/i;
const CITATION_HTTP_URL_RE = /(https?:\/\/[^\s)>"']+)/i;

function isSourceMetadataApiUrl(rawUrl: string): boolean {
  return SOURCE_METADATA_API_PATH_RE.test(rawUrl);
}

function extractUrlFromCitationText(citation: string | null): string | null {
  if (!citation) {
    return null;
  }
  const match = CITATION_HTTP_URL_RE.exec(citation);
  if (!match?.[1]) {
    return null;
  }
  const trimmed = match[1].replace(/[.,;:]+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function collectSourceLocatorCandidates(
  containers: readonly (Record<string, unknown> | null | undefined)[],
  citation: string | null
): {
  readonly url: string | null;
  readonly ark: string | null;
  readonly memoryId: string | null;
} {
  const candidates: string[] = [];
  const pushCandidate = (raw: unknown, allowMetadataApi = false): void => {
    const text = readNonEmptyString(raw);
    if (!text) {
      return;
    }
    if (!allowMetadataApi && /^https?:\/\//i.test(text) && isSourceMetadataApiUrl(text)) {
      return;
    }
    candidates.push(text);
  };

  for (const container of containers) {
    if (!container) {
      continue;
    }
    for (const key of [
      'about',
      'url',
      'uri',
      'webUrl',
      'aboutUrl',
      'resource',
      'resourceUrl',
      'sourceUrl',
      'recordUrl',
      'arkUrl',
      'href',
      'ark',
    ]) {
      pushCandidate(container[key]);
    }
    const resourceObj = readRecord(container['resource']);
    if (resourceObj) {
      pushCandidate(resourceObj['about']);
      pushCandidate(resourceObj['url']);
      pushCandidate(resourceObj['uri']);
      pushCandidate(resourceObj['href']);
    }
    const links = readRecord(container['links']);
    if (links) {
      const preferredRels = [
        'record',
        'persona',
        'description',
        'source',
        'web',
        'source-description',
        'artifact',
        'memory',
        'self',
      ];
      for (const rel of preferredRels) {
        pushCandidate(readLinkHref(links, rel));
      }
      for (const [rel, val] of Object.entries(links)) {
        if (preferredRels.includes(rel)) {
          continue;
        }
        const rec = readRecord(val);
        pushCandidate(rec ? rec['href'] : val);
      }
    }
    for (const linkItem of readRecordArray(container['link'])) {
      pushCandidate(linkItem['href']);
    }
    for (const idStr of extractAllIdentifierStrings(container)) {
      pushCandidate(idStr);
    }
  }

  const citationUrl = extractUrlFromCitationText(citation);
  if (citationUrl) {
    pushCandidate(citationUrl);
  }

  let resolvedUrl: string | null = null;
  let ark: string | null = null;
  let memoryId: string | null = null;

  for (const candidate of candidates) {
    if (!resolvedUrl && /^https?:\/\//i.test(candidate)) {
      resolvedUrl = candidate;
    }
    if (!ark) {
      ark = extractArkFromText(candidate);
    }
    if (!memoryId) {
      memoryId = extractSourceMemoryId(candidate);
    }
    if (resolvedUrl && ark && memoryId) {
      break;
    }
  }

  return { url: resolvedUrl, ark, memoryId };
}

export function normalizeSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const sourceRefByDescId = new Map<string, Record<string, unknown>>();
  if (root) {
    for (const person of readRecordArray(root['persons'])) {
      for (const ref of readRecordArray(person['sources'])) {
        const descId =
          readNonEmptyString(ref['descriptionId']) ??
          readNonEmptyString(ref['description'])?.replace(/^#/, '') ??
          null;
        if (descId && !sourceRefByDescId.has(descId)) {
          sourceRefByDescId.set(descId, ref);
        }
      }
    }
  }
  const rawItems: FsSourceItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']) ?? `src-${rawItems.length + 1}`;
    const matchedRef = sourceRefByDescId.get(id);
    const about = readNonEmptyString(desc['about']);
    const rawTitle = readLocalizedText(desc['titles']);
    const citation = cleanCitationText(readLocalizedText(desc['citations']));
    const locator = collectSourceLocatorCandidates([desc, matchedRef], citation);
    const resolvedUrl = locator.url;
    const ark = locator.ark;
    const memoryId = locator.memoryId;
    const title = resolveSourceTitle(rawTitle, citation, ark, resolvedUrl, memoryId);
    if (about === `#${pid}` && !citation && title === '(untitled source)') {
      continue;
    }
    const notes: string[] = [];
    for (const note of readRecordArray(desc['notes'])) {
      const text = readNonEmptyString(note['text']);
      if (text) {
        notes.push(text);
      }
    }
    const attribution = readRecord(desc['attribution']) ?? readRecord(matchedRef?.['attribution']);
    const modifiedRaw = attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    rawItems.push({
      id,
      title: scrubSsnText(title),
      citation: scrubNullableSsnText(citation),
      url: resolvedUrl,
      ark,
      memory_id: memoryId,
      notes: notes.map((note) => scrubSsnText(note)),
      modified,
    });
  }

  const items = deduplicateSourceItems(rawItems);
  const sources = items.slice(0, limit);
  return {
    ok: true,
    pid,
    total: items.length,
    truncated: sources.length < items.length,
    sources,
    url: buildSourcesWebUrl(env, pid),
    transport,
  };
}

function parseStrictAscendancyNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return parsed >= 1 ? parsed : null;
    }
  }
  return null;
}

export function normalizeAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  const ancestors: FsAncestryEntry[] = [];

  for (const person of persons) {
    const personPid = readNonEmptyString(person['id'])?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascNum = parseStrictAscendancyNumber(display?.['ascendancyNumber']);
    if (ascNum === null) {
      continue;
    }
    const generation = Math.floor(Math.log2(ascNum)) + 1;
    const facts = extractFacts(person);
    const birth = extractVital(person, facts, 'birth');
    const death = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractPersonName(person),
      living: person['living'] === true,
      lifespan: display ? readNonEmptyString(display['lifespan']) : null,
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      url: buildPersonWebUrl(env, personPid),
    });
  }

  ancestors.sort((a, b) => a.ascendancy_number - b.ascendancy_number);
  const containsLiving = ancestors.some((a) => a.living);

  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

function isNonBinaryMemoryPath(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const p = parsed.pathname.toLowerCase();
    return p.startsWith('/platform/memories/') || p.startsWith('/memories/memory/');
  } catch {
    return true;
  }
}

function readBinaryCandidateUrl(value: unknown): string | null {
  const url = readNonEmptyString(value);
  if (!url || !/^https?:\/\//i.test(url)) {
    return null;
  }
  return isNonBinaryMemoryPath(url) ? null : url;
}

function readLinkHref(links: Record<string, unknown> | null, key: string): string | null {
  if (!links) {
    return null;
  }
  const linkObj = readRecord(links[key]);
  const href = linkObj ? readNonEmptyString(linkObj['href']) : null;
  return href && /^https?:\/\//i.test(href) ? href : null;
}

function selectMemoryArtifactUrl(desc: Record<string, unknown>): string | null {
  const about = readBinaryCandidateUrl(desc['about']);
  if (about) {
    return about;
  }
  const links = readRecord(desc['links']);
  const imageHref = readBinaryCandidateUrl(readLinkHref(links, 'image'));
  if (imageHref) {
    return imageHref;
  }
  const digitalArtifactHref = readBinaryCandidateUrl(readLinkHref(links, 'digital-artifact'));
  if (digitalArtifactHref) {
    return digitalArtifactHref;
  }
  const thumbHref = readBinaryCandidateUrl(readLinkHref(links, 'image-thumbnail'));
  if (thumbHref) {
    return thumbHref;
  }
  // Never select /platform/memories/.../artifacts/0?flag=fsh (returns HTTP 405 on GET).
  return readBinaryCandidateUrl(readLinkHref(links, 'artifact'));
}

function selectMemoryThumbnailUrl(desc: Record<string, unknown>): string | null {
  const links = readRecord(desc['links']);
  return (
    readLinkHref(links, 'image-thumbnail') ??
    readLinkHref(links, 'image-icon') ??
    readNonEmptyString(desc['thumbnailUrl']) ??
    readNonEmptyString(desc['thumbUrl']) ??
    readNonEmptyString(desc['iconUrl'])
  );
}

function extractArtifactMetadataFields(container: Record<string, unknown>): {
  readonly width: number | null;
  readonly height: number | null;
  readonly size: number | null;
  readonly filename: string | null;
} {
  const metaList = readRecordArray(container['artifactMetadata']);
  const meta = metaList[0] ?? null;
  const width = readFiniteNumber(meta?.['width'] ?? container['width']);
  const height = readFiniteNumber(meta?.['height'] ?? container['height']);
  const size = readFiniteNumber(meta?.['size'] ?? container['size']);
  const filename =
    readNonEmptyString(meta?.['filename']) ??
    readNonEmptyString(container['filename']) ??
    readNonEmptyString(container['fileName']);
  return { width, height, size, filename };
}

export function normalizeMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const allItems: FsMemoryItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (!id) {
      continue;
    }
    const contentType = readNonEmptyString(desc['mediaType']);
    const resourceType = readNonEmptyString(desc['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(desc['links']);
    const artifactUrl = selectMemoryArtifactUrl(desc);
    const thumbnailUrl = selectMemoryThumbnailUrl(desc);
    const meta = extractArtifactMetadataFields(desc);
    const pageUrl =
      readLinkHref(links, 'memory') ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(desc['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      thumbnail_url: thumbnailUrl,
      width: meta.width,
      height: meta.height,
      size: meta.size,
      filename: meta.filename,
      description: readLocalizedText(desc['descriptions']),
    });
  }

  const filtered =
    filterType === 'all' ? allItems : allItems.filter((item) => item.media_type === filterType);
  const memories = filtered.slice(0, limit);

  return {
    ok: true,
    pid,
    filter_type: filterType,
    total: filtered.length,
    truncated: memories.length < filtered.length,
    memories,
    url: buildMemoriesWebUrl(env, pid),
    transport,
  };
}

export function extractArtifactUrlFromMemoryPayload(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const descriptions = readRecordArray(root['sourceDescriptions']);
  const candidates = descriptions.length > 0 ? descriptions : [root];
  for (const desc of candidates) {
    const found = selectMemoryArtifactUrl(desc);
    if (found) {
      return found;
    }
  }
  return null;
}

function extractPersistentIdentifiers(desc: Record<string, unknown>): string[] {
  const identifiers = readRecord(desc['identifiers']);
  if (!identifiers) {
    return [];
  }
  const raw = identifiers['http://gedcomx.org/Persistent'];
  if (typeof raw === 'string') {
    const cleaned = readNonEmptyString(raw);
    return cleaned ? [cleaned] : [];
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = readNonEmptyString(item);
    if (cleaned) {
      out.push(cleaned);
    }
  }
  return out;
}

function inferCollectionTitle(
  sourceDescs: readonly Record<string, unknown>[],
  title: string | null,
  citation: string | null,
  extraContainers?: readonly (Record<string, unknown> | null | undefined)[]
): string | null {
  if (extraContainers) {
    for (const container of extraContainers) {
      if (!container) {
        continue;
      }
      const direct =
        readNonEmptyString(container['collectionName']) ?? readNonEmptyString(container['collectionTitle']);
      if (direct) {
        return direct;
      }
    }
  }
  let autoCollectionTitle: string | null = null;
  let genericCollectionTitle: string | null = null;
  for (const sd of sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (!resType.includes('collection')) {
      continue;
    }
    const colTitle = readLocalizedText(sd['titles']);
    if (!colTitle) {
      continue;
    }
    const sdId = readNonEmptyString(sd['id']) ?? '';
    const isAuto = resType.includes('/collection/auto') || sdId.toLowerCase().startsWith('sd_auto_');
    if (isAuto) {
      if (!autoCollectionTitle) {
        autoCollectionTitle = colTitle;
      }
      continue;
    }
    if (COLLECTION_REF_ID_RE.test(sdId)) {
      return colTitle;
    }
    if (!genericCollectionTitle) {
      genericCollectionTitle = colTitle;
    }
  }
  if (genericCollectionTitle) {
    return genericCollectionTitle;
  }
  if (title) {
    const entryMatch = /^Entry for .+?(?:,\s*|\s+in\s+)"([^"]+)"/i.exec(title);
    if (entryMatch?.[1]) {
      return collapseWhitespace(entryMatch[1]);
    }
    const householdMatch = /^Household of .+?(?:,\s*|\s+in\s+)"([^"]+)"/i.exec(title);
    if (householdMatch?.[1]) {
      return collapseWhitespace(householdMatch[1]);
    }
  }
  if (citation) {
    const quotedMatch = /^"([^"]+)"/.exec(citation);
    if (quotedMatch?.[1]) {
      return collapseWhitespace(quotedMatch[1]);
    }
  }
  return autoCollectionTitle;
}

const COLLECTION_URI_PATH_RE = /(?:^|\/)collections?\/(\d+)(?![0-9A-Za-z_-])/i;
const COLLECTION_URI_QUERY_RE = /[?&](?:[fq]\.)?collection(?:_?id)?=(\d+)(?![0-9A-Za-z_-])/i;
const COLLECTION_REF_ID_RE = /^#?(?:sd_)?c_(\d+)$/i;
const BARE_NUMERIC_ID_RE = /^\d+$/;

function extractCollectionIdFromUri(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const pathMatch = COLLECTION_URI_PATH_RE.exec(raw);
  if (pathMatch?.[1]) {
    return pathMatch[1];
  }
  const queryMatch = COLLECTION_URI_QUERY_RE.exec(raw);
  if (queryMatch?.[1]) {
    return queryMatch[1];
  }
  return null;
}

function extractCollectionIdFromRef(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const refMatch = COLLECTION_REF_ID_RE.exec(raw);
  return refMatch?.[1] ?? null;
}

function extractAllIdentifierStrings(container: Record<string, unknown>): string[] {
  const identifiers = readRecord(container['identifiers']);
  if (!identifiers) {
    return [];
  }
  const out: string[] = [];
  for (const raw of Object.values(identifiers)) {
    if (typeof raw === 'string') {
      const cleaned = readNonEmptyString(raw);
      if (cleaned && !isSensitiveSsnValue(cleaned) && !containsEmbeddedSsn(cleaned)) {
        out.push(cleaned);
      }
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        const cleaned = readNonEmptyString(item);
        if (cleaned && !isSensitiveSsnValue(cleaned) && !containsEmbeddedSsn(cleaned)) {
          out.push(cleaned);
        }
      }
    }
  }
  return out;
}

function extractCollectionIdFromLinks(rawLinks: unknown): string | null {
  const links = readRecord(rawLinks);
  if (!links) {
    return null;
  }
  const directCol = readRecord(links['collection']);
  if (directCol) {
    const href = readNonEmptyString(directCol['href']);
    const fromHref = extractCollectionIdFromUri(href);
    if (fromHref) {
      return fromHref;
    }
    if (href && BARE_NUMERIC_ID_RE.test(href)) {
      return href;
    }
  }
  for (const val of Object.values(links)) {
    const rec = readRecord(val);
    const href = rec ? readNonEmptyString(rec['href']) : null;
    const fromHref = extractCollectionIdFromUri(href);
    if (fromHref) {
      return fromHref;
    }
  }
  return null;
}

function extractCollectionIdFromSourceRefs(rawSources: unknown, mode: 'uri' | 'ref'): string | null {
  for (const src of readRecordArray(rawSources)) {
    const desc = readNonEmptyString(src['description']);
    const descId = readNonEmptyString(src['descriptionId']);
    if (mode === 'uri') {
      const found = extractCollectionIdFromUri(desc) ?? extractCollectionIdFromUri(descId);
      if (found) {
        return found;
      }
    } else {
      const found = extractCollectionIdFromRef(descId) ?? extractCollectionIdFromRef(desc);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function isCollectionFieldToken(token: string): boolean {
  return token === 'collectionid' || token === 'fscollectionid' || token === 'collection';
}

function extractCollectionIdFromFields(rawFields: unknown): string | null {
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    const shortType = rawType ? normalizeFieldFilterToken(shortFactType(rawType)) : '';
    const values = readRecordArray(field['values']);
    const hasCollectionLabel = values.some((v) => {
      const label = readNonEmptyString(v['labelId']);
      return label ? isCollectionFieldToken(normalizeFieldFilterToken(label)) : false;
    });
    if (!isCollectionFieldToken(shortType) && !hasCollectionLabel) {
      continue;
    }
    const text = extractFieldValueText(field);
    if (!text) {
      continue;
    }
    const fromUri = extractCollectionIdFromUri(text);
    if (fromUri) {
      return fromUri;
    }
    if (BARE_NUMERIC_ID_RE.test(text)) {
      return text;
    }
  }
  return null;
}

function extractDirectCollectionProp(container: Record<string, unknown> | null | undefined): string | null {
  if (!container) {
    return null;
  }
  for (const key of ['collectionId', 'collection_id', 'FS_COLLECTION_ID', 'collection'] as const) {
    const raw = container[key];
    if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
      return String(raw);
    }
    const text = readNonEmptyString(raw);
    if (!text) {
      continue;
    }
    const fromUri = extractCollectionIdFromUri(text);
    if (fromUri) {
      return fromUri;
    }
    if (BARE_NUMERIC_ID_RE.test(text)) {
      return text;
    }
  }
  return null;
}

export function extractCollectionId(options: {
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly entry?: Record<string, unknown> | null | undefined;
  readonly gedcomx?: Record<string, unknown> | null | undefined;
  readonly persons?: readonly Record<string, unknown>[] | undefined;
  readonly citation?: string | null | undefined;
}): string | null {
  const { sourceDescs, entry, gedcomx, persons = [], citation } = options;
  const entryMeta = readRecord(entry?.['meta']);
  const gedcomxMeta = readRecord(gedcomx?.['meta']);

  // Pass 1: Explicit collection URIs take priority over local description IDs such as sd_c_1.
  for (const sd of sourceDescs) {
    const fromAbout = extractCollectionIdFromUri(readNonEmptyString(sd['about']));
    if (fromAbout) {
      return fromAbout;
    }
    const comp = readRecord(sd['componentOf']);
    if (comp) {
      const fromComp =
        extractCollectionIdFromUri(readNonEmptyString(comp['description'])) ??
        extractCollectionIdFromUri(readNonEmptyString(comp['descriptionId']));
      if (fromComp) {
        return fromComp;
      }
    }
    const fromLinks = extractCollectionIdFromLinks(sd['links']);
    if (fromLinks) {
      return fromLinks;
    }
    for (const ident of extractAllIdentifierStrings(sd)) {
      const fromIdent = extractCollectionIdFromUri(ident);
      if (fromIdent) {
        return fromIdent;
      }
    }
    const fromSources = extractCollectionIdFromSourceRefs(sd['sources'], 'uri');
    if (fromSources) {
      return fromSources;
    }
  }

  for (const container of [gedcomx, entry]) {
    if (!container) {
      continue;
    }
    for (const ident of extractAllIdentifierStrings(container)) {
      const fromIdent = extractCollectionIdFromUri(ident);
      if (fromIdent) {
        return fromIdent;
      }
    }
  }

  const fromContainerLinks =
    extractCollectionIdFromLinks(gedcomx?.['links']) ??
    extractCollectionIdFromLinks(entry?.['links']) ??
    extractCollectionIdFromLinks(gedcomxMeta?.['links']) ??
    extractCollectionIdFromLinks(entryMeta?.['links']);
  if (fromContainerLinks) {
    return fromContainerLinks;
  }

  // Pass 2: Explicit collectionId / FS_COLLECTION_ID properties and GEDCOM X fields.
  const fromDirectProp =
    extractDirectCollectionProp(entry) ??
    extractDirectCollectionProp(entryMeta) ??
    extractDirectCollectionProp(gedcomx) ??
    extractDirectCollectionProp(gedcomxMeta);
  if (fromDirectProp) {
    return fromDirectProp;
  }
  const fromGedcomxFields = extractCollectionIdFromFields(gedcomx?.['fields']);
  if (fromGedcomxFields) {
    return fromGedcomxFields;
  }
  for (const sd of sourceDescs) {
    const fromSdProp = extractDirectCollectionProp(sd) ?? extractDirectCollectionProp(readRecord(sd['meta']));
    if (fromSdProp) {
      return fromSdProp;
    }
    const fromSdFields = extractCollectionIdFromFields(sd['fields']);
    if (fromSdFields) {
      return fromSdFields;
    }
  }
  for (const person of persons) {
    const fromPersonFields = extractCollectionIdFromFields(person['fields']);
    if (fromPersonFields) {
      return fromPersonFields;
    }
  }

  // Pass 3: Structured sd_c_<digits> / c_<digits> references and collection-typed numeric IDs.
  for (const sd of sourceDescs) {
    const comp = readRecord(sd['componentOf']);
    if (comp) {
      const fromCompRef =
        extractCollectionIdFromRef(readNonEmptyString(comp['descriptionId'])) ??
        extractCollectionIdFromRef(readNonEmptyString(comp['description']));
      if (fromCompRef) {
        return fromCompRef;
      }
    }
    const sdId = readNonEmptyString(sd['id']);
    const fromSdRef = extractCollectionIdFromRef(sdId);
    if (fromSdRef) {
      return fromSdRef;
    }
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (resType.includes('collection') && sdId && BARE_NUMERIC_ID_RE.test(sdId)) {
      return sdId;
    }
    const fromSourcesRef = extractCollectionIdFromSourceRefs(sd['sources'], 'ref');
    if (fromSourcesRef) {
      return fromSourcesRef;
    }
  }

  for (const person of persons) {
    const fromPersonSourceRef = extractCollectionIdFromSourceRefs(person['sources'], 'ref');
    if (fromPersonSourceRef) {
      return fromPersonSourceRef;
    }
  }

  // Pass 4: Fallback to explicit collection URL inside citation text.
  return extractCollectionIdFromUri(citation ?? null);
}

function extractFourDigitYear(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const match = /\b(1\d{3}|20\d{2})\b/.exec(raw);
  return match?.[1] ?? null;
}

function extractTreeSearchLifespan(
  primary: Record<string, unknown> | undefined,
  birth: { readonly date: string | null; readonly place: string | null },
  death: { readonly date: string | null; readonly place: string | null }
): string | null {
  const display = primary ? readRecord(primary['display']) : null;
  const displayLifespan = display ? readNonEmptyString(display['lifespan']) : null;
  if (displayLifespan) {
    return displayLifespan;
  }
  const birthYear = extractFourDigitYear(birth.date);
  const deathYear = extractFourDigitYear(death.date);
  if (birthYear && deathYear) {
    return `${birthYear}-${deathYear}`;
  }
  if (birthYear) {
    return `${birthYear}-`;
  }
  if (deathYear) {
    return `-${deathYear}`;
  }
  return null;
}

function extractTreeRefKey(ref: unknown): string | null {
  const raw = extractRecordPersonRefId(ref);
  if (!raw) {
    return null;
  }
  const qIdx = raw.indexOf('?');
  const cleaned = (qIdx === -1 ? raw : raw.slice(0, qIdx)).trim();
  return cleaned ? cleaned.toUpperCase() : null;
}

function collectPersonLookupKeys(person: Record<string, unknown>): string[] {
  const keys: string[] = [];
  const id = readNonEmptyString(person['id'])?.toUpperCase();
  if (id) {
    keys.push(id);
  }
  for (const persistent of extractPersistentIdentifiers(person)) {
    const tail = extractTreeRefKey({ resource: persistent });
    if (tail) {
      keys.push(tail);
    }
  }
  return keys;
}

function extractSearchRelatives(
  gedcomx: Record<string, unknown> | null,
  persons: readonly Record<string, unknown>[],
  primaryKeys: ReadonlySet<string>
): { readonly parents: readonly string[]; readonly spouses: readonly string[] } {
  if (!gedcomx || primaryKeys.size === 0) {
    return { parents: [], spouses: [] };
  }
  const personNameById = new Map<string, string>();
  for (const person of persons) {
    const name = extractPersonName(person);
    if (name === '(unknown name)') {
      continue;
    }
    for (const key of collectPersonLookupKeys(person)) {
      if (!personNameById.has(key)) {
        personNameById.set(key, name);
      }
    }
  }

  const parents: string[] = [];
  const spouses: string[] = [];
  const seenParents = new Set<string>();
  const seenSpouses = new Set<string>();

  const addRelativeName = (target: string[], seen: Set<string>, relId: string | null): void => {
    if (!relId || primaryKeys.has(relId)) {
      return;
    }
    const name = personNameById.get(relId);
    if (!name || seen.has(name)) {
      return;
    }
    seen.add(name);
    target.push(name);
  };

  for (const rel of readRecordArray(gedcomx['relationships'])) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractTreeRefKey(rel['person1']);
    const p2 = extractTreeRefKey(rel['person2']);
    if (type.includes('parentchild')) {
      if (p2 && primaryKeys.has(p2)) {
        addRelativeName(parents, seenParents, p1);
      }
    } else if (type.includes('couple')) {
      if (p1 && primaryKeys.has(p1)) {
        addRelativeName(spouses, seenSpouses, p2);
      } else if (p2 && primaryKeys.has(p2)) {
        addRelativeName(spouses, seenSpouses, p1);
      }
    }
  }

  for (const rel of readRecordArray(gedcomx['childAndParentsRelationships'])) {
    const childId = extractTreeRefKey(rel['child']);
    if (!childId || !primaryKeys.has(childId)) {
      continue;
    }
    const parent1Id = extractTreeRefKey(rel['parent1']) ?? extractTreeRefKey(rel['father']);
    const parent2Id = extractTreeRefKey(rel['parent2']) ?? extractTreeRefKey(rel['mother']);
    addRelativeName(parents, seenParents, parent1Id);
    addRelativeName(parents, seenParents, parent2Id);
  }

  return { parents, spouses };
}

function buildTreeSearchSnippet(
  primary: Record<string, unknown> | undefined,
  birth: { readonly date: string | null; readonly place: string | null },
  death: { readonly date: string | null; readonly place: string | null },
  title: string | null,
  citation: string | null
): string | null {
  const display = primary ? readRecord(primary['display']) : null;
  const lifespan = display ? readNonEmptyString(display['lifespan']) : null;
  const parts: string[] = [];
  if (lifespan) {
    parts.push(lifespan);
  }
  if (birth.date || birth.place) {
    parts.push(`b. ${[birth.date, birth.place].filter(Boolean).join(', ')}`);
  }
  if (death.date || death.place) {
    parts.push(`d. ${[death.date, death.place].filter(Boolean).join(', ')}`);
  }
  if (parts.length > 0) {
    const summary = parts.join(' | ');
    if (summary !== title) {
      return summary;
    }
  }
  if (citation && citation !== title) {
    return citation;
  }
  return null;
}

function extractTreePidFromSearchHit(
  rawEntryId: string | null,
  primary: Record<string, unknown> | undefined,
  linkHref: string | null,
  ark: string | null
): string | null {
  if (rawEntryId && PID_RE.test(rawEntryId.toUpperCase())) {
    return rawEntryId.toUpperCase();
  }
  const primaryId = primary ? readNonEmptyString(primary['id']) : null;
  if (primaryId && PID_RE.test(primaryId.toUpperCase())) {
    return primaryId.toUpperCase();
  }
  if (linkHref) {
    const urlMatch = TREE_PERSON_URL_PID_RE.exec(linkHref);
    if (urlMatch?.[1]) {
      return urlMatch[1].toUpperCase();
    }
  }
  if (ark) {
    const arkPidMatch = /ark:\/61903\/4:1:([A-Za-z0-9]{4}-[A-Za-z0-9]{3})$/i.exec(ark);
    if (arkPidMatch?.[1]) {
      return arkPidMatch[1].toUpperCase();
    }
  }
  return null;
}

function extractCoverageEvent(sourceDescs: readonly Record<string, unknown>[]): {
  readonly type: string | null;
  readonly date: string | null;
  readonly place: string | null;
} | null {
  for (const sd of sourceDescs) {
    for (const cov of readRecordArray(sd['coverage'])) {
      const temporal = readRecord(cov['temporal']);
      const spatial = readRecord(cov['spatial']);
      const date = temporal
        ? (readNonEmptyString(temporal['original']) ??
          extractFirstFieldText(temporal['fields'], 'Date') ??
          readNonEmptyString(temporal['formal']))
        : null;
      const rawPlace = spatial
        ? (readNonEmptyString(spatial['original']) ??
          extractFirstFieldText(spatial['fields'], 'Place') ??
          readNonEmptyString(spatial['description']))
        : null;
      const place = normalizePlaceText(rawPlace);
      if (date !== null || place !== null) {
        const rawRecordType = readNonEmptyString(cov['recordType']);
        return {
          type: rawRecordType ? shortFactType(rawRecordType) : null,
          date,
          place,
        };
      }
    }
  }
  return null;
}

function pickBestEventFact(facts: readonly FsFactSummary[]): FsFactSummary | null {
  const withDetails = facts.filter((fact) => fact.date !== null || fact.place !== null);
  if (withDetails.length === 0) {
    return null;
  }
  return (
    withDetails.find((fact) => fact.date !== null && fact.place !== null) ??
    withDetails.find((fact) => fact.date !== null) ??
    withDetails[0] ??
    null
  );
}

function extractPrimarySearchEvent(options: {
  readonly primaryFacts: readonly FsFactSummary[];
  readonly birth: { readonly date: string | null; readonly place: string | null };
  readonly death: { readonly date: string | null; readonly place: string | null };
  readonly gedcomx: Record<string, unknown> | null;
  readonly relationshipFacts?: readonly FsFactSummary[] | undefined;
  readonly sourceDescs: readonly Record<string, unknown>[];
}): {
  readonly type: string | null;
  readonly date: string | null;
  readonly place: string | null;
} {
  const { primaryFacts, birth, death, gedcomx, relationshipFacts, sourceDescs } = options;
  const nonVitalPrimary = primaryFacts.filter((fact) => {
    const lower = fact.type.toLowerCase();
    return lower !== 'birth' && lower !== 'death';
  });
  const bestPrimaryEvent = pickBestEventFact(nonVitalPrimary);
  if (bestPrimaryEvent) {
    return {
      type: bestPrimaryEvent.type,
      date: bestPrimaryEvent.date,
      place: bestPrimaryEvent.place,
    };
  }

  const relFacts: FsFactSummary[] = relationshipFacts ? [...relationshipFacts] : [];
  if (relFacts.length === 0 && gedcomx) {
    for (const rel of readRecordArray(gedcomx['relationships'])) {
      relFacts.push(...extractFacts(rel));
    }
  }
  if (relFacts.length > 0) {
    const bestRelEvent = pickBestEventFact(relFacts);
    if (bestRelEvent) {
      return {
        type: bestRelEvent.type,
        date: bestRelEvent.date,
        place: bestRelEvent.place,
      };
    }
  }

  const coverageEvent = extractCoverageEvent(sourceDescs);
  const coverageTypeLower = coverageEvent?.type?.toLowerCase() ?? null;
  if (
    coverageEvent &&
    coverageTypeLower !== null &&
    coverageTypeLower !== 'birth' &&
    coverageTypeLower !== 'death'
  ) {
    return coverageEvent;
  }

  const deathFact = pickBestEventFact(primaryFacts.filter((f) => f.type.toLowerCase() === 'death'));
  const birthFact = pickBestEventFact(primaryFacts.filter((f) => f.type.toLowerCase() === 'birth'));

  if (coverageTypeLower === 'birth' && (birth.date !== null || birth.place !== null)) {
    return { type: 'Birth', date: birth.date, place: birth.place };
  }
  if (deathFact || death.date !== null || death.place !== null) {
    return {
      type: 'Death',
      date: death.date ?? deathFact?.date ?? null,
      place: selectMoreSpecificPlace(death.place, deathFact?.place ?? null),
    };
  }
  if (birthFact || birth.date !== null || birth.place !== null) {
    return {
      type: 'Birth',
      date: birth.date ?? birthFact?.date ?? null,
      place: selectMoreSpecificPlace(birth.place, birthFact?.place ?? null),
    };
  }
  if (coverageEvent) {
    return coverageEvent;
  }
  return { type: null, date: null, place: null };
}

const BARE_IMAGE_ARK_PARAM_RE = /(?:^|[?&])(?:arkName|imageArk|ark)=(3:1:[A-Za-z0-9._-]+)/i;

function extractImageArkFromText(text: string): string | null {
  const direct = IMAGE_ARK_RE.exec(text);
  if (direct?.[1]) {
    return direct[1];
  }
  const paramMatch = BARE_IMAGE_ARK_PARAM_RE.exec(text);
  if (paramMatch?.[1]) {
    return `ark:/61903/${paramMatch[1]}`;
  }
  return null;
}

function extractImageArkFromCandidate(candidate: string | null | undefined): string | null {
  if (!candidate) {
    return null;
  }
  const direct = extractImageArkFromText(candidate);
  if (direct) {
    return direct;
  }
  if (candidate.includes('%')) {
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded !== candidate) {
        return extractImageArkFromText(decoded);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractImageArkFromFields(rawFields: unknown): string | null {
  for (const field of readRecordArray(rawFields)) {
    for (const val of readRecordArray(field['values'])) {
      for (const candidate of [readNonEmptyString(val['resource']), readNonEmptyString(val['text'])]) {
        const found = extractImageArkFromCandidate(candidate);
        if (found) {
          return found;
        }
      }
    }
  }
  return null;
}

function extractImageArkFromLinks(container: Record<string, unknown>): string | null {
  const links = readRecord(container['links']);
  if (links) {
    for (const preferredKey of ['image', 'digital-artifact', 'record']) {
      const linkObj = readRecord(links[preferredKey]);
      const found = extractImageArkFromCandidate(linkObj ? readNonEmptyString(linkObj['href']) : null);
      if (found) {
        return found;
      }
    }
    for (const linkVal of Object.values(links)) {
      const linkObj = readRecord(linkVal);
      const found = extractImageArkFromCandidate(linkObj ? readNonEmptyString(linkObj['href']) : null);
      if (found) {
        return found;
      }
    }
  }
  for (const linkItem of readRecordArray(container['link'])) {
    const found = extractImageArkFromCandidate(readNonEmptyString(linkItem['href']));
    if (found) {
      return found;
    }
  }
  return null;
}

function extractImageArkFromSourceDescription(sd: Record<string, unknown>): string | null {
  const about = readNonEmptyString(sd['about']);
  const persistentIds = extractPersistentIdentifiers(sd);
  const allIds = extractAllIdentifierStrings(sd);
  const descriptor = readRecord(sd['descriptor']);
  const descriptorResource = descriptor ? readNonEmptyString(descriptor['resource']) : null;

  for (const candidate of [about, ...persistentIds, ...allIds, descriptorResource]) {
    const found = extractImageArkFromCandidate(candidate);
    if (found) {
      return found;
    }
  }
  return extractImageArkFromLinks(sd) ?? extractImageArkFromFields(sd['fields']);
}

export function extractSearchHitImageArk(options: {
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly entry?: Record<string, unknown> | null | undefined;
  readonly gedcomx?: Record<string, unknown> | null | undefined;
}): string | null {
  const descById = new Map<string, Record<string, unknown>>();
  for (const sd of options.sourceDescs) {
    const id = readNonEmptyString(sd['id']);
    if (id) {
      descById.set(id, sd);
    }
  }

  // Prefer DigitalArtifact descriptions referenced by the Record sourceDescription in order.
  for (const sd of options.sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (!resType.includes('record')) {
      continue;
    }
    for (const ref of readRecordArray(sd['sources'])) {
      const refId =
        readNonEmptyString(ref['descriptionId']) ??
        readNonEmptyString(ref['description'])?.replace(/^#/, '') ??
        null;
      if (!refId) {
        continue;
      }
      const target = descById.get(refId);
      if (target) {
        const found = extractImageArkFromSourceDescription(target);
        if (found) {
          return found;
        }
      }
    }
  }

  // Next check any DigitalArtifact sourceDescription directly.
  for (const sd of options.sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (resType.endsWith('/digitalartifact') || resType === 'digitalartifact') {
      const found = extractImageArkFromSourceDescription(sd);
      if (found) {
        return found;
      }
    }
  }

  // Fallback: inspect remaining sourceDescriptions, entry/gedcomx links, and fields.
  for (const sd of options.sourceDescs) {
    const found = extractImageArkFromSourceDescription(sd);
    if (found) {
      return found;
    }
  }

  for (const container of [options.entry, options.gedcomx]) {
    if (!container) {
      continue;
    }
    const found = extractImageArkFromLinks(container);
    if (found) {
      return found;
    }
  }

  return options.gedcomx ? extractImageArkFromFields(options.gedcomx['fields']) : null;
}

export function normalizeSearchResponse(
  payload: unknown,
  params: FsSearchParams,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSearchResult {
  const root = readRecord(payload);
  const entries = root ? readRecordArray(root['entries']) : [];
  const totalRaw = root?.['results'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : entries.length;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const hits: FsSearchHit[] = [];

  for (const entry of entries.slice(0, params.limit)) {
    const content = readRecord(entry['content']);
    const gedcomx = content ? readRecord(content['gedcomx']) : null;
    const persons = gedcomx ? readRecordArray(gedcomx['persons']) : [];
    const rawEntryId = readNonEmptyString(entry['id']);
    const entryPersonaArk =
      rawEntryId && params.scope === 'records'
        ? (PERSONA_ARK_RE.exec(rawEntryId)?.[1] ??
          (/^[A-Za-z0-9._-]+$/.test(rawEntryId) ? `ark:/61903/1:1:${rawEntryId}` : null))
        : null;

    const matchedByArk = entryPersonaArk
      ? persons.find((p) =>
          extractPersistentIdentifiers(p).some((id) =>
            id.toLowerCase().includes(entryPersonaArk.toLowerCase())
          )
        )
      : undefined;
    const matchedByTreeId =
      rawEntryId && params.scope === 'tree'
        ? persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === rawEntryId.toUpperCase())
        : undefined;
    const primary =
      matchedByArk ?? matchedByTreeId ?? persons.find((p) => p['principal'] === true) ?? persons[0];
    const facts = primary ? extractFacts(primary) : [];
    const birth = primary ? extractVital(primary, facts, 'birth') : { date: null, place: null };
    const death = primary ? extractVital(primary, facts, 'death') : { date: null, place: null };
    const entryId =
      rawEntryId ?? (primary ? readNonEmptyString(primary['id']) : null) ?? `hit-${hits.length + 1}`;
    const links = readRecord(entry['links']);
    const personLink = links ? (readRecord(links['person']) ?? readRecord(links['record'])) : null;
    const linkHref = personLink ? readNonEmptyString(personLink['href']) : null;
    const score = readFiniteNumber(entry['score']);
    const confidence = readFiniteNumber(entry['confidence']);

    const sourceDescs = gedcomx ? readRecordArray(gedcomx['sourceDescriptions']) : [];
    let sdTitle: string | null = null;
    let rawCitation: string | null = null;
    const persistentIds: string[] = [];

    for (const sd of sourceDescs) {
      if (!sdTitle) {
        sdTitle = readLocalizedText(sd['titles']);
      }
      if (!rawCitation) {
        rawCitation = readLocalizedText(sd['citations']);
      }
      persistentIds.push(...extractPersistentIdentifiers(sd));
    }

    const resolvedPrimaryName = primary ? extractPersonName(primary) : null;
    const rawTitle = readNonEmptyString(entry['title']) ?? sdTitle;
    const title = replaceUnknownTitlePrefix(rawTitle, resolvedPrimaryName);
    const citation = cleanCitationText(rawCitation);
    const collectionId = extractCollectionId({
      sourceDescs,
      entry,
      gedcomx,
      persons,
      citation,
    });
    const collectionTitle = inferCollectionTitle(sourceDescs, title, citation, [entry, gedcomx]);
    const gedcomxId = gedcomx ? readNonEmptyString(gedcomx['id']) : null;
    const primaryPersistentIds = primary ? extractPersistentIdentifiers(primary) : [];

    const arkSearchCorpus = [
      ...primaryPersistentIds,
      rawEntryId ?? '',
      linkHref ?? '',
      citation ?? '',
      gedcomxId ?? '',
      ...persistentIds,
    ].join(' ');
    const personaArkMatch = PERSONA_ARK_RE.exec(arkSearchCorpus);
    const anyArkMatch = ANY_ARK_RE.exec(arkSearchCorpus);

    let canonicalArk: string | null = null;
    let resolvedUrl: string | null = null;
    let treePid: string | null = null;

    if (params.scope === 'records') {
      canonicalArk = entryPersonaArk ?? personaArkMatch?.[1] ?? anyArkMatch?.[1] ?? null;
      resolvedUrl = canonicalArk ? `${webOrigin}/${canonicalArk}` : linkHref;
    } else {
      canonicalArk = anyArkMatch?.[1] ?? null;
      treePid = extractTreePidFromSearchHit(rawEntryId, primary, linkHref, canonicalArk);
      if (treePid) {
        resolvedUrl = buildPersonWebUrl(env, treePid);
      } else if (linkHref && !/\/platform\//i.test(linkHref)) {
        resolvedUrl = linkHref;
      } else if (canonicalArk) {
        resolvedUrl = `${webOrigin}/${canonicalArk}`;
      } else {
        resolvedUrl = linkHref;
      }
    }

    const primaryEvent = extractPrimarySearchEvent({
      primaryFacts: facts,
      birth,
      death,
      gedcomx,
      sourceDescs,
    });

    const lifespan = params.scope === 'tree' ? extractTreeSearchLifespan(primary, birth, death) : null;
    const living =
      params.scope === 'tree' && primary && typeof primary['living'] === 'boolean' ? primary['living'] : null;
    const primaryRelKeys = new Set<string>();
    if (primary) {
      for (const key of collectPersonLookupKeys(primary)) {
        primaryRelKeys.add(key);
      }
    }
    if (treePid) {
      primaryRelKeys.add(treePid.toUpperCase());
    }
    if (entryPersonaArk) {
      const arkTail = extractTreeRefKey({ resource: entryPersonaArk });
      if (arkTail) {
        primaryRelKeys.add(arkTail);
      }
    }
    const searchRelatives = extractSearchRelatives(gedcomx, persons, primaryRelKeys);

    const snippet =
      params.scope === 'tree'
        ? buildTreeSearchSnippet(primary, birth, death, title, citation)
        : (title ?? citation);

    const imageArk =
      params.scope === 'records' ? extractSearchHitImageArk({ sourceDescs, entry, gedcomx }) : null;

    const safeTitle = scrubNullableSsnText(title);
    const safeCitation = scrubNullableSsnText(citation);
    const safeSnippet = scrubNullableSsnText(snippet);

    hits.push({
      id: entryId,
      pid: treePid,
      living,
      title: safeTitle,
      citation: safeCitation,
      score,
      confidence,
      name: resolvedPrimaryName ?? safeTitle ?? '(untitled hit)',
      lifespan,
      parents: searchRelatives.parents,
      spouses: searchRelatives.spouses,
      birth,
      death,
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      event_type: primaryEvent.type,
      event_date: primaryEvent.date,
      event_place: primaryEvent.place,
      collection_id: collectionId,
      collection_title: collectionTitle,
      ark: canonicalArk,
      image_ark: imageArk,
      url: resolvedUrl,
      snippet: safeSnippet,
    });
  }

  const hint = buildRecordsSearchHint(params, total);
  return {
    ok: true,
    scope: params.scope,
    query_summary: buildGedcomXSearchQuery(params),
    total,
    returned: hits.length,
    hits,
    warnings: collectSearchWarnings(params, total),
    ...(hint ? { hint } : {}),
    web_url: buildSearchWebUrl(env, params),
    transport,
  };
}

function extractRecordPersonRefId(ref: unknown): string | null {
  const rec = readRecord(ref);
  if (!rec) {
    return null;
  }
  const resourceId = readNonEmptyString(rec['resourceId']);
  if (resourceId) {
    return resourceId;
  }
  const resource = readNonEmptyString(rec['resource']);
  if (!resource) {
    return null;
  }
  const hashIdx = resource.lastIndexOf('#');
  if (hashIdx !== -1 && hashIdx < resource.length - 1) {
    return resource.slice(hashIdx + 1);
  }
  const slashIdx = resource.lastIndexOf('/');
  return slashIdx === -1 ? resource : resource.slice(slashIdx + 1) || null;
}

const RECORD_EVENT_FIELD_KEY_RE =
  /(?:^|_)(?:event|census|obituary|residence|marriage|death|burial|record)(?:_?(?:date|year))$/i;
const RECORD_BIRTH_FIELD_KEY_RE = /(?:^|_)(?:birth|bir)(?:_?(?:date|year))(?:_alt_orig)?$/i;
const YEAR_RANGE_RE = /\+?\b(?:1\d{3}|20\d{2})\s*(?:[-–/]|\bto\b)\s*\+?(?:1\d{3}|20\d{2})\b/gi;

function extractPlausibleYears(text: string | null, maxPlausibleYear: number): number[] {
  if (!text) {
    return [];
  }
  const years: number[] = [];
  const regex = /\b(1\d{3}|20\d{2})\b/g;
  for (const match of text.matchAll(regex)) {
    const rawYear = match[1];
    if (!rawYear) {
      continue;
    }
    const parsed = Number.parseInt(rawYear, 10);
    if (parsed >= 1000 && parsed <= maxPlausibleYear) {
      years.push(parsed);
    }
  }
  return years;
}

export function computeRecordPrivacyWarning(options: {
  readonly title?: string | null | undefined;
  readonly collectionTitle?: string | null | undefined;
  readonly persons: readonly FsRecordPerson[];
  readonly principalIndex: number;
  readonly relationshipFacts: readonly FsRecordRelationshipFact[];
  readonly recordFields: Readonly<Record<string, string>>;
  readonly coverageDates: readonly string[];
  readonly currentYear?: number | undefined;
}): string | null {
  const currentYear = options.currentYear ?? new Date().getUTCFullYear();
  const maxPlausibleYear = currentYear + 1;
  const livingBirthCutoffYear = currentYear - FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS;

  const hasRecentEventYear = (text: string | null): boolean =>
    extractPlausibleYears(text, maxPlausibleYear).some(
      (year) => year >= FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR
    );

  // Inspect ONLY structured event/fact years, never collection_title or title year ranges.
  for (const person of options.persons) {
    for (const fact of person.facts) {
      if (fact.type.toLowerCase() !== 'birth' && hasRecentEventYear(fact.date)) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  for (const relFact of options.relationshipFacts) {
    if (hasRecentEventYear(relFact.date)) {
      return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
    }
  }

  for (const covDate of options.coverageDates) {
    const withoutRanges = covDate.replace(YEAR_RANGE_RE, ' ');
    if (hasRecentEventYear(withoutRanges)) {
      return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
    }
  }

  for (const [key, value] of Object.entries(options.recordFields)) {
    if (RECORD_EVENT_FIELD_KEY_RE.test(key)) {
      const withoutRanges = value.replace(YEAR_RANGE_RE, ' ');
      if (hasRecentEventYear(withoutRanges)) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  for (let i = 0; i < options.persons.length; i += 1) {
    if (i === options.principalIndex) {
      continue;
    }
    const person = options.persons[i];
    if (!person) {
      continue;
    }
    for (const fact of person.facts) {
      if (
        fact.type.toLowerCase() === 'birth' &&
        extractPlausibleYears(fact.date, maxPlausibleYear).some((year) => year >= livingBirthCutoffYear)
      ) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
    for (const [key, value] of Object.entries(person.indexed_fields)) {
      if (
        RECORD_BIRTH_FIELD_KEY_RE.test(key) &&
        extractPlausibleYears(value, maxPlausibleYear).some((year) => year >= livingBirthCutoffYear)
      ) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  return null;
}

export function computeDossierPrivacyWarning(options: {
  readonly person: FsPersonResult | null;
  readonly ancestry: FsAncestryResult | null;
  readonly currentYear?: number | undefined;
}): string | null {
  if (options.person?.living || options.ancestry?.contains_living) {
    return FAMILYSEARCH_LIVING_WARNING;
  }
  const person = options.person;
  if (!person) {
    return null;
  }
  const currentYear = options.currentYear ?? new Date().getUTCFullYear();
  const maxPlausibleYear = currentYear + 1;
  const livingBirthCutoffYear = currentYear - FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS;
  const relatives: readonly FsRelatedPerson[] = [...person.parents, ...person.spouses, ...person.children];
  for (const rel of relatives) {
    if (rel.living === true) {
      return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
    }
    if (rel.lifespan) {
      if (/\bliving\b/i.test(rel.lifespan)) {
        return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
      }
      if (rel.living !== false) {
        const match = /^\s*(1\d{3}|20\d{2})\s*[-–]\s*$/.exec(rel.lifespan);
        if (match?.[1]) {
          const birthYear = Number.parseInt(match[1], 10);
          if (birthYear >= livingBirthCutoffYear && birthYear <= maxPlausibleYear) {
            return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
          }
        }
      }
    }
  }
  return null;
}

export function computeDossierSourceMemoryIds(
  sources: FsSourcesResult | null,
  memories: FsMemoriesResult | null
): readonly string[] {
  if (!sources || sources.sources.length === 0) {
    return [];
  }
  const existingMemoryIds = new Set<string>();
  for (const mem of memories?.memories ?? []) {
    const trimmedId = mem.id.trim();
    if (trimmedId) {
      existingMemoryIds.add(trimmedId);
    }
    const urlMemoryId = extractSourceMemoryId(mem.url);
    if (urlMemoryId) {
      existingMemoryIds.add(urlMemoryId);
    }
  }
  const seen = new Set<string>();
  const missingIds: string[] = [];
  for (const src of sources.sources) {
    const memoryId = src.memory_id?.trim() || extractSourceMemoryId(src.url);
    if (!memoryId || existingMemoryIds.has(memoryId) || seen.has(memoryId)) {
      continue;
    }
    seen.add(memoryId);
    missingIds.push(memoryId);
  }
  return missingIds;
}

export interface FsRecordFilmMetadata {
  readonly fhl_film_number: string | null;
  readonly digital_film_number: string | null;
  readonly image_number: string | null;
}

const FHL_FILM_TOKENS = new Set([
  'filmnbr',
  'filmnumber',
  'fsfilmnbr',
  'fsfilmnumber',
  'fhlfilm',
  'fhlfilmnbr',
  'fhlfilmnumber',
  'gsfilm',
  'gsfilmnbr',
  'gsfilmnumber',
  'microfilmnbr',
  'microfilmnumber',
  'sourcefilmnbr',
  'sourcefilmnumber',
]);

const DIGITAL_FILM_TOKENS = new Set([
  'digitalfilm',
  'digitalfilmid',
  'digitalfilmno',
  'digitalfilmnbr',
  'digitalfilmnumber',
  'fsdigitalfilmid',
  'fsdigitalfilmno',
  'fsdigitalfilmnbr',
  'fsdigitalfilmnumber',
  'dgs',
  'dgsno',
  'dgsnbr',
  'dgsnumber',
  'fsdgs',
  'fsdgsno',
  'fsdgsnbr',
  'fsdgsnumber',
  'digitalfolder',
  'digitalfolderid',
  'digitalfolderno',
  'digitalfoldernbr',
  'digitalfoldernumber',
  'fsdigitalfolderid',
  'fsdigitalfolderno',
  'fsdigitalfoldernbr',
  'fsdigitalfoldernumber',
  'imagegroupno',
  'imagegroupnbr',
  'imagegroupnumber',
  'fsimagegroupno',
  'fsimagegroupnbr',
  'fsimagegroupnumber',
  'ign',
  'fsign',
]);

const AUTHORITATIVE_IMAGE_NUMBER_TOKENS = new Set(['fsimagenbr', 'fsimagenumber']);

const FALLBACK_IMAGE_NUMBER_TOKENS = new Set([
  'imagenbr',
  'imagenumber',
  'imageindex',
  'fsfolderimageseq',
  'folderimageseq',
]);

const IMS_IMAGE_ID_TOKENS = new Set([
  'fsimsimageid',
  'imsimageid',
  'fseasyimageid',
  'easyimageid',
  'fsimageid',
  'imageid',
]);
const IMS_IMAGE_PATH_RE = /(?:^|\/)(\d{5,12})_(\d+)(?:\.[A-Za-z0-9]+)?$/;
const DGS_URI_RE = /\bdgs:(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i;
const FILM_PATH_DGS_RE =
  /\/(?:search\/film|records\/images\/film|film)\/(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:[/?#]|$)/i;
const QUERY_DGS_PARAM_RE =
  /[?&](?:digitalFilmNumber|digital_film_number|imageGroupNumber|image_group_number|dgs|dgsNumber)=(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:[&#]|$)/i;
const CITATION_DGS_RE =
  /\b(?:(?:digital\s+(?:folder|film)|image\s+group)\s*(?:number|no\.?|nbr\.?|#)?|dgs\s*(?:number|no\.?|nbr\.?|#)?)\s*[:#-]?\s*(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i;

function extractDgsFromSourceUri(candidate: string): string | null {
  const match =
    DGS_URI_RE.exec(candidate) ?? FILM_PATH_DGS_RE.exec(candidate) ?? QUERY_DGS_PARAM_RE.exec(candidate);
  return match?.[1] ? normalizeDgsNumber(match[1]) : null;
}

function extractLinkHrefsFromRecord(container: Record<string, unknown>): string[] {
  const links = readRecord(container['links']);
  if (!links) {
    return [];
  }
  const hrefs: string[] = [];
  for (const rawLink of Object.values(links)) {
    const linkRec = readRecord(rawLink);
    const href = linkRec ? readNonEmptyString(linkRec['href']) : readNonEmptyString(rawLink);
    if (href) {
      hrefs.push(href);
    }
  }
  return hrefs;
}

function normalizeImageNumberText(raw: string): string | null {
  const trimmed = collapseWhitespace(raw);
  if (!trimmed) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const stripped = trimmed.replace(/^0+/, '');
    return stripped || '0';
  }
  return trimmed;
}

function parseJsonObjectSegments(raw: string): Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return isPlainRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(trimmed);
  if (whole) {
    return [whole];
  }
  const results: Record<string, unknown>[] = [];
  for (const part of trimmed.split(/;\s*/)) {
    const segment = part.trim();
    if (!segment.startsWith('{')) {
      continue;
    }
    const obj = tryParse(segment);
    if (obj) {
      results.push(obj);
    }
  }
  return results;
}

export function extractRecordFilmMetadata(options: {
  readonly rootFields?: unknown;
  readonly sourceDescs?: readonly Record<string, unknown>[];
  readonly rawPersons?: readonly Record<string, unknown>[];
  readonly recordFields?: Readonly<Record<string, string>>;
  readonly personFields?: readonly Readonly<Record<string, string>>[];
}): FsRecordFilmMetadata {
  let fhlFilmNumber: string | null = null;
  let digitalFilmNumber: string | null = null;
  let imageNumber: string | null = null;
  let imageNumberPriority = Number.POSITIVE_INFINITY;

  const setImageNumberCandidate = (raw: string, priority: number): void => {
    if (priority >= imageNumberPriority) {
      return;
    }
    const normalized = normalizeImageNumberText(raw);
    if (normalized !== null) {
      imageNumber = normalized;
      imageNumberPriority = priority;
    }
  };

  const applyKeyValue = (rawKey: string, rawValue: string): void => {
    const token = normalizeFieldFilterToken(rawKey);
    const cleaned = collapseWhitespace(rawValue);
    if (!token || !cleaned) {
      return;
    }
    if (!fhlFilmNumber && FHL_FILM_TOKENS.has(token)) {
      fhlFilmNumber = cleaned;
      return;
    }
    if (!digitalFilmNumber && DIGITAL_FILM_TOKENS.has(token)) {
      digitalFilmNumber = normalizeDgsNumber(cleaned);
      return;
    }
    if (AUTHORITATIVE_IMAGE_NUMBER_TOKENS.has(token)) {
      setImageNumberCandidate(cleaned, 1);
      return;
    }
    if (FALLBACK_IMAGE_NUMBER_TOKENS.has(token)) {
      setImageNumberCandidate(cleaned, 3);
      return;
    }
    if (IMS_IMAGE_ID_TOKENS.has(token)) {
      const imsMatch = DGS_CHILD_NAME_RE.exec(cleaned) ?? IMS_IMAGE_PATH_RE.exec(cleaned);
      if (imsMatch?.[1]) {
        if (!digitalFilmNumber) {
          digitalFilmNumber = normalizeDgsNumber(imsMatch[1]);
        }
        if (imsMatch[2]) {
          setImageNumberCandidate(imsMatch[2], 2);
        }
      } else if (!digitalFilmNumber) {
        const compoundMatch = COMPOUND_DGS_SUFFIX_RE.exec(cleaned);
        if (compoundMatch?.[1]) {
          digitalFilmNumber = normalizeDgsNumber(compoundMatch[1]);
        }
      }
    }
  };

  const applyJsonBlob = (rawText: string): void => {
    for (const obj of parseJsonObjectSegments(rawText)) {
      for (const rawKey of Object.keys(obj)) {
        if (!Object.hasOwn(obj, rawKey) || FORBIDDEN_OBJECT_KEYS.has(rawKey)) {
          continue;
        }
        const rawVal = obj[rawKey];
        const text =
          typeof rawVal === 'string'
            ? readNonEmptyString(rawVal)
            : typeof rawVal === 'number' && Number.isFinite(rawVal)
              ? String(rawVal)
              : null;
        if (text) {
          applyKeyValue(rawKey, text);
        }
      }
    }
  };

  const jsonBlobs: string[] = [];

  const inspectRawFieldList = (rawFields: unknown): void => {
    for (const field of readRecordArray(rawFields)) {
      const rawType = readNonEmptyString(field['type']);
      const shortType = rawType ? shortFactType(rawType) : null;
      const values = readRecordArray(field['values']);
      const labelIds = values
        .map((v) => readNonEmptyString(v['labelId']))
        .filter((v): v is string => v !== null);
      const keys = [shortType, ...labelIds].filter((k): k is string => Boolean(k));
      const isJsonCarrier = keys.some((k) => {
        const tok = normalizeFieldFilterToken(k);
        return tok === 'fsunsupported' || tok === 'extdata';
      });
      if (isJsonCarrier) {
        for (const val of values) {
          const text = typeof val['text'] === 'string' ? val['text'].trim() : '';
          if (text) {
            jsonBlobs.push(text);
          }
        }
        continue;
      }
      const fieldText = extractFieldValueText(field);
      if (!fieldText) {
        continue;
      }
      for (const key of keys) {
        applyKeyValue(key, fieldText);
      }
    }
  };

  inspectRawFieldList(options.rootFields);
  for (const desc of options.sourceDescs ?? []) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    if (
      !resType.includes('collection') &&
      !COLLECTION_REF_ID_RE.test(descId) &&
      Array.isArray(desc['fields'])
    ) {
      inspectRawFieldList(desc['fields']);
    }
  }
  for (const rawPerson of options.rawPersons ?? []) {
    if (Array.isArray(rawPerson['fields'])) {
      inspectRawFieldList(rawPerson['fields']);
    }
  }

  const inspectStringFieldRecord = (fields: Readonly<Record<string, string>>): void => {
    for (const [key, value] of Object.entries(fields)) {
      const tok = normalizeFieldFilterToken(key);
      if (tok === 'fsunsupported' || tok === 'extdata') {
        jsonBlobs.push(value);
      } else {
        applyKeyValue(key, value);
      }
    }
  };

  if (options.recordFields) {
    inspectStringFieldRecord(options.recordFields);
  }
  for (const personFieldMap of options.personFields ?? []) {
    inspectStringFieldRecord(personFieldMap);
  }

  for (const blob of jsonBlobs) {
    applyJsonBlob(blob);
  }

  if (!digitalFilmNumber) {
    for (const desc of options.sourceDescs ?? []) {
      const identifiers = readRecord(desc['identifiers']);
      if (identifiers) {
        for (const [idKey, rawVal] of Object.entries(identifiers)) {
          const shortKey = shortFactType(idKey);
          if (typeof rawVal === 'string') {
            applyKeyValue(shortKey, rawVal);
          } else if (Array.isArray(rawVal)) {
            for (const item of rawVal) {
              if (typeof item === 'string') {
                applyKeyValue(shortKey, item);
              }
            }
          }
          if (digitalFilmNumber) {
            break;
          }
        }
      }
      if (digitalFilmNumber) {
        break;
      }
      const candidates = [
        readNonEmptyString(desc['about']),
        ...extractAllIdentifierStrings(desc),
        ...extractLinkHrefsFromRecord(desc),
      ];
      for (const candidate of candidates) {
        const extractedDgs = candidate ? extractDgsFromSourceUri(candidate) : null;
        if (extractedDgs) {
          digitalFilmNumber = extractedDgs;
          break;
        }
      }
      if (digitalFilmNumber) {
        break;
      }
    }
  }

  if (!digitalFilmNumber) {
    for (const desc of options.sourceDescs ?? []) {
      for (const rawCitation of readRecordArray(desc['citations'])) {
        const text = readNonEmptyString(rawCitation['value']);
        const citationMatch = text ? CITATION_DGS_RE.exec(text) : null;
        if (citationMatch?.[1]) {
          digitalFilmNumber = normalizeDgsNumber(citationMatch[1]);
          break;
        }
      }
      if (digitalFilmNumber) {
        break;
      }
    }
  }

  return {
    fhl_film_number: fhlFilmNumber,
    digital_film_number: digitalFilmNumber,
    image_number: imageNumber,
  };
}

const RECORD_EVENT_TYPE_KEYS = ['EVENT_TYPE', 'EventType', 'event_type'] as const;
const RECORD_EVENT_DATE_KEYS = ['EVENT_DATE', 'EventDate', 'event_date'] as const;
const RECORD_EVENT_PLACE_KEYS = ['EVENT_PLACE', 'EventPlace', 'event_place'] as const;

function readFirstRecordField(
  fields: Readonly<Record<string, string>>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    if (Object.hasOwn(fields, key)) {
      const value = fields[key]?.trim();
      if (value) {
        return value;
      }
    }
  }
  return null;
}

export interface FsRecordPrimaryEvent {
  readonly event_type: string | null;
  readonly event_date: string | null;
  readonly event_place: string | null;
}

export function extractRecordPrimaryEvent(options: {
  readonly principal: FsRecordPerson | null;
  readonly queriedPerson: FsRecordPerson | null;
  readonly persons?: readonly FsRecordPerson[] | undefined;
  readonly relationshipFacts: readonly FsRecordRelationshipFact[];
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly recordFields: Readonly<Record<string, string>>;
}): FsRecordPrimaryEvent {
  const { principal, queriedPerson, persons, relationshipFacts, sourceDescs, recordFields } = options;
  const primaryFacts: readonly FsFactSummary[] =
    principal && principal.facts.length > 0
      ? principal.facts
      : queriedPerson && queriedPerson.facts.length > 0
        ? queriedPerson.facts
        : [];
  const birthFact = pickBestEventFact(primaryFacts.filter((fact) => fact.type.toLowerCase() === 'birth'));
  const deathFact = pickBestEventFact(primaryFacts.filter((fact) => fact.type.toLowerCase() === 'death'));
  const recordDescs = sourceDescs.filter((desc) => {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    return !resType.includes('collection') && !COLLECTION_REF_ID_RE.test(descId);
  });

  const base = extractPrimarySearchEvent({
    primaryFacts,
    birth: { date: birthFact?.date ?? null, place: birthFact?.place ?? null },
    death: { date: deathFact?.date ?? null, place: deathFact?.place ?? null },
    gedcomx: null,
    relationshipFacts,
    sourceDescs: recordDescs,
  });

  let eventType = base.type;
  let eventDate = base.date;
  let eventPlace = base.place;

  const fieldType = readFirstRecordField(recordFields, RECORD_EVENT_TYPE_KEYS);
  const fieldDate = readFirstRecordField(recordFields, RECORD_EVENT_DATE_KEYS);
  const fieldPlace = normalizePlaceText(readFirstRecordField(recordFields, RECORD_EVENT_PLACE_KEYS));

  if (eventType === null && eventDate === null && eventPlace === null) {
    if (fieldType !== null || fieldDate !== null || fieldPlace !== null) {
      return {
        event_type: fieldType,
        event_date: fieldDate,
        event_place: fieldPlace,
      };
    }
    const otherFacts = (persons ?? []).flatMap((person) => person.facts);
    const nonVitalOther = otherFacts.filter((fact) => {
      const lower = fact.type.toLowerCase();
      return lower !== 'birth' && lower !== 'death';
    });
    const bestOther = pickBestEventFact(nonVitalOther) ?? pickBestEventFact(otherFacts);
    if (bestOther) {
      return {
        event_type: bestOther.type,
        event_date: bestOther.date,
        event_place: bestOther.place,
      };
    }
    return {
      event_type: null,
      event_date: null,
      event_place: null,
    };
  }

  const fieldTypeMatches =
    fieldType === null || eventType === null || fieldType.toLowerCase() === eventType.toLowerCase();
  if (fieldTypeMatches) {
    if (eventType === null && fieldType !== null) {
      eventType = fieldType;
    }
    if (eventDate === null && fieldDate !== null) {
      eventDate = fieldDate;
    }
    if (eventPlace === null && fieldPlace !== null) {
      eventPlace = fieldPlace;
    }
  }

  return {
    event_type: eventType,
    event_date: eventDate,
    event_place: eventPlace,
  };
}

function findFieldValueByPriorityKeys(
  rawFieldLists: readonly unknown[],
  fieldSources: readonly Readonly<Record<string, string>>[],
  priorityKeys: readonly string[]
): string | null {
  const lookup = new Map<string, string>();
  for (const source of fieldSources) {
    for (const [key, value] of Object.entries(source)) {
      const lower = key.toLowerCase();
      if (!lookup.has(lower)) {
        lookup.set(lower, value);
      }
    }
  }
  for (const rawFields of rawFieldLists) {
    for (const field of readRecordArray(rawFields)) {
      const text = extractFieldValueText(field);
      if (!text) {
        continue;
      }
      const rawType = readNonEmptyString(field['type']);
      const shortType = rawType ? shortFactType(rawType).toLowerCase() : null;
      if (shortType && !lookup.has(shortType)) {
        lookup.set(shortType, text);
      }
      for (const val of readRecordArray(field['values'])) {
        const labelId = readNonEmptyString(val['labelId'])?.toLowerCase();
        if (labelId && !lookup.has(labelId)) {
          lookup.set(labelId, text);
        }
      }
    }
  }
  for (const key of priorityKeys) {
    const found = lookup.get(key);
    if (found) {
      return found;
    }
  }
  return null;
}

function extractRecordPersonAge(
  rawPerson: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  fieldSources: readonly Readonly<Record<string, string>>[]
): string | null {
  const display = readRecord(rawPerson['display']);
  const displayAge = display ? readNonEmptyString(display['age']) : null;
  if (displayAge) {
    return displayAge;
  }

  const ageFact = facts.find((fact) => fact.type.toLowerCase() === 'age');
  const factAge = ageFact ? (ageFact.value ?? ageFact.date) : null;
  if (factAge) {
    return factAge;
  }

  const rawFactFieldLists: unknown[] = [];
  for (const rawFact of readRecordArray(rawPerson['facts'])) {
    for (const qualifier of readRecordArray(rawFact['qualifiers'])) {
      const qName = readNonEmptyString(qualifier['name']);
      if (qName && shortFactType(qName).toLowerCase() === 'age') {
        const qVal = readNonEmptyString(qualifier['value']);
        if (qVal) {
          return qVal;
        }
      }
    }
    if (Array.isArray(rawFact['fields'])) {
      rawFactFieldLists.push(rawFact['fields']);
    }
  }

  return findFieldValueByPriorityKeys(
    [rawPerson['fields'], ...rawFactFieldLists],
    fieldSources,
    RECORD_PERSON_AGE_KEYS
  );
}

function extractRecordPersonBirthDate(
  rawPerson: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  fieldSources: readonly Readonly<Record<string, string>>[]
): string | null {
  const display = readRecord(rawPerson['display']);
  const displayBirthDate = display ? readNonEmptyString(display['birthDate']) : null;
  const birthFacts = facts.filter((fact) => fact.type.toLowerCase() === 'birth' && fact.date !== null);
  const detailedBirthFactDate =
    birthFacts.find((fact) => fact.date !== null && !YEAR_ONLY_DATE_RE.test(fact.date.trim()))?.date ?? null;
  const birthFactDate = detailedBirthFactDate ?? birthFacts[0]?.date ?? null;

  if (displayBirthDate) {
    if (
      YEAR_ONLY_DATE_RE.test(displayBirthDate.trim()) &&
      birthFactDate !== null &&
      !YEAR_ONLY_DATE_RE.test(birthFactDate.trim())
    ) {
      return birthFactDate;
    }
    return displayBirthDate;
  }
  if (birthFactDate) {
    return birthFactDate;
  }

  const rawBirthFactFieldLists: unknown[] = [];
  for (const rawFact of readRecordArray(rawPerson['facts'])) {
    const rawType = readNonEmptyString(rawFact['type']);
    if (rawType && shortFactType(rawType).toLowerCase() === 'birth' && Array.isArray(rawFact['fields'])) {
      for (const field of readRecordArray(rawFact['fields'])) {
        const fieldType = readNonEmptyString(field['type']);
        if (fieldType && shortFactType(fieldType).toLowerCase() === 'date') {
          const text = extractFieldValueText(field);
          if (text) {
            return text;
          }
        }
      }
      rawBirthFactFieldLists.push(rawFact['fields']);
    }
  }

  return findFieldValueByPriorityKeys(
    [rawPerson['fields'], ...rawBirthFactFieldLists],
    fieldSources,
    RECORD_PERSON_BIRTH_DATE_KEYS
  );
}

export function normalizeRecordResponse(
  payload: unknown,
  ark: string,
  canonicalUrl: string,
  transport: FamilySearchAuthMode,
  currentYear?: number
): FsRecordResult {
  const root = readRecord(payload);
  if (!root) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch record ${ark} returned empty JSON.`);
  }

  let webOrigin = FAMILYSEARCH_ENDPOINTS.production.webOrigin;
  try {
    webOrigin = new URL(canonicalUrl).origin;
  } catch {
    webOrigin = FAMILYSEARCH_ENDPOINTS.production.webOrigin;
  }

  const descriptions = readRecordArray(root['sourceDescriptions']);
  const descById = new Map<string, Record<string, unknown>>();
  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (id) {
      descById.set(id, desc);
    }
  }

  const rootDescRef = readNonEmptyString(root['description']);
  const rootDescId = rootDescRef?.startsWith('#') ? rootDescRef.slice(1) : rootDescRef;
  const primaryDesc = (rootDescId ? descById.get(rootDescId) : undefined) ?? descriptions[0];

  let title: string | null = primaryDesc ? readLocalizedText(primaryDesc['titles']) : null;
  let rawCitation: string | null = primaryDesc ? readLocalizedText(primaryDesc['citations']) : null;
  let recordArk: string | null = null;
  let imageArk: string | null = null;
  let imageUrl: string | null = null;
  let fallbackImageUrl: string | null = null;
  const personArkByRefId = new Map<string, string>();

  for (const desc of descriptions) {
    if (!title) {
      title = readLocalizedText(desc['titles']);
    }
    if (!rawCitation) {
      rawCitation = readLocalizedText(desc['citations']);
    }

    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descAbout = readNonEmptyString(desc['about']);
    const persistentIds = extractPersistentIdentifiers(desc);

    if (descAbout?.startsWith('#')) {
      const refId = descAbout.slice(1);
      if (refId && !personArkByRefId.has(refId)) {
        const personaCandidate = persistentIds
          .map((item) => PERSONA_ARK_RE.exec(item)?.[1] ?? ANY_ARK_RE.exec(item)?.[1] ?? null)
          .find((item): item is string => item !== null);
        if (personaCandidate) {
          personArkByRefId.set(refId, personaCandidate);
        }
      }
    }

    if (!recordArk) {
      for (const candidate of [descAbout ?? '', ...persistentIds]) {
        const recMatch = RECORD_ARK_RE.exec(candidate);
        if (recMatch?.[1]) {
          recordArk = recMatch[1];
          break;
        }
      }
    }

    const links = readRecord(desc['links']);
    const imgLink = links ? (readRecord(links['image']) ?? readRecord(links['digital-artifact'])) : null;
    const imgHref = imgLink ? readNonEmptyString(imgLink['href']) : null;

    if (!imageArk) {
      const isDigitalArtifact = resType.endsWith('/digitalartifact') || resType === 'digitalartifact';
      const imageCandidates = [descAbout ?? '', ...persistentIds, imgHref ?? ''];
      for (const candidate of imageCandidates) {
        const imgArkMatch = IMAGE_ARK_RE.exec(candidate);
        if (imgArkMatch?.[1]) {
          imageArk = imgArkMatch[1];
          imageUrl = `${webOrigin}/${imageArk}`;
          break;
        }
      }
      if (!imageArk && isDigitalArtifact && descAbout && /^https?:\/\//i.test(descAbout) && !imageUrl) {
        imageUrl = descAbout;
      }
    }
    if (imgHref && !fallbackImageUrl) {
      fallbackImageUrl = imgHref;
    }
  }

  if (!imageUrl && fallbackImageUrl) {
    imageUrl = fallbackImageUrl;
  }

  const citation = cleanCitationText(rawCitation);
  const collectionTitle = inferCollectionTitle(descriptions, title, citation, [root]);

  const recordFields = extractIndexedFields(root['fields']);
  for (const desc of descriptions) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    if (resType.includes('record') && Array.isArray(desc['fields'])) {
      const descFields = extractIndexedFields(desc['fields']);
      for (const [key, value] of Object.entries(descFields)) {
        if (!Object.hasOwn(recordFields, key)) {
          recordFields[key] = value;
        }
      }
    }
  }
  const rawPersons = readRecordArray(root['persons']);
  const explicitPrincipalIdx = rawPersons.findIndex((rawPerson) => rawPerson['principal'] === true);
  const principalIdx = explicitPrincipalIdx !== -1 ? explicitPrincipalIdx : rawPersons.length > 0 ? 0 : -1;
  const orderedRawPersons =
    principalIdx > 0
      ? [
          rawPersons[principalIdx] as Record<string, unknown>,
          ...rawPersons.filter((_, idx) => idx !== principalIdx),
        ]
      : rawPersons;

  const filmMetadata = extractRecordFilmMetadata({
    rootFields: root['fields'],
    sourceDescs: descriptions,
    rawPersons: orderedRawPersons,
    recordFields,
  });

  const collectionId = extractCollectionId({
    sourceDescs: descriptions,
    gedcomx: root,
    persons: rawPersons,
    citation,
  });

  const basePersons: FsRecordPerson[] = [];
  const personNameById = new Map<string, string>();
  const personIdByRef = new Map<string, string>();
  for (let i = 0; i < rawPersons.length; i += 1) {
    const rawPerson = rawPersons[i];
    if (!rawPerson) {
      continue;
    }
    const id = readNonEmptyString(rawPerson['id']) ?? `p-${basePersons.length + 1}`;
    const personPersistentIds = extractPersistentIdentifiers(rawPerson);
    const personArk =
      personPersistentIds
        .map((item) => PERSONA_ARK_RE.exec(item)?.[1] ?? ANY_ARK_RE.exec(item)?.[1] ?? null)
        .find((item): item is string => item !== null) ??
      personArkByRefId.get(id) ??
      null;
    const indexedFields = extractIndexedFields(rawPerson['fields']);
    const extSources = i === principalIdx ? [indexedFields, recordFields] : [indexedFields];
    const facts = promoteExtDataDatesOnFacts(extractFacts(rawPerson), extSources);
    const person: FsRecordPerson = {
      id,
      ark: personArk,
      name: extractPersonName(rawPerson),
      role: rawPerson['principal'] === true ? 'principal' : null,
      gender: extractPersonGender(rawPerson),
      age: extractRecordPersonAge(rawPerson, facts, extSources),
      birth_date: extractRecordPersonBirthDate(rawPerson, facts, extSources),
      facts,
      indexed_fields: indexedFields,
    };
    basePersons.push(person);
    personNameById.set(id, person.name);
    personIdByRef.set(id, id);
    if (personArk) {
      personIdByRef.set(personArk, id);
      const arkTail = personArk.slice(personArk.lastIndexOf('/') + 1);
      if (arkTail) {
        personIdByRef.set(arkTail, id);
      }
    }
  }

  const extraFactsByPersonId = new Map<string, FsFactSummary[]>();
  const appendExtraPersonFacts = (personRef: string | null, factsToAdd: readonly FsFactSummary[]): void => {
    if (!personRef || factsToAdd.length === 0) {
      return;
    }
    const resolvedId = personIdByRef.get(personRef);
    if (!resolvedId) {
      return;
    }
    const bucket = extraFactsByPersonId.get(resolvedId);
    if (bucket) {
      bucket.push(...factsToAdd);
    } else {
      extraFactsByPersonId.set(resolvedId, [...factsToAdd]);
    }
  };

  const relationships: FsRecordRelationship[] = [];
  const relationshipFacts: FsRecordRelationshipFact[] = [];
  for (const rawRel of readRecordArray(root['relationships'])) {
    const rawType = readNonEmptyString(rawRel['type']) ?? 'Relationship';
    const relType = shortFactType(rawType);
    const person1Id = extractRecordPersonRefId(rawRel['person1']);
    const person2Id = extractRecordPersonRefId(rawRel['person2']);
    const resolvedPerson1Id = person1Id ? (personIdByRef.get(person1Id) ?? person1Id) : null;
    const resolvedPerson2Id = person2Id ? (personIdByRef.get(person2Id) ?? person2Id) : null;
    const person1Name = resolvedPerson1Id ? (personNameById.get(resolvedPerson1Id) ?? null) : null;
    const person2Name = resolvedPerson2Id ? (personNameById.get(resolvedPerson2Id) ?? null) : null;
    const relFacts = extractFacts(rawRel);
    relationships.push({
      type: relType,
      person1_id: person1Id,
      person1_name: person1Name,
      person2_id: person2Id,
      person2_name: person2Name,
      facts: relFacts,
    });
    for (const fact of relFacts) {
      relationshipFacts.push({
        ...fact,
        relationship_type: relType,
        person1_id: person1Id,
        person1_name: person1Name,
        person2_id: person2Id,
        person2_name: person2Name,
      });
    }
    if (relType.toLowerCase() === 'couple' && relFacts.length > 0) {
      appendExtraPersonFacts(person1Id, relFacts);
      appendExtraPersonFacts(person2Id, relFacts);
    }
  }

  for (const rawEvent of readRecordArray(root['events'])) {
    const eventFact = extractFactSummary(rawEvent);
    if (!eventFact) {
      continue;
    }
    for (const role of readRecordArray(rawEvent['roles'])) {
      const rolePersonRef = extractRecordPersonRefId(role['person']);
      appendExtraPersonFacts(rolePersonRef, [eventFact]);
    }
  }

  const persons: FsRecordPerson[] = basePersons.map((person) => {
    const extraFacts = extraFactsByPersonId.get(person.id);
    if (!extraFacts || extraFacts.length === 0) {
      return person;
    }
    const mergedFacts = mergeUniqueFacts(person.facts, extraFacts);
    return mergedFacts === person.facts ? person : { ...person, facts: mergedFacts };
  });

  const principal: FsRecordPerson | null = principalIdx !== -1 ? (persons[principalIdx] ?? null) : null;
  const principalName: string | null = isResolvedPersonName(principal?.name)
    ? scrubNullableSsnText(principal.name)
    : null;

  const primaryDescAbout = primaryDesc ? readNonEmptyString(primaryDesc['about']) : null;
  const primaryDescTargetId = primaryDescAbout?.startsWith('#') ? primaryDescAbout.slice(1) : null;
  const rootDescTargetId = rootDescId && rootDescId.startsWith('sd_') ? rootDescId.slice(3) : null;
  const queriedPerson =
    persons.find((p) => p.ark !== null && p.ark.toLowerCase() === ark.toLowerCase()) ??
    (primaryDescTargetId ? persons.find((p) => p.id === primaryDescTargetId) : undefined) ??
    (rootDescTargetId ? persons.find((p) => p.id === rootDescTargetId) : undefined) ??
    null;

  const resolvedTitlePersonName = isResolvedPersonName(queriedPerson?.name)
    ? queriedPerson.name
    : isResolvedPersonName(principal?.name)
      ? principal.name
      : null;
  const resolvedTitle = replaceUnknownTitlePrefix(title, resolvedTitlePersonName);

  const coverageDates: string[] = [];
  for (const desc of descriptions) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    if (resType.includes('collection') || COLLECTION_REF_ID_RE.test(descId)) {
      continue;
    }
    for (const cov of readRecordArray(desc['coverage'])) {
      const temporal = readRecord(cov['temporal']);
      const covDate = temporal
        ? (readNonEmptyString(temporal['original']) ??
          extractFirstFieldText(temporal['fields'], 'Date') ??
          readNonEmptyString(temporal['formal']))
        : null;
      if (covDate) {
        coverageDates.push(covDate);
      }
    }
  }

  const primaryEvent = extractRecordPrimaryEvent({
    principal,
    queriedPerson,
    persons,
    relationshipFacts,
    sourceDescs: descriptions,
    recordFields,
  });

  const privacyWarning = computeRecordPrivacyWarning({
    title: resolvedTitle,
    collectionTitle,
    persons,
    principalIndex: principalIdx,
    relationshipFacts,
    recordFields,
    coverageDates,
    currentYear,
  });

  const imageNumberNote =
    imageArk && filmMetadata.image_number && filmMetadata.digital_film_number
      ? `image_number (${filmMetadata.image_number}) may be waypoint-local on multi-item reels rather than a reel-global DGS frame index; use \`kinloom familysearch download ${imageArk} [--offset N]\` for exact frame targeting.`
      : undefined;

  return {
    ok: true,
    ark,
    record_ark: recordArk,
    title: scrubNullableSsnText(resolvedTitle) ?? ark,
    collection_id: collectionId,
    collection_title: collectionTitle,
    event_type: primaryEvent.event_type,
    event_date: primaryEvent.event_date,
    event_place: primaryEvent.event_place,
    citation: scrubNullableSsnText(citation),
    principal_name: principalName,
    principal,
    queried_person: queriedPerson,
    persons,
    relationships,
    relationship_facts: relationshipFacts,
    record_fields: recordFields,
    dgs_number: filmMetadata.digital_film_number,
    film_number: filmMetadata.fhl_film_number,
    fhl_film_number: filmMetadata.fhl_film_number,
    digital_film_number: filmMetadata.digital_film_number,
    image_number: filmMetadata.image_number,
    ...(imageNumberNote ? { image_number_note: imageNumberNote } : {}),
    privacy_warning: privacyWarning,
    image_ark: imageArk,
    image_url: imageUrl,
    url: canonicalUrl,
    transport,
  };
}

function parseCatalogIdentifier(
  rawIdentifier: string | null,
  fallbackId: string,
  webOrigin: string
): { readonly id: string; readonly url: string } {
  if (!rawIdentifier) {
    return { id: fallbackId, url: `${webOrigin}/search/catalog/${encodeURIComponent(fallbackId)}` };
  }
  const itemMatch = /\/catalog\/item\/(?:[a-z][a-z0-9_-]*:)?([A-Za-z0-9._-]+)\/?$/i.exec(rawIdentifier);
  if (itemMatch?.[1]) {
    const id = itemMatch[1];
    return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
  }
  const bareSchemeMatch = /^(?:koha|olib):([A-Za-z0-9._-]+)$/i.exec(rawIdentifier);
  if (bareSchemeMatch?.[1]) {
    const id = bareSchemeMatch[1];
    return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
  }
  if (!/^https?:\/\//i.test(rawIdentifier)) {
    const genericNumericScheme = /^[a-z][a-z0-9_-]*:(\d+)$/i.exec(rawIdentifier);
    if (genericNumericScheme?.[1]) {
      const id = genericNumericScheme[1];
      return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
    }
  }
  if (/^https?:\/\//i.test(rawIdentifier)) {
    return { id: rawIdentifier, url: rawIdentifier };
  }
  return { id: rawIdentifier, url: `${webOrigin}/search/catalog/${encodeURIComponent(rawIdentifier)}` };
}

export function extractMarcTitleAuthor(title: string): string | null {
  const slashMatch = /(\s*)\/(\s*)([^/]+)$/.exec(title);
  if (!slashMatch?.[3]) {
    return null;
  }
  if (slashMatch.index > 0 && title[slashMatch.index - 1] === '/') {
    return null;
  }
  const hasSpaceBefore = Boolean(slashMatch[1]);
  const hasSpaceAfter = Boolean(slashMatch[2]);
  let statement = collapseWhitespace(slashMatch[3]);
  if (!statement) {
    return null;
  }
  const hasRolePrefix = MARC_AUTHOR_ROLE_RE.test(statement);
  if (!hasRolePrefix && !(hasSpaceBefore && hasSpaceAfter)) {
    return null;
  }
  if (hasRolePrefix) {
    statement = collapseWhitespace(statement.replace(MARC_AUTHOR_ROLE_RE, ''));
  }
  if (statement.startsWith('[') && statement.endsWith(']')) {
    statement = collapseWhitespace(statement.slice(1, -1));
  }
  statement = statement.replace(/[,;:\s]+$/, '');
  if (statement.endsWith('.') && !KEEP_TRAILING_PERIOD_RE.test(statement)) {
    statement = statement.slice(0, -1).trim();
  }
  if (!statement || !/\p{L}/u.test(statement)) {
    return null;
  }
  if (!hasRolePrefix) {
    if (NON_AUTHOR_STATEMENT_RE.test(statement) || /\d{4}/.test(statement)) {
      return null;
    }
  } else if (/^\d/.test(statement)) {
    return null;
  }
  return statement;
}

function isLocalizedTextArray(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }
  return value.every((entry) => {
    const rec = readRecord(entry);
    return rec !== null && typeof rec['lang'] === 'string' && typeof rec['value'] === 'string';
  });
}

function extractSingleCreatorName(rec: Record<string, unknown>): string | null {
  const direct =
    readNonEmptyString(rec['display_text']) ??
    readNonEmptyString(rec['displayText']) ??
    readNonEmptyString(rec['fullname']) ??
    readNonEmptyString(rec['fullName']) ??
    readNonEmptyString(rec['full_name']) ??
    readNonEmptyString(rec['name']) ??
    readNonEmptyString(rec['displayName']) ??
    readNonEmptyString(rec['display_name']) ??
    readLocalizedText(rec['names']) ??
    readLocalizedText(rec['value']) ??
    readLocalizedText(rec['text']) ??
    readLocalizedText(rec['label']) ??
    readLocalizedText(rec['title']) ??
    readNonEmptyString(rec['original']);
  if (direct) {
    return direct;
  }
  const given =
    readNonEmptyString(rec['given']) ??
    readNonEmptyString(rec['givenName']) ??
    readNonEmptyString(rec['forename']);
  const surname = readNonEmptyString(rec['surname']);
  if (given && surname) {
    return `${given} ${surname}`;
  }
  if (surname) {
    return surname;
  }
  if (rec['contributor'] !== undefined) {
    return extractNameFromCreatorField(rec['contributor']);
  }
  return null;
}

function extractNameFromCreatorField(value: unknown): string | null {
  if (typeof value === 'string' || isLocalizedTextArray(value)) {
    return readLocalizedText(value);
  }
  if (Array.isArray(value)) {
    const names: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') {
        pushUnique(names, readNonEmptyString(item));
        continue;
      }
      const rec = readRecord(item);
      if (rec) {
        pushUnique(names, extractSingleCreatorName(rec));
      }
    }
    return names.length > 0 ? names.join('; ') : null;
  }
  const single = readRecord(value);
  if (single) {
    return extractSingleCreatorName(single);
  }
  return null;
}

const CATALOG_AUTHOR_KEYS = [
  'author',
  'authors',
  'creator',
  'creators',
  'main_author',
  'mainAuthor',
  'primary_author',
  'primaryAuthor',
  'author_name',
  'authorName',
  'author_display',
  'authorDisplay',
  'contributor',
  'contributors',
  'agent',
  'agents',
  'attribution',
] as const;

function extractCatalogAuthorFromMetadata(metadata: Record<string, unknown>): string | null {
  for (const key of CATALOG_AUTHOR_KEYS) {
    const extracted = extractNameFromCreatorField(metadata[key]);
    if (extracted) {
      return extracted;
    }
  }
  return null;
}

function extractCatalogAuthor(
  metadata: Record<string, unknown>,
  title: string,
  extraContainers?: readonly Record<string, unknown>[]
): string | null {
  const fromMeta = extractCatalogAuthorFromMetadata(metadata);
  if (fromMeta) {
    return fromMeta;
  }
  if (extraContainers) {
    for (const container of extraContainers) {
      const fromContainer = extractCatalogAuthorFromMetadata(container);
      if (fromContainer) {
        return fromContainer;
      }
    }
  }
  return extractMarcTitleAuthor(title);
}

function normalizeCatalogFormalDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const yearRange = /^\+?(\d{4})\/\+?(\d{4})$/.exec(trimmed);
  if (yearRange?.[1] && yearRange[2]) {
    return yearRange[1] === yearRange[2] ? yearRange[1] : `${yearRange[1]}-${yearRange[2]}`;
  }
  const singleDate = /^\+(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/.exec(trimmed);
  if (singleDate?.[1]) {
    return singleDate[1];
  }
  const fullRange = /^\+?(\d{4}-\d{2}(?:-\d{2})?)\/\+?(\d{4}-\d{2}(?:-\d{2})?)$/.exec(trimmed);
  if (fullRange?.[1] && fullRange[2]) {
    return `${fullRange[1]}/${fullRange[2]}`;
  }
  return trimmed;
}

function extractCatalogDateValue(value: unknown): string | null {
  if (typeof value === 'string' || isLocalizedTextArray(value)) {
    return readLocalizedText(value);
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1000 && value <= 9999) {
    return String(value);
  }
  if (Array.isArray(value)) {
    const values: string[] = [];
    for (const entry of value) {
      pushUnique(values, extractCatalogDateValue(entry));
    }
    return values.length > 0 ? values.join('; ') : null;
  }
  const rec = readRecord(value);
  if (!rec) {
    return null;
  }
  const direct =
    readNonEmptyString(rec['original']) ??
    readNonEmptyString(rec['display']) ??
    readNonEmptyString(rec['display_text']) ??
    readNonEmptyString(rec['displayText']) ??
    readNonEmptyString(rec['inclusive_dates']) ??
    readNonEmptyString(rec['inclusiveDates']) ??
    readLocalizedText(rec['value']) ??
    readLocalizedText(rec['text']) ??
    readLocalizedText(rec['label']);
  if (direct) {
    return direct;
  }
  const formalRaw = readNonEmptyString(rec['formal']);
  if (formalRaw) {
    return normalizeCatalogFormalDate(formalRaw);
  }
  const start =
    readStringOrInt(rec['from']) ??
    readStringOrInt(rec['start']) ??
    readStringOrInt(rec['startYear']) ??
    readStringOrInt(rec['start_year']) ??
    readStringOrInt(rec['begin']);
  const end =
    readStringOrInt(rec['to']) ??
    readStringOrInt(rec['end']) ??
    readStringOrInt(rec['endYear']) ??
    readStringOrInt(rec['end_year']);
  if (start && end) {
    return start === end ? start : `${start}-${end}`;
  }
  return start ?? end ?? null;
}

const CATALOG_DATE_KEYS = [
  'inclusive_dates',
  'inclusiveDates',
  'coverage_dates',
  'coverageDates',
  'year_range',
  'yearRange',
  'temporal',
  'dates',
  'date',
  'publication_date',
  'publicationDate',
] as const;

function extractCatalogInclusiveDatesFromContainer(container: Record<string, unknown>): string | null {
  for (const key of CATALOG_DATE_KEYS) {
    const extracted = extractCatalogDateValue(container[key]);
    if (extracted) {
      return extracted;
    }
  }
  const coverageDates: string[] = [];
  for (const cov of readRecordArray(container['coverage'])) {
    const covDate =
      extractCatalogDateValue(cov['temporal']) ??
      extractCatalogDateValue(cov['inclusive_dates']) ??
      extractCatalogDateValue(cov['inclusiveDates']) ??
      extractCatalogDateValue(cov['dates']) ??
      extractCatalogDateValue(cov['date']);
    pushUnique(coverageDates, covDate);
  }
  if (coverageDates.length > 0) {
    return coverageDates.join('; ');
  }
  return null;
}

const CATALOG_TITLE_MIN_YEAR = 1400;
const CATALOG_TITLE_MAX_YEAR = 2100;
const CATALOG_TITLE_YEAR_RANGE_RE =
  /(?:(?:\b(ca\.?|c\.)\s+)|(?<![\d.-]))(\d{4})\s*(?:[-–—]|\bto\b)\s*(\d{4})(?!\d|\.\d|-[\dA-Za-z])/gi;
const CATALOG_TITLE_NON_DATE_PREFIX_RE =
  /(?:^|[\s,;([/])(?:vol(?:ume)?s?|v|bk|book|books|no|nos|num|number|pt|part|parts|pp?|pages?|roll|rolls|reel|reels|film|films|dgs|item|items|id|box|boxes|folder|folders|call|isbn|issn|lccn|oclc)\.?\s*$|#\s*$/i;

function extractCatalogInclusiveDatesFromTitle(title: string): string | null {
  const ranges: string[] = [];
  for (const match of title.matchAll(CATALOG_TITLE_YEAR_RANGE_RE)) {
    const rawStart = match[2];
    const rawEnd = match[3];
    if (!rawStart || !rawEnd) {
      continue;
    }
    const startYear = Number.parseInt(rawStart, 10);
    const endYear = Number.parseInt(rawEnd, 10);
    if (
      startYear < CATALOG_TITLE_MIN_YEAR ||
      startYear > CATALOG_TITLE_MAX_YEAR ||
      endYear < CATALOG_TITLE_MIN_YEAR ||
      endYear > CATALOG_TITLE_MAX_YEAR ||
      startYear > endYear
    ) {
      continue;
    }
    const prefix = title.slice(0, match.index ?? 0);
    if (!match[1] && CATALOG_TITLE_NON_DATE_PREFIX_RE.test(prefix)) {
      continue;
    }
    const circaPrefix = match[1] ? 'ca. ' : '';
    pushUnique(ranges, `${circaPrefix}${rawStart}-${rawEnd}`);
  }
  return ranges.length > 0 ? ranges.join('; ') : null;
}

function extractCatalogInclusiveDates(
  metadata: Record<string, unknown>,
  films?: readonly FsCatalogFilmNote[],
  extraContainers?: readonly Record<string, unknown>[],
  title?: string | null
): string | null {
  const fromMeta = extractCatalogInclusiveDatesFromContainer(metadata);
  if (fromMeta) {
    return fromMeta;
  }
  if (extraContainers) {
    for (const container of extraContainers) {
      const fromContainer = extractCatalogInclusiveDatesFromContainer(container);
      if (fromContainer) {
        return fromContainer;
      }
    }
  }
  if (films) {
    const filmDates: string[] = [];
    for (const film of films) {
      pushUnique(filmDates, film.inclusive_dates);
    }
    if (filmDates.length > 0) {
      return filmDates.join('; ');
    }
  }
  if (title) {
    return extractCatalogInclusiveDatesFromTitle(title);
  }
  return null;
}

function extractCatalogPlace(metadata: Record<string, unknown>): string | null {
  const direct =
    readLocalizedText(metadata['place']) ??
    readLocalizedText(metadata['places']) ??
    readLocalizedText(metadata['locality']) ??
    readLocalizedText(metadata['spatial']);
  if (direct) {
    return direct;
  }
  for (const cov of readRecordArray(metadata['coverage'])) {
    const spatial = readRecord(cov['spatial']);
    const place =
      (spatial
        ? (readNonEmptyString(spatial['original']) ??
          readLocalizedText(spatial['name']) ??
          readNonEmptyString(spatial['value']))
        : null) ?? readLocalizedText(cov['spatial']);
    if (place) {
      return place;
    }
  }
  return null;
}

function extractCatalogRepositories(container: Record<string, unknown>): string[] {
  const repositories: string[] = [];
  for (const repo of readRecordArray(container['repositoryCalls'])) {
    const repoTitle = readLocalizedText(repo['title']);
    if (repoTitle && !repositories.includes(repoTitle)) {
      repositories.push(repoTitle);
    }
  }
  return repositories;
}

function asRecordList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return readRecordArray(value);
  }
  const single = readRecord(value);
  return single ? [single] : [];
}

function readStringOrInt(value: unknown): string | null {
  const str = readNonEmptyString(value);
  if (str) {
    return str;
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return String(value);
  }
  return null;
}

function pushUnique(target: string[], value: string | null): void {
  if (value && !target.includes(value)) {
    target.push(value);
  }
}

function extractStringListField(value: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      pushUnique(out, readStringOrInt(item));
    }
    return out;
  }
  pushUnique(out, readStringOrInt(value));
  return out;
}

const CATALOG_ONLINE_TRUE_VALUES = new Set([
  'y',
  'yes',
  'true',
  '1',
  'online',
  'available',
  'available_online',
  'digital',
  'public',
  'restricted_online',
  'online_restricted',
  'affiliate',
  'fhc',
  'fsc',
]);

const CATALOG_ONLINE_FALSE_VALUES = new Set([
  'n',
  'no',
  'false',
  '0',
  'offline',
  'unavailable',
  'not_online',
  'not_available',
  'microfilm',
  'microfilm_only',
  'film_only',
  'physical_only',
  'vault_only',
  'print_only',
  'none',
]);

const CATALOG_ONLINE_ICON_RE = /camera|digital|online|globe|browse/i;
const CATALOG_OFFLINE_ICON_RE = /reel|microfilm|microfiche|film[-_ ]?only|vault|offline|book|physical/i;
const CATALOG_OFFLINE_RIGHTS_RE =
  /^(?:n|no|false|none|offline|unavailable|not[_\s-]?available|no[_\s-]?online|microfilm[_\s-]?only|film[_\s-]?only|physical[_\s-]?only|vault[_\s-]?only|not[_\s-]?digitized)$/i;

const CATALOG_AVAILABILITY_KEYS = [
  'available_online',
  'availableOnline',
  'online',
  'is_online',
  'isOnline',
  'digital_available',
  'digitalAvailable',
  'availability',
] as const;

const CATALOG_ICON_KEYS = ['icon', 'film_icon', 'availability_icon', 'format_icon', 'icons'] as const;

const CATALOG_FILM_RIGHTS_KEYS = [
  'digital_film_rights',
  'digitalFilmRights',
  'film_rights',
  'filmRights',
  'dgs_permissions',
  'dgsPermissions',
  'online_access',
  'onlineAccess',
  'access_rights',
  'accessRights',
  'restrictions',
  'restriction',
  'access',
] as const;

const CATALOG_RESTRICTION_ONLY_KEYS = new Set<string>(['restrictions', 'restriction']);
const CATALOG_NO_RESTRICTION_SENTINEL_RE = /^(?:none|no|n|false|n\/a)$/i;
const CATALOG_RESTRICTED_ICON_RE =
  /(?:camera|digital|online|film)[-_ ]?(?:key|lock(?:ed)?|restrict(?:ed)?)|(?:key|lock(?:ed)?|restrict(?:ed)?)[-_ ]?(?:camera|digital|online|film)|^(?:fhc|fsc|affiliate|restricted)$/i;

const CATALOG_V2_TOTAL_KEYS = [
  'totalHits',
  'total',
  'totalResults',
  'hitCount',
  'numFound',
  'count',
] as const;

const CATALOG_FALLBACK_TOTAL_KEYS = [
  'total',
  'totalHits',
  'totalResults',
  'hitCount',
  'numFound',
  'results',
  'count',
] as const;

const CATALOG_NESTED_TOTAL_CONTAINERS = ['searchInfo', 'searchinfo', 'pagination', 'meta', 'page'] as const;

const SINGULAR_CATALOG_KEYWORDS: Readonly<Record<string, string>> = {
  will: 'wills',
  deed: 'deeds',
  birth: 'births',
  marriage: 'marriages',
  death: 'deaths',
  obituary: 'obituaries',
  burial: 'burials',
  baptism: 'baptisms',
  christening: 'christenings',
  divorce: 'divorces',
  cemetery: 'cemeteries',
  newspaper: 'newspapers',
  directory: 'directories',
  record: 'records',
  estate: 'estates',
  mortgage: 'mortgages',
  grant: 'grants',
  patent: 'patents',
  pension: 'pensions',
  naturalization: 'naturalizations',
  inventory: 'inventories',
  biography: 'biographies',
  genealogy: 'genealogies',
};

export function suggestPluralCatalogKeyword(query: string | undefined): string | null {
  const cleaned = readNonEmptyString(query);
  if (!cleaned) {
    return null;
  }
  let changed = false;
  const tokens = cleaned.split(/\s+/).map((token) => {
    const replacement = SINGULAR_CATALOG_KEYWORDS[token.toLowerCase()];
    if (!replacement) {
      return token;
    }
    changed = true;
    return replacement;
  });
  return changed ? tokens.join(' ') : null;
}

const LEADING_ENGLISH_ARTICLE_RE = /^(?:the|a|an)\s+(.+)$/i;

export function stripLeadingCatalogArticle(query: string | undefined): string | null {
  const cleaned = readNonEmptyString(query);
  if (!cleaned) {
    return null;
  }
  const match = LEADING_ENGLISH_ARTICLE_RE.exec(cleaned);
  const remainder = match?.[1]?.trim();
  return remainder ? remainder : null;
}

const CATALOG_TITLE_SUBJECT_SUGGESTIONS: Readonly<Record<string, string>> = {
  will: 'Probate',
  estate: 'Probate',
  inventory: 'Probate',
  deed: 'Land and property',
  mortgage: 'Land and property',
  grant: 'Land and property',
  patent: 'Land and property',
  birth: 'Vital records',
  marriage: 'Vital records',
  death: 'Vital records',
  divorce: 'Vital records',
  cemetery: 'Cemeteries',
  burial: 'Cemeteries',
  obituary: 'Obituaries',
  newspaper: 'Newspapers',
  naturalization: 'Naturalization and citizenship',
  pension: 'Military records',
};

function suggestCatalogSubjectForTitle(title: string | undefined): string | null {
  const cleaned = readNonEmptyString(title);
  if (!cleaned) {
    return null;
  }
  for (const token of cleaned.split(/\s+/)) {
    const subject = CATALOG_TITLE_SUBJECT_SUGGESTIONS[token.toLowerCase()];
    if (subject) {
      return subject;
    }
  }
  return null;
}

function buildCatalogSearchWarnings(params: FsCatalogParams, returnedCount: number): string[] {
  if (params.wiki || returnedCount > 0) {
    return [];
  }
  const warnings: string[] = [];
  const strippedArticle = stripLeadingCatalogArticle(params.query);
  if (strippedArticle) {
    const rawQuery = readNonEmptyString(params.query) ?? strippedArticle;
    warnings.push(
      `Catalog v2 tokenizes leading English articles in --query as required keywords; retry with --query "${strippedArticle}" or --title "${rawQuery}".`
    );
  }
  const suggested = suggestPluralCatalogKeyword(strippedArticle ?? params.query);
  if (suggested) {
    warnings.push(`Catalog v2 does not stem singular keywords; retry with --keyword "${suggested}".`);
  }
  const suggestedTitle = suggestPluralCatalogKeyword(params.title);
  if (suggestedTitle) {
    const suggestedSubject = params.subject?.trim() ? null : suggestCatalogSubjectForTitle(params.title);
    warnings.push(
      suggestedSubject
        ? `Catalog v2 does not stem singular title words; retry with --title "${suggestedTitle}" or --subject "${suggestedSubject}".`
        : `Catalog v2 does not stem singular title words; retry with --title "${suggestedTitle}".`
    );
  }
  return warnings;
}

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
  }
  return null;
}

function readCatalogTotalCount(
  container: Record<string, unknown> | null,
  keys: readonly string[]
): number | null {
  if (!container) {
    return null;
  }
  for (const key of keys) {
    const parsed = readNonNegativeInt(container[key]);
    if (parsed !== null) {
      return parsed;
    }
  }
  for (const nestedKey of CATALOG_NESTED_TOTAL_CONTAINERS) {
    const nested = readRecord(container[nestedKey]);
    if (!nested) {
      continue;
    }
    for (const key of keys) {
      const parsed = readNonNegativeInt(nested[key]);
      if (parsed !== null) {
        return parsed;
      }
    }
  }
  return null;
}

function buildCatalogEmptyQueryHint(params: FsCatalogParams, returnedCount: number): string | undefined {
  if (returnedCount > 0) {
    return undefined;
  }
  const parts: string[] = [];
  const place = params.place?.trim();
  if (place) {
    parts.push(
      `FamilySearch Catalog --place ("${place}") matches strict place authority headings. Retry with a broader place name (for example, county or state) or omit --place and search with --keyword alone.`
    );
  }
  const title = params.title?.trim();
  if (title) {
    parts.push(
      `FamilySearch Catalog --title ("${title}") matches strict catalog title phrases (which often insert bracketed locality qualifiers). Retry with a single broad word in --title or switch to --keyword.`
    );
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function buildCatalogTruncationHint(options: {
  readonly mode: 'catalog' | 'wiki';
  readonly shown: number;
  readonly total: number;
  readonly offset: number;
  readonly requestedLimit?: number | undefined;
}): string | undefined {
  const { mode, shown, total, offset, requestedLimit } = options;
  const safeOffset = Math.max(0, offset);
  const nextOffset = safeOffset + shown;
  const hasMoreAfterPage = nextOffset < total;
  const isPartialSlice = shown < total;
  if (!hasMoreAfterPage && !isPartialSlice) {
    return undefined;
  }
  const subjectLabel = mode === 'wiki' ? 'wiki' : 'catalog';
  const narrowFlag = mode === 'wiki' ? 'a more specific --query <term>' : '--title <term>';
  const offsetLabel = safeOffset > 0 ? ` (offset ${safeOffset})` : '';
  if (hasMoreAfterPage) {
    const cappedNote =
      requestedLimit !== undefined && shown > 0 && shown < requestedLimit ? ` (page capped at ${shown})` : '';
    const paginationFlag =
      shown > 0 ? `--offset ${nextOffset} for the next page, --limit <n>` : '--limit <n>, --offset <n>';
    return `Showing ${shown} of ${total} ${subjectLabel} matches${offsetLabel}${cappedNote}; pass ${paginationFlag}, or ${narrowFlag} to narrow results.`;
  }
  return `Showing ${shown} of ${total} ${subjectLabel} matches (offset ${safeOffset}; end of results); pass --offset 0 or ${narrowFlag} to narrow results.`;
}

function readCatalogRightsValue(value: unknown, skipNegativeRestrictionSentinel = false): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    if (skipNegativeRestrictionSentinel && CATALOG_NO_RESTRICTION_SENTINEL_RE.test(direct)) {
      return null;
    }
    return direct;
  }
  if (Array.isArray(value)) {
    const tokens: string[] = [];
    for (const item of value) {
      const token = readCatalogRightsValue(item, skipNegativeRestrictionSentinel);
      pushUnique(tokens, token);
    }
    return tokens.length > 0 ? tokens.join(', ') : null;
  }
  const rec = readRecord(value);
  if (!rec) {
    return null;
  }
  for (const key of [
    'rights',
    'restriction',
    'restrictions',
    'permission',
    'code',
    'name',
    'type',
    'value',
    'text',
  ]) {
    const token = readCatalogRightsValue(rec[key], skipNegativeRestrictionSentinel);
    if (token) {
      return token;
    }
  }
  return null;
}

function extractCatalogFilmRights(container: Record<string, unknown>): string | null {
  for (const key of CATALOG_FILM_RIGHTS_KEYS) {
    const rights = readCatalogRightsValue(container[key], CATALOG_RESTRICTION_ONLY_KEYS.has(key));
    if (rights) {
      return rights;
    }
  }
  for (const key of CATALOG_ICON_KEYS) {
    for (const icon of extractCatalogIconTokens(container[key])) {
      if (CATALOG_RESTRICTED_ICON_RE.test(icon)) {
        return icon;
      }
    }
  }
  return null;
}

function parseCatalogOnlineFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value;
  }
  const str = readNonEmptyString(value);
  if (!str) {
    return null;
  }
  const normalized = str.toLowerCase().replace(/[\s-]+/g, '_');
  if (CATALOG_ONLINE_TRUE_VALUES.has(normalized)) {
    return true;
  }
  if (CATALOG_ONLINE_FALSE_VALUES.has(normalized)) {
    return false;
  }
  return null;
}

function extractCatalogIconTokens(value: unknown): string[] {
  const direct = readNonEmptyString(value);
  if (direct) {
    return [direct];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    const str = readNonEmptyString(item);
    if (str) {
      out.push(str);
      continue;
    }
    const rec = readRecord(item);
    if (!rec) {
      continue;
    }
    const token =
      readNonEmptyString(rec['name']) ?? readNonEmptyString(rec['type']) ?? readNonEmptyString(rec['value']);
    if (token) {
      out.push(token);
    }
  }
  return out;
}

function parseCatalogOnlineIcon(container: Record<string, unknown>): boolean | null {
  let sawOffline = false;
  for (const key of CATALOG_ICON_KEYS) {
    for (const icon of extractCatalogIconTokens(container[key])) {
      if (CATALOG_ONLINE_ICON_RE.test(icon)) {
        return true;
      }
      if (CATALOG_OFFLINE_ICON_RE.test(icon)) {
        sawOffline = true;
      }
    }
  }
  return sawOffline ? false : null;
}

function parseExplicitCatalogAvailability(
  container: Record<string, unknown>,
  rights: string | null
): boolean | null {
  for (const key of CATALOG_AVAILABILITY_KEYS) {
    const parsed = parseCatalogOnlineFlag(container[key]);
    if (parsed !== null) {
      return parsed;
    }
  }
  const fromIcon = parseCatalogOnlineIcon(container);
  if (fromIcon !== null) {
    return fromIcon;
  }
  if (rights) {
    return CATALOG_OFFLINE_RIGHTS_RE.test(rights) ? false : true;
  }
  return null;
}

function parseCatalogContainersAvailability(containers: readonly Record<string, unknown>[]): boolean | null {
  for (const container of containers) {
    const rights = extractCatalogFilmRights(container);
    const explicit = parseExplicitCatalogAvailability(container, rights);
    if (explicit !== null) {
      return explicit;
    }
  }
  return null;
}

const CATALOG_ONLINE_REPOSITORY_RE = /^(?:online|available\s+online|digital(?:\s+library|\s+images?)?)$/i;
const CATALOG_CD_DISC_FORMAT_RE = /\b(?:cd[-_\s]?rom|compact\s+dis[ck]|dvd(?:[-_\s]?rom)?)\b/i;
const CATALOG_PHYSICAL_ONLY_FORMAT_RE =
  /\b(?:cd[-_\s]?rom|compact\s+dis[ck]|dvd(?:[-_\s]?rom)?|microfiche|fiche|book(?:s)?|monograph(?:s)?|manuscript(?:s)?|microfilm|print)\b/i;
const CATALOG_ONSITE_FHL_ONLY_NOTE_PATTERNS: readonly RegExp[] = [
  /\b(?:family\s+(?:history|search)\s+library|fhl|fsl)\s+(?:computer|workstation|network|intranet)s?\b/i,
  /\b(?:computer|workstation|network)s?\s+(?:at|in)\s+(?:the\s+)?(?:family\s+(?:history|search)\s+library|fhl|fsl)\b/i,
  /\b(?:available\s+only|only\s+available|for\s+use|use\s+only|restricted\s+to|(?:must|may|can)\s+only\s+be\s+(?:viewed|used|accessed)|view(?:ed|able)?\s+only)\b[^.\n]{0,80}\b(?:family\s+(?:history|search)\s+library|salt\s+lake\s+city|fhl|fsl)\b/i,
  /\b(?:family\s+(?:history|search)\s+library|salt\s+lake\s+city)\b[^.\n]{0,60}\b(?:only|on[- ]site|in[- ]library)\b/i,
  /\b(?:in[- ]library\s+use\s+only|on[- ]site\s+(?:use|access)\s+only|library\s+use\s+only|not\s+available\s+(?:for\s+)?online(?:\s+viewing|\s+access)?)\b/i,
];

function hasCatalogOnsiteFhlOnlyNote(notes: readonly string[] | undefined): boolean {
  if (!notes || notes.length === 0) {
    return false;
  }
  return notes.some((note) => CATALOG_ONSITE_FHL_ONLY_NOTE_PATTERNS.some((pattern) => pattern.test(note)));
}

function isOnsiteOnlyPhysicalCatalogItem(
  format: string | null | undefined,
  notes: readonly string[] | undefined
): boolean {
  const normalizedFormat = format?.trim() ?? '';
  if (normalizedFormat && CATALOG_CD_DISC_FORMAT_RE.test(normalizedFormat)) {
    return true;
  }
  if (!hasCatalogOnsiteFhlOnlyNote(notes)) {
    return false;
  }
  return !normalizedFormat || CATALOG_PHYSICAL_ONLY_FORMAT_RE.test(normalizedFormat);
}
const CATALOG_ONLINE_URL_KEYS = [
  'online_urls',
  'onlineUrls',
  'digital_urls',
  'digitalUrls',
  'electronic_location',
  'electronicLocation',
  'electronic_access',
  'electronicAccess',
  'links',
  'link',
  'url',
  'note_link',
  'noteLink',
  'summary',
  'description',
] as const;
const CATALOG_ONLINE_LIST_KEYS = ['note', 'notes', 'copy', 'copies', 'film_note', 'filmNotes'] as const;
const CATALOG_URL_RECORD_KEYS = [
  'href',
  'url',
  'uri',
  'link',
  'text',
  'note',
  'note_link',
  'noteLink',
  'value',
  'content',
  'description',
  'display_text',
] as const;
const HTML_HREF_RE = /href\s*=\s*(?:"([^"]+)"|'([^']+)'|(https?:\/\/[^\s"'<>]+))/gi;
const BARE_HTTP_URL_RE = /https?:\/\/[^\s<>"']+/gi;

function normalizeCatalogOnlineUrl(raw: string): string | null {
  const decoded = raw
    .trim()
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replace(/[),.;:]+$/g, '');
  if (!decoded) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(decoded);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'http:' && (host === 'familysearch.org' || host.endsWith('.familysearch.org'))) {
    parsed.protocol = 'https:';
  }
  return parsed.toString();
}

function collectUrlsFromCatalogText(raw: string, out: string[]): void {
  const inspectable = raw
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
  for (const match of inspectable.matchAll(HTML_HREF_RE)) {
    const candidate = match[1] ?? match[2] ?? match[3];
    if (candidate) {
      pushUnique(out, normalizeCatalogOnlineUrl(candidate));
    }
  }
  const stripped = stripHtmlTags(inspectable);
  for (const match of stripped.matchAll(BARE_HTTP_URL_RE)) {
    pushUnique(out, normalizeCatalogOnlineUrl(match[0]));
  }
}

function collectUrlsFromCatalogValue(value: unknown, out: string[], depth: number): void {
  if (depth > 2) {
    return;
  }
  if (typeof value === 'string') {
    collectUrlsFromCatalogText(value, out);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectUrlsFromCatalogValue(item, out, depth + 1);
    }
    return;
  }
  const rec = readRecord(value);
  if (!rec) {
    return;
  }
  let matchedDirect = false;
  for (const key of CATALOG_URL_RECORD_KEYS) {
    if (rec[key] !== undefined) {
      matchedDirect = true;
      collectUrlsFromCatalogValue(rec[key], out, depth + 1);
    }
  }
  if (!matchedDirect) {
    for (const nested of Object.values(rec)) {
      collectUrlsFromCatalogValue(nested, out, depth + 1);
    }
  }
}

function collectUrlsFromCatalogEntryList(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectUrlsFromCatalogValue(entry, out, 0);
    }
    return;
  }
  if (value !== undefined) {
    collectUrlsFromCatalogValue(value, out, 0);
  }
}

export function extractCatalogOnlineUrls(source: Record<string, unknown>): string[] {
  const urls: string[] = [];
  for (const key of CATALOG_ONLINE_URL_KEYS) {
    if (source[key] !== undefined) {
      collectUrlsFromCatalogValue(source[key], urls, 0);
    }
  }
  for (const key of CATALOG_ONLINE_LIST_KEYS) {
    collectUrlsFromCatalogEntryList(source[key], urls);
  }
  return urls;
}

export function resolveFilmNoteOnlineAvailability(options: {
  readonly filmExplicit: boolean | null;
  readonly itemExplicitAvailableOnline: boolean | null;
  readonly dgsNumber: string | null;
  readonly filmNumber: string | null;
}): boolean | null {
  const { filmExplicit, itemExplicitAvailableOnline, dgsNumber, filmNumber } = options;
  if (filmExplicit !== null) {
    return filmExplicit;
  }
  if (dgsNumber !== null) {
    return itemExplicitAvailableOnline === false ? null : true;
  }
  if (filmNumber !== null) {
    return false;
  }
  return itemExplicitAvailableOnline;
}

function resolveCatalogOnlineAvailability(options: {
  readonly explicitAvailableOnline: boolean | null;
  readonly hasExplicitOnlineFilm: boolean;
  readonly films: readonly FsCatalogFilmNote[];
  readonly dgsNumbers: readonly string[];
  readonly filmNumbers: readonly string[];
  readonly onlineUrls?: readonly string[] | undefined;
  readonly repositories?: readonly string[] | undefined;
  readonly format?: string | null | undefined;
  readonly notes?: readonly string[] | undefined;
}): boolean | null {
  const {
    explicitAvailableOnline,
    hasExplicitOnlineFilm,
    films,
    dgsNumbers,
    filmNumbers,
    onlineUrls,
    repositories,
    format,
    notes,
  } = options;
  const hasOnlineUrls = Boolean(onlineUrls && onlineUrls.length > 0);
  const hasDigitalFilms =
    hasExplicitOnlineFilm ||
    dgsNumbers.length > 0 ||
    films.some((film) => film.dgs_number !== null || film.available_online === true);
  if (!hasOnlineUrls && !hasDigitalFilms && isOnsiteOnlyPhysicalCatalogItem(format, notes)) {
    return false;
  }
  if (explicitAvailableOnline === true || hasExplicitOnlineFilm) {
    return true;
  }
  if (explicitAvailableOnline === false) {
    const hasUncertainDigitizedFilm =
      dgsNumbers.length > 0 &&
      (films.length === 0 ||
        films.some((film) => film.dgs_number !== null && film.available_online !== false));
    if (hasUncertainDigitizedFilm || hasOnlineUrls) {
      return null;
    }
    return false;
  }
  if (
    hasOnlineUrls ||
    films.some((film) => film.available_online === true) ||
    (films.length === 0 && dgsNumbers.length > 0)
  ) {
    return true;
  }
  if (
    (films.length > 0 && films.every((film) => film.available_online === false)) ||
    (films.length === 0 && filmNumbers.length > 0)
  ) {
    return false;
  }
  if (repositories && repositories.length > 0) {
    return repositories.some((repo) => CATALOG_ONLINE_REPOSITORY_RE.test(repo.trim()));
  }
  return null;
}

function extractCatalogFilmNotes(
  container: Record<string, unknown>,
  itemExplicitAvailableOnline: boolean | null = null
): {
  readonly dgsNumbers: string[];
  readonly filmNumbers: string[];
  readonly films: FsCatalogFilmNote[];
  readonly hasExplicitOnlineFilm: boolean;
} {
  const dgsNumbers: string[] = [];
  const filmNumbers: string[] = [];
  const films: FsCatalogFilmNote[] = [];
  let hasExplicitOnlineFilm = false;

  for (const dgs of [
    ...extractStringListField(container['digitalFilmNumbers']),
    ...extractStringListField(container['dgsNumbers']),
    ...extractStringListField(container['digital_film_nos']),
  ]) {
    pushUnique(dgsNumbers, normalizeDgsNumber(dgs));
  }
  for (const film of [
    ...extractStringListField(container['filmNumbers']),
    ...extractStringListField(container['film_nos']),
  ]) {
    pushUnique(filmNumbers, film);
  }

  const rawFilmNotes = [
    ...asRecordList(container['film_note']),
    ...asRecordList(container['filmNotes']),
    ...asRecordList(container['film_notes']),
  ];
  for (const raw of rawFilmNotes) {
    const rawDgs =
      readStringOrInt(raw['digital_film_no']) ??
      readStringOrInt(raw['digitalFilmNumber']) ??
      readStringOrInt(raw['dgs_number']) ??
      readStringOrInt(raw['dgs']);
    const dgsNumber = rawDgs ? normalizeDgsNumber(rawDgs) : null;
    const filmNumber =
      readStringOrInt(raw['filmno']) ??
      readStringOrInt(raw['filmNumber']) ??
      readStringOrInt(raw['film_number']) ??
      readStringOrInt(raw['film_no']);
    const rawNote = readNonEmptyString(raw['text']) ?? readNonEmptyString(raw['public_note']);
    const note = rawNote ? stripHtmlTags(rawNote) || null : null;
    const items = readNonEmptyString(raw['items']);
    const volume = readNonEmptyString(raw['volume']);
    const inclusiveDates = readNonEmptyString(raw['inclusive_dates']);
    const rights = extractCatalogFilmRights(raw);
    const location = readNonEmptyString(raw['copy_location']) ?? readNonEmptyString(raw['location']);
    const filmExplicit = parseExplicitCatalogAvailability(raw, rights);
    if (filmExplicit === true) {
      hasExplicitOnlineFilm = true;
    }
    const filmAvailableOnline = resolveFilmNoteOnlineAvailability({
      filmExplicit,
      itemExplicitAvailableOnline,
      dgsNumber,
      filmNumber,
    });

    pushUnique(dgsNumbers, dgsNumber);
    pushUnique(filmNumbers, filmNumber);

    if (dgsNumber || filmNumber || note || items || volume) {
      films.push({
        dgs_number: dgsNumber,
        film_number: filmNumber,
        note,
        items,
        volume,
        inclusive_dates: inclusiveDates,
        digital_film_rights: rights,
        available_online: filmAvailableOnline,
        location,
      });
    }
  }

  return { dgsNumbers, filmNumbers, films, hasExplicitOnlineFilm };
}

export function parseCatalogIdTarget(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      'Missing catalog ID. Pass a numeric FamilySearch catalog ID (for example, 513294), koha:<ID>, or a /search/catalog/<ID> URL.',
      { exitCode: 2 }
    );
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const match =
      /^\/(?:[a-z]{2}\/)?(?:search\/catalog|service\/search\/catalog\/item)\/(?:[a-z][a-z0-9_-]*:)?(\d+)\/?$/i.exec(
        parsed.pathname
      );
    if (!match?.[1]) {
      throw new FamilySearchError(
        'INVALID_IDENTIFIER',
        `Could not extract a numeric FamilySearch catalog ID from URL '${raw}'.`,
        { exitCode: 2 }
      );
    }
    return match[1];
  }
  const prefixed = /^(?:koha|olib):(\d+)$/i.exec(trimmed);
  if (prefixed?.[1]) {
    return prefixed[1];
  }
  if (/^\d+$/.test(trimmed)) {
    return trimmed;
  }
  throw new FamilySearchError(
    'INVALID_IDENTIFIER',
    `Invalid FamilySearch catalog ID '${raw}'. Expected a numeric ID (for example, 513294), koha:<ID>, or a FamilySearch catalog URL.`,
    { exitCode: 2 }
  );
}

export function normalizeCatalogItemResponse(
  payload: unknown,
  catalogId: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode | 'public'
): FsCatalogDetailResult {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const root = readRecord(payload);
  const source = (root ? readRecord(root['source']) : null) ?? root;
  if (!source || Object.keys(source).length === 0) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch catalog item '${catalogId}' returned empty JSON.`,
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }

  const resolvedId = readStringOrInt(source['titleno']) ?? catalogId;
  const title =
    readNonEmptyString(source['display_title']) ??
    readLocalizedText(source['title']) ??
    '(untitled catalog entry)';

  const authors: string[] = [];
  for (const rawAuthor of asRecordList(source['author'])) {
    const label =
      readNonEmptyString(rawAuthor['display_text']) ??
      readNonEmptyString(rawAuthor['fullname']) ??
      readNonEmptyString(rawAuthor['surname']);
    pushUnique(authors, label);
  }
  const author = authors.length > 0 ? authors.join('; ') : (extractCatalogAuthor(source, title) ?? null);

  const subjects: string[] = [];
  for (const rawSubject of asRecordList(source['subject'])) {
    pushUnique(subjects, readNonEmptyString(rawSubject['text']));
  }

  const notes: string[] = [];
  const collectCatalogNoteText = (rawEntry: unknown): void => {
    if (typeof rawEntry === 'string') {
      const cleaned = stripHtmlTags(rawEntry) || null;
      pushUnique(notes, cleaned);
      return;
    }
    if (Array.isArray(rawEntry)) {
      for (const entry of rawEntry) {
        collectCatalogNoteText(entry);
      }
      return;
    }
    const rec = readRecord(rawEntry);
    if (!rec) {
      return;
    }
    const rawText = readNonEmptyString(rec['text']) ?? readNonEmptyString(rec['value']);
    const cleaned = rawText ? stripHtmlTags(rawText) || null : null;
    pushUnique(notes, cleaned);
  };
  collectCatalogNoteText(source['note']);
  collectCatalogNoteText(source['notes']);

  const repositories: string[] = [];
  const availabilityNotes: string[] = [...notes];
  const collectAvailabilityNote = (value: unknown): void => {
    const text = readNonEmptyString(value);
    if (text) {
      pushUnique(availabilityNotes, stripHtmlTags(text) || null);
    }
  };
  for (const key of ['access', 'restrictions', 'restriction', 'public_note']) {
    collectAvailabilityNote(source[key]);
  }
  for (const rawCopy of asRecordList(source['copy'])) {
    const loc = readNonEmptyString(rawCopy['copy_location']) ?? readNonEmptyString(rawCopy['location']);
    pushUnique(repositories, loc);
    collectAvailabilityNote(rawCopy['note']);
    collectAvailabilityNote(rawCopy['public_note']);
  }

  const format = readNonEmptyString(source['format']);
  const onlineUrls = extractCatalogOnlineUrls(source);

  const itemExplicitAvailableOnline = parseCatalogContainersAvailability([source]);

  const { dgsNumbers, filmNumbers, films, hasExplicitOnlineFilm } = extractCatalogFilmNotes(
    source,
    itemExplicitAvailableOnline
  );
  for (const film of films) {
    pushUnique(repositories, film.location);
  }

  const availableOnline = resolveCatalogOnlineAvailability({
    explicitAvailableOnline: itemExplicitAvailableOnline,
    hasExplicitOnlineFilm,
    films,
    dgsNumbers,
    filmNumbers,
    onlineUrls,
    repositories,
    format,
    notes: availabilityNotes,
  });

  return {
    ok: true,
    mode: 'catalog_item',
    id: resolvedId,
    title,
    author,
    format,
    inclusive_dates:
      readNonEmptyString(source['inclusive_dates']) ??
      extractCatalogInclusiveDates(source, films, undefined, title),
    available_online: availableOnline,
    online_urls: onlineUrls,
    subjects,
    notes,
    repositories,
    dgs_numbers: dgsNumbers,
    film_numbers: filmNumbers,
    films,
    url: `${webOrigin}/search/catalog/${encodeURIComponent(resolvedId)}`,
    transport,
  };
}

export function normalizeCatalogResponse(
  payload: unknown,
  params: FsCatalogParams,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode | 'public'
): FsCatalogResult {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const root = readRecord(payload);
  const offset = Math.max(0, params.offset ?? 0);
  const querySummary = [
    params.query,
    params.title,
    params.subject,
    params.place,
    params.surname,
    params.author,
    params.filmNumber,
    params.dgs,
  ]
    .filter((v): v is string => Boolean(v?.trim()))
    .join(' | ');

  if (params.wiki) {
    const queryObj = root ? readRecord(root['query']) : null;
    const searchInfo = queryObj ? readRecord(queryObj['searchinfo']) : null;
    const rawHits = queryObj ? readRecordArray(queryObj['search']) : [];
    const totalRaw = readNonNegativeInt(searchInfo?.['totalhits']);
    const total = totalRaw ?? offset + rawHits.length;
    const items: FsCatalogItem[] = rawHits.slice(0, params.limit).map((hit, idx) => {
      const title = readNonEmptyString(hit['title']) ?? `Wiki Article ${idx + 1}`;
      const pageId =
        typeof hit['pageid'] === 'number'
          ? String(hit['pageid'])
          : (readNonEmptyString(hit['pageid']) ?? String(idx + 1));
      const rawSnippet = readNonEmptyString(hit['snippet']);
      const cleanSnippet = rawSnippet ? stripHtmlTags(rawSnippet) || null : null;
      return {
        id: pageId,
        kind: 'wiki',
        title,
        author: null,
        place: params.place?.trim() || null,
        inclusive_dates: null,
        url: `${webOrigin}/en/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`,
        summary: cleanSnippet,
        available_online: null,
        repositories: [],
        dgs_numbers: [],
        film_numbers: [],
        score: null,
      };
    });

    const wikiHint = buildCatalogTruncationHint({
      mode: 'wiki',
      shown: items.length,
      total,
      offset,
      requestedLimit: params.limit,
    });
    return {
      ok: true,
      mode: 'wiki',
      query_summary: querySummary,
      total,
      offset,
      returned: items.length,
      total_is_corpus_estimate: false,
      items,
      warnings: [],
      ...(wikiHint ? { hint: wikiHint } : {}),
      web_url: buildCatalogWebUrl(env, params),
      transport,
    };
  }

  const hasQuery = Boolean(
    params.query?.trim() ||
      params.title?.trim() ||
      params.subject?.trim() ||
      params.place?.trim() ||
      params.surname?.trim() ||
      params.author?.trim() ||
      params.filmNumber?.trim() ||
      params.dgs?.trim()
  );

  const searchHits = root ? readRecordArray(root['searchHits']) : [];
  if (searchHits.length > 0 || (root && readNonNegativeInt(root['totalHits']) !== null)) {
    const mappedItems: FsCatalogItem[] = searchHits.map((hit, idx) => {
      const metadataHit = readRecord(hit['metadataHit']) ?? hit;
      const metadata = readRecord(metadataHit['metadata']) ?? metadataHit;
      const score = readFiniteNumber(metadataHit['score'] ?? hit['score']);
      const title = readLocalizedText(metadata['title'] ?? metadata['titles']) ?? '(untitled catalog entry)';
      const identifierObj = readRecord(metadata['identifier']);
      const rawIdentifier =
        (identifierObj ? readNonEmptyString(identifierObj['value']) : null) ??
        readNonEmptyString(metadata['identifier']) ??
        readNonEmptyString(metadata['id']);
      const { id, url } = parseCatalogIdentifier(rawIdentifier, `cat-${idx + 1}`, webOrigin);
      const repositories = extractCatalogRepositories(metadata);
      const availabilityContainers = [metadata];
      if (metadataHit !== metadata) {
        availabilityContainers.push(metadataHit);
      }
      if (hit !== metadataHit) {
        availabilityContainers.push(hit);
      }
      const explicitAvailableOnline = parseCatalogContainersAvailability(availabilityContainers);
      const { dgsNumbers, filmNumbers, films, hasExplicitOnlineFilm } = extractCatalogFilmNotes(
        metadata,
        explicitAvailableOnline
      );
      const summary = readLocalizedText(metadata['summary'] ?? metadata['description'] ?? metadata['notes']);
      const availableOnline = resolveCatalogOnlineAvailability({
        explicitAvailableOnline,
        hasExplicitOnlineFilm,
        films,
        dgsNumbers,
        filmNumbers,
        repositories,
        notes: summary ? [summary] : undefined,
      });
      const extraContainers: Record<string, unknown>[] = [];
      if (metadataHit !== metadata) {
        extraContainers.push(metadataHit);
      }
      if (hit !== metadataHit) {
        extraContainers.push(hit);
      }
      const author = extractCatalogAuthor(metadata, title, extraContainers);
      const place = extractCatalogPlace(metadata);
      const inclusiveDates = extractCatalogInclusiveDates(metadata, films, extraContainers, title);
      return {
        id,
        kind: 'catalog',
        title,
        author,
        place,
        inclusive_dates: inclusiveDates,
        url,
        summary,
        available_online: availableOnline,
        repositories,
        dgs_numbers: dgsNumbers,
        film_numbers: filmNumbers,
        score,
      };
    });

    const rawTotalHits = readCatalogTotalCount(root, CATALOG_V2_TOTAL_KEYS);
    const hadZeroScoreNoise = hasQuery && mappedItems.some((item) => item.score !== null && item.score <= 0);
    const filteredItems = hadZeroScoreNoise
      ? mappedItems.filter((item) => item.score === null || item.score > 0)
      : mappedItems;
    const total = hadZeroScoreNoise
      ? offset + filteredItems.length
      : (rawTotalHits ?? offset + filteredItems.length);
    const pagedItems = filteredItems.slice(0, params.limit);
    const totalIsCorpusEstimate =
      !hadZeroScoreNoise && rawTotalHits !== null && hasQuery && rawTotalHits >= 2_000_000;

    const catalogHint =
      buildCatalogTruncationHint({
        mode: 'catalog',
        shown: pagedItems.length,
        total,
        offset,
        requestedLimit: params.limit,
      }) ?? buildCatalogEmptyQueryHint(params, pagedItems.length);
    return {
      ok: true,
      mode: 'catalog',
      query_summary: querySummary,
      total,
      offset,
      returned: pagedItems.length,
      total_is_corpus_estimate: totalIsCorpusEstimate,
      items: pagedItems,
      warnings: buildCatalogSearchWarnings(params, pagedItems.length),
      ...(catalogHint ? { hint: catalogHint } : {}),
      web_url: buildCatalogWebUrl(env, params),
      transport,
    };
  }

  const rawEntries = root
    ? readRecordArray(root['entries'] ?? root['items'] ?? root['hits'] ?? root['results'] ?? root['docs'])
    : [];
  const rawFallbackTotal = readCatalogTotalCount(root, CATALOG_FALLBACK_TOTAL_KEYS);
  const mappedFallback: FsCatalogItem[] = rawEntries.map((entry, idx) => {
    const rawId = readNonEmptyString(entry['id']) ?? readNonEmptyString(entry['titleno']);
    const parsedId = parseCatalogIdentifier(rawId, `cat-${idx + 1}`, webOrigin);
    const title = readLocalizedText(entry['title']) ?? '(untitled catalog entry)';
    const author = extractCatalogAuthor(entry, title);
    const place = readLocalizedText(entry['place']) ?? readLocalizedText(entry['locality']);
    const rawUrl = readNonEmptyString(entry['url']);
    const url = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : parsedId.url;
    const summary = readLocalizedText(entry['summary']) ?? readLocalizedText(entry['description']);
    const repositories = extractCatalogRepositories(entry);
    const explicitAvailableOnline = parseCatalogContainersAvailability([entry]);
    const { dgsNumbers, filmNumbers, films, hasExplicitOnlineFilm } = extractCatalogFilmNotes(
      entry,
      explicitAvailableOnline
    );
    const availableOnline = resolveCatalogOnlineAvailability({
      explicitAvailableOnline,
      hasExplicitOnlineFilm,
      films,
      dgsNumbers,
      filmNumbers,
      repositories,
      notes: summary ? [summary] : undefined,
    });
    const inclusiveDates = extractCatalogInclusiveDates(entry, films, undefined, title);
    return {
      id: parsedId.id,
      kind: 'catalog',
      title,
      author,
      place,
      inclusive_dates: inclusiveDates,
      url,
      summary,
      available_online: availableOnline,
      repositories,
      dgs_numbers: dgsNumbers,
      film_numbers: filmNumbers,
      score: readFiniteNumber(entry['score']),
    };
  });
  const fallbackZeroNoise = hasQuery && mappedFallback.some((item) => item.score !== null && item.score <= 0);
  const filteredFallback = fallbackZeroNoise
    ? mappedFallback.filter((item) => item.score === null || item.score > 0)
    : mappedFallback;
  const total = fallbackZeroNoise
    ? offset + filteredFallback.length
    : (rawFallbackTotal ?? offset + filteredFallback.length);
  const pagedFallback = filteredFallback.slice(0, params.limit);

  const fallbackHint =
    buildCatalogTruncationHint({
      mode: 'catalog',
      shown: pagedFallback.length,
      total,
      offset,
      requestedLimit: params.limit,
    }) ?? buildCatalogEmptyQueryHint(params, pagedFallback.length);
  return {
    ok: true,
    mode: 'catalog',
    query_summary: querySummary,
    total,
    offset,
    returned: pagedFallback.length,
    total_is_corpus_estimate: false,
    items: pagedFallback,
    warnings: buildCatalogSearchWarnings(params, pagedFallback.length),
    ...(fallbackHint ? { hint: fallbackHint } : {}),
    web_url: buildCatalogWebUrl(env, params),
    transport,
  };
}

const DATE_TEXT_KEYS = [
  'originalText',
  'original',
  'localizedText',
  'localized',
  'formal',
  'text',
  'value',
] as const;

const PLACE_TEXT_KEYS = ['originalText', 'original', 'localizedText', 'localized', 'text', 'value'] as const;

function readFlexibleText(value: unknown, keys: readonly string[]): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    return direct;
  }
  const rec = readRecord(value);
  if (!rec) {
    return null;
  }
  for (const key of keys) {
    const candidate = readNonEmptyString(rec[key]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

function normalizeGenderLabel(raw: unknown): string | null {
  const rec = readRecord(raw);
  const str = readNonEmptyString(rec ? rec['type'] : raw);
  if (!str) {
    return null;
  }
  const short = shortFactType(str);
  const lower = short.toLowerCase();
  if (lower === 'male') return 'Male';
  if (lower === 'female') return 'Female';
  if (lower === 'unknown') return 'Unknown';
  return short;
}

function extractServicePersonName(person: Record<string, unknown>): string {
  const direct =
    readNonEmptyString(person['name']) ??
    readNonEmptyString(person['fullName']) ??
    readNonEmptyString(person['displayName']);
  if (direct) {
    return direct;
  }
  const details = readRecord(person['details']);
  const detailsName = details
    ? (readNonEmptyString(details['name']) ?? readNonEmptyString(details['fullName']))
    : null;
  if (detailsName) {
    return detailsName;
  }
  const nameConclusion = readRecord(person['nameConclusion']);
  const conclusionDetails = nameConclusion ? readRecord(nameConclusion['details']) : null;
  if (conclusionDetails) {
    for (const form of readRecordArray(conclusionDetails['nameForms'])) {
      const candidate = extractNameFromForm(form);
      if (candidate) {
        return candidate;
      }
    }
  }
  return extractPersonName(person);
}

function extractServiceVital(
  container: Record<string, unknown>,
  field: 'birth' | 'death' | 'burial'
): { readonly date: string | null; readonly place: string | null } {
  const rawVital = readRecord(container[field]) ?? readRecord(container[`${field}Conclusion`]);
  const vitalDetails = (rawVital ? readRecord(rawVital['details']) : null) ?? rawVital;
  const date =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['date'], DATE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['dateText']))
      : null) ?? readNonEmptyString(container[`${field}Date`]);
  const rawPlace =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['place'], PLACE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['placeText']))
      : null) ?? readNonEmptyString(container[`${field}Place`]);
  return { date, place: normalizePlaceText(rawPlace) };
}

function extractServiceFacts(container: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  const rawFacts = [...readRecordArray(container['facts']), ...readRecordArray(container['otherFacts'])];
  for (const rawFact of rawFacts) {
    const details = readRecord(rawFact['details']) ?? rawFact;
    const rawType =
      readNonEmptyString(rawFact['type']) ?? readNonEmptyString(rawFact['conclusionType']) ?? 'Fact';
    const date = readFlexibleText(details['date'], DATE_TEXT_KEYS) ?? readNonEmptyString(details['dateText']);
    const rawPlace =
      readFlexibleText(details['place'], PLACE_TEXT_KEYS) ?? readNonEmptyString(details['placeText']);
    const place = normalizePlaceText(rawPlace);
    const value = readNonEmptyString(details['value']) ?? readNonEmptyString(details['description']);
    facts.push({ type: shortFactType(rawType), date, place, value });
  }
  return facts;
}

function extractServiceMarriage(container: Record<string, unknown>): {
  readonly date: string | null;
  readonly place: string | null;
} {
  const facts = extractServiceFacts(container);
  const marriageFacts = facts.filter((fact) => fact.type.toLowerCase() === 'marriage');
  let date = marriageFacts.find((fact) => fact.date !== null)?.date ?? null;
  let place = selectMostSpecificFactPlace(marriageFacts);

  for (const candidateKey of ['marriage', 'marriageEvent', 'marriageFact', 'event'] as const) {
    const node = readRecord(container[candidateKey]);
    if (!node) {
      continue;
    }
    const nodeType = (readNonEmptyString(node['type']) ?? '').toLowerCase();
    if (candidateKey === 'event' && nodeType && !nodeType.includes('marriage')) {
      continue;
    }
    const details = readRecord(node['details']) ?? node;
    const nodeDate =
      readFlexibleText(details['date'], DATE_TEXT_KEYS) ?? readNonEmptyString(details['dateText']);
    const nodePlace = normalizePlaceText(
      readFlexibleText(details['place'], PLACE_TEXT_KEYS) ?? readNonEmptyString(details['placeText'])
    );
    date = date ?? nodeDate;
    place = selectMoreSpecificPlace(place, nodePlace);
  }

  const directDate = readFlexibleText(container['marriageDate'], DATE_TEXT_KEYS);
  const directPlace = normalizePlaceText(readFlexibleText(container['marriagePlace'], PLACE_TEXT_KEYS));
  return {
    date: date ?? directDate,
    place: selectMoreSpecificPlace(place, directPlace),
  };
}

function parseServiceRelativeMeta(
  raw: unknown,
  targetPid: string
): {
  readonly pid: string;
  readonly name: string | null;
  readonly living: boolean | null;
  readonly lifespan: string | null;
} | null {
  const rec = readRecord(raw);
  if (!rec) {
    return null;
  }
  const relPid = (
    readNonEmptyString(rec['id']) ??
    readNonEmptyString(rec['personId']) ??
    extractResourceId(rec)
  )?.toUpperCase();
  if (!relPid || relPid === targetPid) {
    return null;
  }
  const extractedName = extractServicePersonName(rec);
  const details = readRecord(rec['details']) ?? rec;
  const display = readRecord(rec['display']);
  const living =
    typeof rec['living'] === 'boolean'
      ? rec['living']
      : typeof rec['isLiving'] === 'boolean'
        ? rec['isLiving']
        : typeof details['living'] === 'boolean'
          ? details['living']
          : typeof details['isLiving'] === 'boolean'
            ? details['isLiving']
            : null;
  const lifespan =
    readNonEmptyString(rec['lifeSpan']) ??
    readNonEmptyString(rec['lifespan']) ??
    readNonEmptyString(details['lifeSpan']) ??
    readNonEmptyString(details['lifespan']) ??
    (display ? readNonEmptyString(display['lifespan']) : null);
  return {
    pid: relPid,
    name: extractedName === '(unknown name)' ? null : extractedName,
    living,
    lifespan,
  };
}

function addServiceSpouse(
  map: Map<string, FsSpouseSummary>,
  raw: unknown,
  targetPid: string,
  marriage: { readonly date: string | null; readonly place: string | null }
): void {
  const meta = parseServiceRelativeMeta(raw, targetPid);
  if (!meta) {
    return;
  }
  const existing = map.get(meta.pid);
  if (existing) {
    map.set(meta.pid, {
      ...existing,
      marriage_date: existing.marriage_date ?? marriage.date,
      marriage_place: selectMoreSpecificPlace(existing.marriage_place, marriage.place),
    });
    return;
  }
  map.set(meta.pid, {
    ...meta,
    relationship: 'spouse',
    marriage_date: marriage.date,
    marriage_place: marriage.place,
  });
}

function addServiceRelatedPerson(
  map: Map<string, FsRelatedPerson>,
  raw: unknown,
  targetPid: string,
  relationship: 'parent' | 'child'
): void {
  const meta = parseServiceRelativeMeta(raw, targetPid);
  if (!meta || map.has(meta.pid)) {
    return;
  }
  map.set(meta.pid, {
    ...meta,
    relationship,
  });
}

export function normalizeServicePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  if (root && readRecordArray(root['persons']).length > 0) {
    return normalizePersonResponse(root, pid, env, transport);
  }

  const data = (root ? readRecord(root['data']) : null) ?? root;
  const personNode = (data ? readRecord(data['person']) : null) ?? data;
  if (
    !data ||
    !personNode ||
    !(
      personNode['id'] ||
      personNode['personId'] ||
      personNode['name'] ||
      personNode['fullName'] ||
      personNode['nameConclusion'] ||
      personNode['details'] ||
      personNode['facts'] ||
      personNode['birth'] ||
      personNode['death'] ||
      personNode['burial']
    )
  ) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const details = readRecord(personNode['details']) ?? personNode;
  const targetPid = (
    readNonEmptyString(personNode['id']) ??
    readNonEmptyString(personNode['personId']) ??
    readNonEmptyString(data['id']) ??
    pid
  ).toUpperCase();
  const living =
    personNode['living'] === true || personNode['isLiving'] === true || details['living'] === true;
  const lifespan =
    readNonEmptyString(personNode['lifeSpan']) ??
    readNonEmptyString(personNode['lifespan']) ??
    readNonEmptyString(details['lifeSpan']) ??
    readNonEmptyString(details['lifespan']);

  const facts = extractServiceFacts(personNode);
  if (details !== personNode) {
    facts.push(...extractServiceFacts(details));
  }

  const birthVital = extractServiceVital(details, 'birth');
  const deathVital = extractServiceVital(details, 'death');
  const burialVital = extractServiceVital(details, 'burial');

  const vitalEntries: readonly {
    readonly type: 'Birth' | 'Death' | 'Burial';
    readonly vital: { readonly date: string | null; readonly place: string | null };
  }[] = [
    { type: 'Birth', vital: birthVital },
    { type: 'Death', vital: deathVital },
    { type: 'Burial', vital: burialVital },
  ];
  for (const entry of vitalEntries) {
    if (
      (entry.vital.date || entry.vital.place) &&
      !facts.some((fact) => fact.type.toLowerCase() === entry.type.toLowerCase())
    ) {
      facts.push({
        type: entry.type,
        date: entry.vital.date,
        place: entry.vital.place,
        value: null,
      });
    }
  }

  const birthFacts = facts.filter((f) => f.type.toLowerCase() === 'birth');
  const deathFacts = facts.filter((f) => f.type.toLowerCase() === 'death');
  const birth = {
    date: birthVital.date ?? birthFacts.find((f) => f.date !== null)?.date ?? null,
    place: selectMoreSpecificPlace(birthVital.place, selectMostSpecificFactPlace(birthFacts)),
  };
  const death = {
    date: deathVital.date ?? deathFacts.find((f) => f.date !== null)?.date ?? null,
    place: selectMoreSpecificPlace(deathVital.place, selectMostSpecificFactPlace(deathFacts)),
  };

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsSpouseSummary>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  for (const item of [...readRecordArray(data['parents']), ...readRecordArray(data['familiesAsChild'])]) {
    const coupleKeys = ['parent1', 'parent2', 'father', 'mother', 'husband', 'wife'] as const;
    const nestedParents = readRecordArray(item['parents']);
    let foundNested = false;
    for (const key of coupleKeys) {
      if (item[key]) {
        addServiceRelatedPerson(parentsMap, item[key], targetPid, 'parent');
        foundNested = true;
      }
    }
    for (const parent of nestedParents) {
      addServiceRelatedPerson(parentsMap, parent, targetPid, 'parent');
      foundNested = true;
    }
    if (!foundNested) {
      addServiceRelatedPerson(parentsMap, item, targetPid, 'parent');
    }
  }

  for (const item of [
    ...readRecordArray(data['spouses']),
    ...readRecordArray(data['familiesAsParent']),
    ...readRecordArray(data['families']),
  ]) {
    const marriage = extractServiceMarriage(item);
    const partnerKeys = ['spouse', 'husband', 'wife', 'parent1', 'parent2'] as const;
    let foundPartner = false;
    for (const key of partnerKeys) {
      if (item[key]) {
        addServiceSpouse(spousesMap, item[key], targetPid, marriage);
        foundPartner = true;
      }
    }
    if (!foundPartner) {
      addServiceSpouse(spousesMap, item, targetPid, marriage);
    }
    for (const child of readRecordArray(item['children'])) {
      addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
    }
  }

  for (const child of readRecordArray(data['children'])) {
    addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
  }

  return {
    ok: true,
    id: targetPid,
    pid: targetPid,
    name: extractServicePersonName(personNode),
    gender: normalizeGenderLabel(personNode['gender'] ?? details['gender']),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

export function normalizeServiceSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(root, pid, limit, env, transport);
  }
  if (data && readRecordArray(data['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(data, pid, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['sources'] ??
          data?.['sourceReferences'] ??
          data?.['source-references'] ??
          root?.['sources'] ??
          root?.['sourceReferences'] ??
          root?.['source-references'] ??
          root?.['data']
      );

  const normalizedItems: FsSourceItem[] = [];
  for (const entry of rawItems) {
    const nestedDesc = readRecord(entry['sourceDescription']) ?? readRecord(entry['description']);
    const id =
      readNonEmptyString(entry['id']) ??
      readNonEmptyString(entry['sourceId']) ??
      readNonEmptyString(entry['descriptionId']) ??
      readNonEmptyString(nestedDesc?.['id']) ??
      `src-${normalizedItems.length + 1}`;
    const rawTitle = readLocalizedText(
      entry['title'] ??
        entry['titles'] ??
        entry['sourceTitle'] ??
        nestedDesc?.['title'] ??
        nestedDesc?.['titles']
    );
    const citation = cleanCitationText(
      readLocalizedText(
        entry['citation'] ??
          entry['citations'] ??
          entry['sourceCitation'] ??
          nestedDesc?.['citation'] ??
          nestedDesc?.['citations']
      )
    );
    const notes: string[] = [];
    const rawNotes = entry['notes'] ?? nestedDesc?.['notes'];
    if (Array.isArray(rawNotes)) {
      for (const note of rawNotes) {
        const direct = readNonEmptyString(note);
        if (direct) {
          notes.push(direct);
          continue;
        }
        const rec = readRecord(note);
        const text = rec ? readNonEmptyString(rec['text']) : null;
        if (text) {
          notes.push(text);
        }
      }
    } else {
      const singleNote = readNonEmptyString(entry['note'] ?? nestedDesc?.['note']);
      if (singleNote) {
        notes.push(singleNote);
      }
    }
    const attribution = readRecord(entry['attribution']) ?? readRecord(nestedDesc?.['attribution']);
    const modifiedRaw =
      entry['modified'] ??
      entry['modifiedDate'] ??
      nestedDesc?.['modified'] ??
      nestedDesc?.['modifiedDate'] ??
      attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    const locator = collectSourceLocatorCandidates([entry, nestedDesc], citation);
    const resolvedUrl = locator.url;
    const ark = locator.ark;
    const memoryId = locator.memoryId;
    const title = resolveSourceTitle(rawTitle, citation, ark, resolvedUrl, memoryId);
    normalizedItems.push({
      id,
      title: scrubSsnText(title),
      citation: scrubNullableSsnText(citation),
      url: resolvedUrl,
      ark,
      memory_id: memoryId,
      notes: notes.map((note) => scrubSsnText(note)),
      modified,
    });
  }

  const items = deduplicateSourceItems(normalizedItems);
  const sources = items.slice(0, limit);
  return {
    ok: true,
    pid,
    total: items.length,
    truncated: sources.length < items.length,
    sources,
    url: buildSourcesWebUrl(env, pid),
    transport,
  };
}

export function normalizeServiceAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  const rawCollection =
    data?.['persons'] ??
    data?.['ancestors'] ??
    data?.['ahnentafel'] ??
    root?.['persons'] ??
    root?.['ancestors'] ??
    root?.['ahnentafel'];

  const entries: Array<{ readonly person: Record<string, unknown>; readonly fallbackAsc: number | null }> =
    [];
  if (Array.isArray(rawCollection)) {
    for (const person of readRecordArray(rawCollection)) {
      entries.push({ person, fallbackAsc: null });
    }
  } else {
    const mapRecord = readRecord(rawCollection);
    if (mapRecord) {
      for (const [key, val] of Object.entries(mapRecord)) {
        const rec = readRecord(val);
        if (!rec) {
          continue;
        }
        const fallbackAsc = /^\d+$/.test(key) ? Number.parseInt(key, 10) : null;
        entries.push({ person: rec, fallbackAsc });
      }
    }
  }

  const ancestors: FsAncestryEntry[] = [];
  for (const { person, fallbackAsc } of entries) {
    const personPid = (
      readNonEmptyString(person['id']) ?? readNonEmptyString(person['personId'])
    )?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascNum = parseStrictAscendancyNumber(
      person['ascendancyNumber'] ?? person['ahnentafel'] ?? display?.['ascendancyNumber'] ?? fallbackAsc
    );
    if (ascNum === null) {
      continue;
    }
    const genRaw = person['generation'];
    const generation =
      typeof genRaw === 'number' && Number.isInteger(genRaw) && genRaw >= 1
        ? genRaw
        : Math.floor(Math.log2(ascNum)) + 1;
    const facts = extractFacts(person);
    const serviceBirth = extractServiceVital(person, 'birth');
    const serviceDeath = extractServiceVital(person, 'death');
    const gedcomBirth = extractVital(person, facts, 'birth');
    const gedcomDeath = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractServicePersonName(person),
      living: person['living'] === true || person['isLiving'] === true,
      lifespan:
        readNonEmptyString(person['lifeSpan']) ??
        readNonEmptyString(person['lifespan']) ??
        (display ? readNonEmptyString(display['lifespan']) : null),
      birth_date: serviceBirth.date ?? gedcomBirth.date,
      birth_place: selectMoreSpecificPlace(serviceBirth.place, gedcomBirth.place),
      death_date: serviceDeath.date ?? gedcomDeath.date,
      death_place: selectMoreSpecificPlace(serviceDeath.place, gedcomDeath.place),
      url: buildPersonWebUrl(env, personPid),
    });
  }

  ancestors.sort((a, b) => a.ascendancy_number - b.ascendancy_number);
  const containsLiving = ancestors.some((a) => a.living);

  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

export function normalizeServiceMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeMemoriesResponse(root, pid, filterType, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['memories'] ??
          data?.['artifacts'] ??
          data?.['items'] ??
          root?.['memories'] ??
          root?.['artifacts'] ??
          root?.['items'] ??
          root?.['data']
      );

  const allItems: FsMemoryItem[] = [];
  for (const item of rawItems) {
    const rawId = item['id'] ?? item['artifactId'] ?? item['memoryId'];
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : readNonEmptyString(rawId);
    if (!id) {
      continue;
    }
    const contentType =
      readNonEmptyString(item['contentType']) ??
      readNonEmptyString(item['mediaType']) ??
      readNonEmptyString(item['mimeType']);
    const resourceType =
      readNonEmptyString(item['category']) ??
      readNonEmptyString(item['artifactType']) ??
      readNonEmptyString(item['type']) ??
      readNonEmptyString(item['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(item['links']);
    const memoryLink = links ? readRecord(links['memory']) : null;
    const artifactUrl =
      readBinaryCandidateUrl(item['artifactUrl']) ??
      readBinaryCandidateUrl(item['originalUrl']) ??
      readBinaryCandidateUrl(item['url']) ??
      selectMemoryArtifactUrl(item);
    const thumbnailUrl = selectMemoryThumbnailUrl(item);
    const meta = extractArtifactMetadataFields(item);
    const pageUrl =
      readNonEmptyString(item['pageUrl']) ??
      readNonEmptyString(item['memoryUrl']) ??
      (memoryLink ? readNonEmptyString(memoryLink['href']) : null) ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(item['title'] ?? item['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      thumbnail_url: thumbnailUrl,
      width: meta.width,
      height: meta.height,
      size: meta.size,
      filename: meta.filename,
      description: readLocalizedText(item['description'] ?? item['descriptions']),
    });
  }

  const filtered =
    filterType === 'all' ? allItems : allItems.filter((item) => item.media_type === filterType);
  const memories = filtered.slice(0, limit);

  return {
    ok: true,
    pid,
    filter_type: filterType,
    total: filtered.length,
    truncated: memories.length < filtered.length,
    memories,
    url: buildMemoriesWebUrl(env, pid),
    transport,
  };
}
