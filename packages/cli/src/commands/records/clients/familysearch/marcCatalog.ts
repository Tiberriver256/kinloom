import { collapseWhitespace } from '../../runtime/parse.js';
import {
  assertAllowedFamilySearchUrl,
  normalizeDgsNumber,
  readFiniteNumber,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  stripHtmlTags,
} from './identifiers.js';
import { buildCatalogWebUrl } from './searchQuery.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FsCatalogDetailResult,
  type FsCatalogFilmNote,
  type FsCatalogItem,
  type FsCatalogParams,
  type FsCatalogResult,
} from './types.js';

const MARC_AUTHOR_ROLE_RE =
  /^(?:\[?\s*(?:(?:compiled|edited|written|transcribed|indexed|collected|prepared|extracted|abstracted|arranged|recorded|authored|translated|revised|copied|gathered)(?:\s+and\s+(?:compiled|edited|written|transcribed|indexed|collected|prepared|extracted|abstracted|arranged|recorded|authored|translated|revised|copied|gathered))*\s+)?by\s*\]?\s+)/i;

const NON_AUTHOR_STATEMENT_RE =
  /^(?:\d|vol(?:ume)?s?\.?\b|v\.\s*\d|pt\.?\b|part\b|bk\.?\b|book\b|no\.?\b|nos\.?\b|pp?\.?\s*\d|pages?\b|ser(?:ies)?\.?\b|sec(?:tion)?\.?\b|film\b|roll\b|reel\b|item\b|microfilm\b|appendix\b|supplement\b)/i;

const KEEP_TRAILING_PERIOD_RE = /(?:\b[A-Z]\.|\b(?:Jr|Sr|Dr|Mr|Mrs|Ms|Rev|Hon|Inc|Co|Ltd|Soc|Dept|Assn)\.)$/i;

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

const CATALOG_URL_HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

const CATALOG_URL_HTML_ENTITY_RE = /&(?:amp|quot|#39|apos);/g;

function normalizeCatalogOnlineUrl(raw: string): string | null {
  const decoded = raw
    .trim()
    .replace(CATALOG_URL_HTML_ENTITY_RE, (entity) => CATALOG_URL_HTML_ENTITIES[entity] ?? entity)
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
