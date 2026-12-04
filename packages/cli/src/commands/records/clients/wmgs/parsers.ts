import { CliValidationError } from '../../../../errors.js';
import { assertSafeUrl, type UrlSecurityPolicy } from '../../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { RecordRuntimeError } from '../../runtime/types.js';

export const WMGS_BASE = 'http://data.wmgs.org';
export const WMGS_NEWSPAPERS_URL = 'http://data.wmgs.org/Newspapers/';
export const WMGS_NEWSPAPERS_FMPRO_URL = 'http://data.wmgs.org/Newspapers/FMPro';
export const WMGS_MARRIAGES_URL = 'http://data.wmgs.org/Marriages/';
export const WMGS_MARRIAGES_FMPRO_URL = 'http://data.wmgs.org/Marriages/FMPro';

export const KDL_ARCHIVES_BASE = 'https://archives.kdl.org/';
export const MIGENWEB_KENT_BASE = 'https://www.migenweb.org/kent/';
export const MILFORD_LIBRARY_BASE = 'https://www.milfordlibrary.info/';
export const OCPHS_BASE = 'https://www.ocphs.org/';

export const WMGS_ALLOWED_HOSTS = ['data.wmgs.org', 'www.wmgs.org'] as const;
export const KDL_ALLOWED_HOSTS = ['archives.kdl.org'] as const;
export const MIGENWEB_ALLOWED_HOSTS = ['www.migenweb.org', 'migenweb.org', 'kent.migenweb.org'] as const;
export const OAKLAND_ALLOWED_HOSTS = [
  'www.milfordlibrary.info',
  'milfordlibrary.info',
  'www.ocphs.org',
  'ocphs.org',
] as const;

/**
 * WMGS hosts its legacy FileMaker Pro Web Companion databases on documented plain HTTP port 80
 * (`http://data.wmgs.org/Newspapers/` and `http://data.wmgs.org/Marriages/`).
 * Enforce strict host allowlisting and private-IP blocking while permitting http:.
 */
export const WMGS_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['http:', 'https:'],
  allowedHosts: WMGS_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const KDL_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: KDL_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const MIGENWEB_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: MIGENWEB_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const OAKLAND_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: OAKLAND_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const WMGS_RECORD_TYPES = ['ANN', 'ART', 'Birth', 'ENG', 'FUN', 'MEM', 'MISC', 'Obit', 'WED'] as const;

export type WmgsRecordType = (typeof WMGS_RECORD_TYPES)[number];
export type WmgsMatchMode = 'bw' | 'eq';

export const MIGENWEB_SECTIONS: Readonly<Record<string, string>> = {
  index: 'index.html',
  vitals: 'vitals.html',
  people: 'people.html',
  history: 'history.html',
  misc: 'miscdata.html',
  business: 'business.html',
  resources: 'resources.html',
};

export interface WmgsNewspaperRecord {
  readonly soundex: string | null;
  readonly surname: string;
  readonly first_name: string | null;
  readonly published_date: string | null;
  readonly record_type: string | null;
  readonly page: string | null;
  readonly extras: string | null;
  readonly detail_url: string | null;
}

export interface WmgsNewspaperSearchResult {
  readonly total: number;
  readonly showing_from: number | null;
  readonly showing_to: number | null;
  readonly next_skip: number | null;
  readonly records: readonly WmgsNewspaperRecord[];
}

export interface WmgsMarriageRecord {
  readonly party1_surname: string;
  readonly party1_first_name: string | null;
  readonly party2_surname: string;
  readonly party2_first_name: string | null;
  readonly book_number: string | null;
  readonly page_number: string | null;
  readonly year: string | null;
}

export interface WmgsMarriageSearchResult {
  readonly total: number;
  readonly showing_from: number | null;
  readonly showing_to: number | null;
  readonly next_skip: number | null;
  readonly records: readonly WmgsMarriageRecord[];
}

export interface KdlArchiveEntry {
  readonly title: string;
  readonly url: string;
  readonly kind: 'collection' | 'directory' | 'file';
  readonly year_start: number | null;
  readonly year_end: number | null;
}

