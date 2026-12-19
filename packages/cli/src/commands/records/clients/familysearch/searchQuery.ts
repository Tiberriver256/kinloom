import { collapseWhitespace } from '../../runtime/parse.js';
import { COMPOUND_DGS_SUFFIX_RE, normalizeDgsNumber } from './identifiers.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_RECORD_TYPES,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchRecordType,
  type FsCatalogParams,
  type FsSearchParams,
} from './types.js';

const NUMERIC_COLLECTION_ID_RE = /^\d+$/;

const SOURCE_MEMORY_URL_PATH_RE =
  /(?:^|\/)(?:photos\/artifacts|platform\/memories\/memories|memories\/memor(?:y|ies))\/(\d+)(?=$|\/)/i;

const NUMIDENT_COLLECTION_ID = '5000016';

const PLAUSIBLE_NAME_DISALLOWED_RE = /[\d:=/?*<>()[\]{}"\\]/;

const RECORDS_QUERY_UNSUPPORTED_MSG =
  'FamilySearch historical records search (--scope records) does not support free-text --query alongside structured name fields. Use --collection, --country, --film-number, --place, --residence-place, --birth-place, or --death-place (or --dgs / --event-place / --event-year) instead.';

const RECORDS_QUERY_NOT_NAME_MSG =
  'FamilySearch historical records search (--scope records) does not support free-text --query (hr/v2/personas rejects q.any with HTTP 400). Use structured filters such as --given, --surname, --name, --collection, --country, --film-number, --dgs, --place, --residence-place, --birth-place, --death-place, --event-place, or --event-year.';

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

export function buildRecordsSearchHint(params: FsSearchParams, total: number): string | undefined {
  return buildBroadEventYearRelativesHint(params, total) ?? buildBroadPlaceHint(params, total);
}

export function collectSearchWarnings(params: FsSearchParams, total?: number): readonly string[] {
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