export interface PartnerLinkEntry {
  readonly title: string;
  readonly url: string;
  readonly source: 'migenweb' | 'ocphs' | 'milford';
  readonly excerpt: string | null;
}

export function validateFourDigitYear(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected 4-digit YYYY).`);
  }
  const yearNum = Number.parseInt(trimmed, 10);
  if (yearNum < 1700 || yearNum > 2100) {
    throw new CliValidationError(`Invalid ${flag} year '${raw}' (expected 1700..2100).`);
  }
  return trimmed;
}

export function validateSoundex(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim().toUpperCase();
  if (!/^[A-Z]\d{3}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid --soundex '${raw}' (expected format like M626).`);
  }
  return trimmed;
}

export function resolveWmgsRecordType(raw: string | undefined): WmgsRecordType | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const lowered = raw.trim().toLowerCase();
  const matched = WMGS_RECORD_TYPES.find((code) => code.toLowerCase() === lowered);
  if (!matched) {
    throw new CliValidationError(
      `Invalid --type '${raw}'. Expected one of: ${WMGS_RECORD_TYPES.join(', ')}.`
    );
  }
  return matched;
}

export function buildWmgsNewspapersFormBody(params: {
  readonly surname?: string | undefined;
  readonly firstName?: string | undefined;
  readonly soundex?: string | undefined;
  readonly year?: string | undefined;
  readonly recordType?: WmgsRecordType | undefined;
  readonly match?: WmgsMatchMode | undefined;
  readonly limit: number;
  readonly skip?: number | undefined;
}): string {
  const match = params.match ?? 'bw';
  const pairs: [string, string][] = [
    ['-db', 'Newspapers'],
    ['-Lay', 'web'],
    ['-format', 'search_results.htm'],
    ['-error', 'search_error.htm'],
    ['-lop', 'AND'],
  ];
  if (params.soundex) {
    pairs.push(['-op', 'eq'], ['Soundex', params.soundex]);
  }
  if (params.surname) {
    pairs.push(['-op', match], ['Surname', params.surname]);
  }
  if (params.firstName) {
    pairs.push(['-op', match], ['FirstName', params.firstName]);
  }
  if (params.year) {
    pairs.push(['-op', 'eq'], ['Year', params.year]);
  }
  if (params.recordType) {
    pairs.push(['RecordTypeCode', params.recordType]);
  }
  pairs.push(['-max', String(params.limit)]);
  if (params.skip && params.skip > 0) {
    pairs.push(['-skip', String(params.skip)]);
  }
  pairs.push(['-find', 'Start Search']);
  return new URLSearchParams(pairs).toString();
}

export function buildWmgsMarriagesFormBody(params: {
  readonly surname?: string | undefined;
  readonly firstName?: string | undefined;
  readonly soundex?: string | undefined;
  readonly match?: WmgsMatchMode | undefined;
  readonly limit: number;
  readonly skip?: number | undefined;
}): string {
  const match = params.match ?? 'bw';
  const pairs: [string, string][] = [
    ['-db', 'Marriages'],
    ['-Lay', 'web'],
    ['-format', 'search_results.htm'],
    ['-error', 'search_error.htm'],
    ['-lop', 'AND'],
  ];
  if (params.soundex) {
    pairs.push(['-op', 'eq'], ['Soundex', params.soundex]);
  }
  if (params.surname) {
    pairs.push(['-op', match], ['Surname', params.surname]);
  }
  if (params.firstName) {
    pairs.push(['-op', match], ['FirstName', params.firstName]);
  }
  pairs.push(['-max', String(params.limit)]);
  if (params.skip && params.skip > 0) {
    pairs.push(['-skip', String(params.skip)]);
  }
  pairs.push(['-find', 'Start Search']);
  return new URLSearchParams(pairs).toString();
}

function cleanCellText(raw: string): string {
  return collapseWhitespace(raw.replace(/\u00a0/g, ' '));
}

function parseDisplayingCounts(text: string): {
  readonly total: number | null;
  readonly showingFrom: number | null;
  readonly showingTo: number | null;
} {
  const match = /Displaying\s+records\s+(\d+)\s+through\s+(\d+)\s+of\s+([\d,]+)\s+records?\s+found/i.exec(
    text
  );
  if (!match?.[1] || !match[2] || !match[3]) {
    return { total: null, showingFrom: null, showingTo: null };
  }
  return {
    showingFrom: Number.parseInt(match[1], 10),
    showingTo: Number.parseInt(match[2], 10),
    total: Number.parseInt(match[3].replace(/,/g, ''), 10),
  };
}

function extractNextSkip(html: string): number | null {
  const $ = loadHtml(html);
  let nextSkip: number | null = null;
  $('a[href*="-skip="]').each((_idx, el) => {
    const href = $(el).attr('href') ?? '';
    const m = /[?&]-skip=(\d+)/i.exec(href);
    if (m?.[1]) {
      const val = Number.parseInt(m[1], 10);
      if (Number.isInteger(val) && (nextSkip === null || val > nextSkip)) {
        nextSkip = val;
      }
    }
  });
  return nextSkip;
}

function isWmgsNoRecordsPage(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    (lower.includes('wmgs') || lower.includes('west michigan') || lower.includes('kent county')) &&
    (lower.includes('search error') ||
      lower.includes('no records found') ||
      lower.includes('0 records found') ||
      lower.includes('did not match any records'))
  );
}

function resolveSafeHref(rawHref: string, baseUrl: string, policy: UrlSecurityPolicy): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|mailto|tel|data):/i.test(trimmed)) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (
      resolved.protocol === 'http:' &&
      policy.allowedSchemes &&
      !policy.allowedSchemes.includes('http:') &&
      policy.allowedSchemes.includes('https:')
    ) {
      resolved.protocol = 'https:';
    }
    return assertSafeUrl(resolved.toString(), policy).toString();
  } catch {
    return null;
  }
}

export function parseWmgsNewspapersHtml(html: string, limit: number): WmgsNewspaperSearchResult {
  if (!html.trim()) {
    throw new RecordRuntimeError('WMGS Newspapers returned an empty response body.');
  }
  if (isWmgsNoRecordsPage(html)) {
    return { total: 0, showing_from: null, showing_to: null, next_skip: null, records: [] };
  }

  const $ = loadHtml(html);
  const fullText = collapseWhitespace($.root().text());
  const counts = parseDisplayingCounts(fullText);
  const nextSkip = extractNextSkip(html);
  const records: WmgsNewspaperRecord[] = [];

  $('table tr').each((_idx, trEl) => {
    if (records.length >= limit) {
      return;
    }
    const tds = $(trEl).children('td');
    if (tds.length < 6) {
      return;
    }
    const col0 = cleanCellText(tds.eq(0).text());
    const col1 = cleanCellText(tds.eq(1).text());
    if (!col1 || (col0.toLowerCase() === 'soundex' && col1.toLowerCase() === 'surname')) {
      return;
    }
    const firstName = cleanCellText(tds.eq(2).text()) || null;
    const publishedDate = cleanCellText(tds.eq(3).text()) || null;
    const recordType = cleanCellText(tds.eq(4).text()) || null;
    const page = cleanCellText(tds.eq(5).text()) || null;
    const extras = tds.length >= 8 ? cleanCellText(tds.eq(7).text()) || null : null;
    const rawDetailHref = tds.eq(1).find('a[href]').first().attr('href') ?? '';
    const detailUrl = resolveSafeHref(rawDetailHref, WMGS_NEWSPAPERS_URL, WMGS_URL_POLICY);

    records.push({
      soundex: col0 || null,
      surname: col1,
      first_name: firstName,
      published_date: publishedDate,
      record_type: recordType,
      page,
      extras,
      detail_url: detailUrl,
    });
  });

  if (records.length === 0 && counts.total === null && !/west\s+michigan\s+newspapers|wmgs/i.test(fullText)) {
    throw new RecordRuntimeError('WMGS Newspapers returned an unrecognized HTML response.');
  }

  return {
    total: counts.total ?? records.length,
    showing_from: counts.showingFrom,
    showing_to: counts.showingTo,
    next_skip: nextSkip,
    records,
  };
}

export function parseWmgsMarriagesHtml(html: string, limit: number): WmgsMarriageSearchResult {
  if (!html.trim()) {
    throw new RecordRuntimeError('WMGS Marriages returned an empty response body.');
  }
  if (isWmgsNoRecordsPage(html)) {
    return { total: 0, showing_from: null, showing_to: null, next_skip: null, records: [] };
  }

  const $ = loadHtml(html);
  const fullText = collapseWhitespace($.root().text());
  const counts = parseDisplayingCounts(fullText);
  const nextSkip = extractNextSkip(html);
  const records: WmgsMarriageRecord[] = [];

  $('table tr').each((_idx, trEl) => {
    if (records.length >= limit) {
      return;
    }
    const tds = $(trEl).children('td');
    if (tds.length < 7) {
      return;
    }
    const party1Surname = cleanCellText(tds.eq(0).text());
    const party1First = cleanCellText(tds.eq(1).text()) || null;
    const party2Surname = cleanCellText(tds.eq(2).text());
    const party2First = cleanCellText(tds.eq(3).text()) || null;
    const bookNumber = cleanCellText(tds.eq(4).text()) || null;
    const pageNumber = cleanCellText(tds.eq(5).text()) || null;
    const year = cleanCellText(tds.eq(6).text()) || null;

    if (
      !party1Surname ||
      (party1Surname.toLowerCase() === 'surname' && (party1First ?? '').toLowerCase() === 'first name')
    ) {
      return;
    }

    records.push({
      party1_surname: party1Surname,
      party1_first_name: party1First,
      party2_surname: party2Surname,
      party2_first_name: party2First,
      book_number: bookNumber,
      page_number: pageNumber,
      year,
    });
  });

  if (records.length === 0 && counts.total === null && !/kent\s+county\s+marriage|wmgs/i.test(fullText)) {
    throw new RecordRuntimeError('WMGS Marriages returned an unrecognized HTML response.');
  }

  return {
    total: counts.total ?? records.length,
    showing_from: counts.showingFrom,
    showing_to: counts.showingTo,
    next_skip: nextSkip,
    records,
  };
}

export function buildKdlArchiveUrl(subPath?: string): string {
  if (!subPath?.trim()) {
    return KDL_ARCHIVES_BASE;
  }
  const normalized = subPath.trim().replace(/^\/+/, '');
  if (normalized.includes('..') || normalized.includes('\\') || normalized.includes('://')) {
    throw new CliValidationError(`Invalid --path '${subPath}' (must be a safe relative KDL archive path).`);
  }
  const encodedPath = normalized
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const suffix = normalized.endsWith('/') || !encodedPath.includes('.') ? '/' : '';
  const url = `${KDL_ARCHIVES_BASE}${encodedPath}${suffix}`;
  return assertSafeUrl(url, KDL_URL_POLICY).toString();
}

function extractYearsFromText(text: string): { readonly start: number | null; readonly end: number | null } {
  const rangeMatch = /\b(1[89]\d{2}|20\d{2})\s*[-–—]\s*(1[89]\d{2}|20\d{2})\b/.exec(text);
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const a = Number.parseInt(rangeMatch[1], 10);
    const b = Number.parseInt(rangeMatch[2], 10);
    return a <= b ? { start: a, end: b } : { start: b, end: a };
  }
  const singleMatch = /\b(1[89]\d{2}|20\d{2})\b/.exec(text);
  if (singleMatch?.[1]) {
    const year = Number.parseInt(singleMatch[1], 10);
    return { start: year, end: year };
  }
  return { start: null, end: null };
}

export function parseKdlArchiveHtml(
  html: string,
  baseUrl: string,
  options: { readonly query?: string | undefined; readonly year?: number | undefined; readonly limit: number }
): readonly KdlArchiveEntry[] {
  if (!html.trim()) {
    throw new RecordRuntimeError('KDL Digital Archives returned an empty response body.');
  }
  const $ = loadHtml(html);
  const seen = new Set<string>();
  const queryLower = options.query?.trim().toLowerCase() ?? '';
  const entries: KdlArchiveEntry[] = [];

  $('a[href]').each((_idx, el) => {
    if (entries.length >= options.limit) {
      return;
    }
    const rawHref = $(el).attr('href')?.trim() ?? '';
    const title = collapseWhitespace($(el).text());
    if (
      !rawHref ||
      !title ||
      rawHref.startsWith('?') ||
      /^parent directory$/i.test(title) ||
      /^(?:skip to content|kdl archives|blog|kdl newspaper archives|wordpress)$/i.test(title)
    ) {
      return;
    }
    const resolved = resolveSafeHref(rawHref, baseUrl, KDL_URL_POLICY);
    if (!resolved || resolved === KDL_ARCHIVES_BASE || resolved === baseUrl || seen.has(resolved)) {
      return;
    }
    seen.add(resolved);

    const parsedUrl = new URL(resolved);
    const decodedPath = decodeURIComponent(parsedUrl.pathname);
    const isFile = /\.(?:pdf|tif|tiff|jpg|jpeg|png|txt|xml)$/i.test(decodedPath);
    const kind: KdlArchiveEntry['kind'] = isFile
      ? 'file'
      : baseUrl === KDL_ARCHIVES_BASE
        ? 'collection'
        : 'directory';
    const titleYears = extractYearsFromText(title);
    const years = titleYears.start !== null ? titleYears : extractYearsFromText(decodedPath);

    if (queryLower && !`${title} ${decodedPath}`.toLowerCase().includes(queryLower)) {
      return;
    }
    if (options.year !== undefined) {
      if (years.start === null || years.end === null) {
        return;
      }
      if (options.year < years.start || options.year > years.end) {
        return;
      }
    }

    entries.push({
      title,
      url: resolved,
      kind,
      year_start: years.start,
      year_end: years.end,
    });
  });

  return entries;
}

export function buildMiGenWebKentUrl(section: string): string {
  const key = section.trim().toLowerCase();
  const page = MIGENWEB_SECTIONS[key];
  if (!page) {
    throw new CliValidationError(
      `Invalid --section '${section}'. Expected one of: ${Object.keys(MIGENWEB_SECTIONS).join(', ')}.`
    );
  }
  return assertSafeUrl(`${MIGENWEB_KENT_BASE}${page}`, MIGENWEB_URL_POLICY).toString();
}

export function buildMiGenWebFreeFindUrl(query: string): string {
  const params = new URLSearchParams({
    si: '52028295',
    pid: 'r',
    n: '0',
    _charset_: 'UTF-8',
    bcd: '÷',
    query: query.trim(),
  });
  return `https://search.freefind.com/find.html?${params.toString()}`;
}

export function parseMiGenWebHtml(
  html: string,
  baseUrl: string,
  options: { readonly query?: string | undefined; readonly limit: number }
): readonly PartnerLinkEntry[] {
  if (!html.trim()) {
    throw new RecordRuntimeError('MIGenWeb Kent County returned an empty response body.');
  }
  const $ = loadHtml(html);
  const seen = new Set<string>();
  const queryLower = options.query?.trim().toLowerCase() ?? '';
  const results: PartnerLinkEntry[] = [];

  $('a[href]').each((_idx, el) => {
    if (results.length >= options.limit) {
      return;
    }
    const rawHref = $(el).attr('href')?.trim() ?? '';
    const title = collapseWhitespace($(el).text());
    if (!rawHref || !title || /^(?:home|index|sitemap|advanced)$/i.test(title)) {
      return;
    }
    const resolved = resolveSafeHref(rawHref, baseUrl, MIGENWEB_URL_POLICY);
    if (!resolved || resolved === baseUrl || seen.has(resolved)) {
      return;
    }
    seen.add(resolved);
    if (queryLower && !`${title} ${resolved}`.toLowerCase().includes(queryLower)) {
      return;
    }
    results.push({
      title,
      url: resolved,
      source: 'migenweb',
      excerpt: null,
    });
  });

  return results;
}

export function buildOcphsSearchUrl(query?: string): string {
  if (query?.trim()) {
    return assertSafeUrl(
      `${OCPHS_BASE}?${new URLSearchParams({ s: query.trim() }).toString()}`,
      OAKLAND_URL_POLICY
    ).toString();
  }
  return assertSafeUrl(`${OCPHS_BASE}genealogy/`, OAKLAND_URL_POLICY).toString();
}

export function parseOcphsHtml(
  html: string,
  baseUrl: string,
  options: { readonly query?: string | undefined; readonly limit: number }
): readonly PartnerLinkEntry[] {
  if (!html.trim()) {
    throw new RecordRuntimeError('OCPHS returned an empty response body.');
  }
  const $ = loadHtml(html);
  const seen = new Set<string>();
  const results: PartnerLinkEntry[] = [];

  $('article').each((_idx, articleEl) => {
    if (results.length >= options.limit) {
      return;
    }
    const article = $(articleEl);
    const headingLink = article.find('h1 a[href], h2 a[href], h3 a[href], h4 a[href]').first();
    const rawHref = headingLink.attr('href')?.trim() ?? '';
    const title = collapseWhitespace(headingLink.text());
    if (!rawHref || !title) {
      return;
    }
    const resolved = resolveSafeHref(rawHref, baseUrl, OAKLAND_URL_POLICY);
    if (!resolved || seen.has(resolved)) {
      return;
    }
    seen.add(resolved);
    const excerpt =
      collapseWhitespace(article.find('.entry-summary, .entry-content p, p').first().text()) || null;
    results.push({
      title,
      url: resolved,
      source: 'ocphs',
      excerpt: excerpt ? excerpt.slice(0, 220) : null,
    });
  });

  if (results.length > 0) {
    return results;
  }

  const queryLower = options.query?.trim().toLowerCase() ?? '';
  $('a[href]').each((_idx, el) => {
    if (results.length >= options.limit) {
      return;
    }
    const rawHref = $(el).attr('href')?.trim() ?? '';
    const title = collapseWhitespace($(el).text());
    if (!rawHref || title.length < 3) {
      return;
    }
    const resolved = resolveSafeHref(rawHref, baseUrl, OAKLAND_URL_POLICY);
    if (!resolved || resolved === OCPHS_BASE || seen.has(resolved)) {
      return;
    }
    if (
      !queryLower &&
      !/geneal|news|cemet|oakhill|history|library|research|document|pontiac/i.test(`${title} ${resolved}`)
    ) {
      return;
    }
    if (queryLower && !`${title} ${resolved}`.toLowerCase().includes(queryLower)) {
      return;
    }
    seen.add(resolved);
    results.push({
      title,
      url: resolved,
      source: 'ocphs',
      excerpt: null,
    });
  });

  return results;
}

export function parseMilfordLibraryHtml(
  html: string,
  baseUrl: string,
  options: { readonly query?: string | undefined; readonly limit: number }
): readonly PartnerLinkEntry[] {
  if (!html.trim()) {
    throw new RecordRuntimeError('Milford Public Library returned an empty response body.');
  }
  const $ = loadHtml(html);
  const seen = new Set<string>();
  const queryLower = options.query?.trim().toLowerCase() ?? '';
  const results: PartnerLinkEntry[] = [];

  $('a[href]').each((_idx, el) => {
    if (results.length >= options.limit) {
      return;
    }
    const rawHref = $(el).attr('href')?.trim() ?? '';
    const title = collapseWhitespace($(el).text());
    if (!rawHref || title.length < 3) {
      return;
    }
    const resolved = resolveSafeHref(rawHref, baseUrl, OAKLAND_URL_POLICY);
    if (!resolved || resolved === MILFORD_LIBRARY_BASE || seen.has(resolved)) {
      return;
    }
    const pathOnly = new URL(resolved).pathname;
    if (
      !queryLower &&
      !/geneal|histor|local|research|database|archiv|news|about|faq/i.test(`${title} ${pathOnly}`)
    ) {
      return;
    }
    if (queryLower && !`${title} ${resolved}`.toLowerCase().includes(queryLower)) {
      return;
    }
    seen.add(resolved);
    results.push({
      title,
      url: resolved,
      source: 'milford',
      excerpt: null,
    });
  });

  return results;
}
