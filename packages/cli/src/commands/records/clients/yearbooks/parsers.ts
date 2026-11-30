import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { RecordRuntimeError } from '../../runtime/types.js';
import { classifyArchiveHost, extractFourDigitYear, findJurisdiction } from './domain.js';
import {
  ANCESTOR_HUNT_BASE,
  type DirectoryEntry,
  type DirectoryStateIndexEntry,
  IA_BASE,
  type IaFulltextPayload,
  type IaSearchPagePayload,
  type TexasYearbookPagePayload,
  type YearbookFulltextHit,
  type YearbookJurisdiction,
  type YearbookSearchHit,
} from './types.js';

const SKIP_LINK_LABELS = new Set([
  'here',
  'click here',
  'read more',
  'top',
  'back to top',
  'privacy policy',
  'terms of use',
  'contact',
  'home',
  'about',
  'subscribe',
  'share',
  'tweet',
  'pin',
]);

const SKIP_HOSTS = new Set([
  'theancestorhunt.com',
  'www.theancestorhunt.com',
  'facebook.com',
  'www.facebook.com',
  'twitter.com',
  'x.com',
  'pinterest.com',
  'www.pinterest.com',
  'linkedin.com',
  'www.linkedin.com',
  'instagram.com',
  'www.instagram.com',
  'youtube.com',
  'www.youtube.com',
]);

const INTRO_ARTICLE_DOMAINS = ['legacyfamilytree.com', 'recordclick.com', 'genealogybank.com'] as const;

const INTRO_ARTICLE_TITLES = new Set([
  'using yearbooks for genealogical research',
  'a genealogy education is in school yearbooks',
  'genealogy 101: school yearbooks',
]);

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWordPhrase(text: string, needle: string): boolean {
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`, 'iu');
  return pattern.test(text);
}

function hostMatchesDomain(hostname: string, domains: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  return domains.some((domain) => lower === domain || lower.endsWith(`.${domain}`));
}

function isIntroGenealogyArticle(
  resolved: URL,
  label: string,
  section: string | undefined,
  city: string | undefined
): boolean {
  if (hostMatchesDomain(resolved.hostname, INTRO_ARTICLE_DOMAINS)) {
    return true;
  }
  if (INTRO_ARTICLE_TITLES.has(label.toLowerCase())) {
    return true;
  }
  return !section && !city && /\bgenealog(y|ical)\b/i.test(label);
}

function resolveAbsoluteHttpUrl(rawHref: string, baseUrl: string): URL | undefined {
  const trimmed = rawHref.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('javascript:')
  ) {
    return undefined;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return undefined;
    }
    return resolved;
  } catch {
    return undefined;
  }
}

function inferCityFromContext(label: string, context: string | undefined): string | undefined {
  if (!context || context === label) {
    return undefined;
  }
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefixRe = new RegExp(`^([^–—:\\-|]{2,60}?)\\s*[–—:\\-|]+\\s*${escaped}`, 'i');
  const prefixMatch = prefixRe.exec(context);
  if (prefixMatch?.[1]) {
    const candidate = collapseWhitespace(prefixMatch[1]);
    if (candidate && candidate.length <= 50 && !/^https?:/i.test(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function parseAncestorHuntStateHtml(html: string, baseUrl = ANCESTOR_HUNT_BASE): DirectoryEntry[] {
  const $ = loadHtml(html);
  const articleScope = $('article, .entry-content, .post-content, main').first();
  const root = articleScope.length > 0 ? articleScope.clone() : $('body').clone();
  root.find('nav, header, footer, aside, script, style, .sidebar, .widget, .comments, .sharedaddy').remove();

  const entries: DirectoryEntry[] = [];
  const seenUrls = new Set<string>();
  let currentSection: string | undefined;

  root.find('h2, h3, h4, a[href]').each((_idx, el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const heading = collapseWhitespace($(el).text());
      if (heading && heading.length <= 120) {
        currentSection = heading;
      }
      return;
    }

    const resolved = resolveAbsoluteHttpUrl($(el).attr('href') ?? '', baseUrl);
    if (!resolved) {
      return;
    }
    if (SKIP_HOSTS.has(resolved.hostname.toLowerCase())) {
      return;
    }
    const resolvedUrl = resolved.toString();

    const label = collapseWhitespace($(el).text());
    if (!label || label.length < 2 || SKIP_LINK_LABELS.has(label.toLowerCase())) {
      return;
    }

    if (seenUrls.has(resolvedUrl)) {
      return;
    }
    seenUrls.add(resolvedUrl);

    const parentBlock = $(el).closest('li, p, td');
    const rawContext = parentBlock.length > 0 ? collapseWhitespace(parentBlock.text()) : '';
    const context = rawContext && rawContext.length <= 260 && rawContext !== label ? rawContext : undefined;
    const city = inferCityFromContext(label, context);

    if (isIntroGenealogyArticle(resolved, label, currentSection, city)) {
      return;
    }

    entries.push({
      label,
      url: resolvedUrl,
      archive: classifyArchiveHost(resolvedUrl),
      ...(city ? { city } : {}),
      ...(currentSection ? { section: currentSection } : {}),
      ...(context ? { context } : {}),
    });
  });

  return entries;
}

const STATE_SLUG_FROM_URL_RE = /\/blog\/free-([a-z-]+)-high-school-and-college-yearbooks-online\/?$/i;

export function parseAncestorHuntIndexHtml(
  html: string,
  baseUrl = ANCESTOR_HUNT_BASE
): DirectoryStateIndexEntry[] {
  const $ = loadHtml(html);
  const scope = $('article, .entry-content, main').first();
  const root = scope.length > 0 ? scope.clone() : $('body').clone();
  root.find('nav, header, footer, aside, script, style').remove();

  const states: DirectoryStateIndexEntry[] = [];
  const seenUrls = new Set<string>();

  root.find('a[href]').each((_idx, el) => {
    const resolved = resolveAbsoluteHttpUrl($(el).attr('href') ?? '', baseUrl);
    if (!resolved) {
      return;
    }
    const resolvedUrl = resolved.toString();
    if (!/yearbooks-online/i.test(resolvedUrl) && !/free-[a-z-]+-.*yearbook/i.test(resolvedUrl)) {
      return;
    }
    if (seenUrls.has(resolvedUrl)) {
      return;
    }
    const label = collapseWhitespace($(el).text());
    if (!label) {
      return;
    }
    seenUrls.add(resolvedUrl);

    const slugMatch = STATE_SLUG_FROM_URL_RE.exec(resolved.pathname);
    const matched = (slugMatch?.[1] ? findJurisdiction(slugMatch[1]) : undefined) ?? findJurisdiction(label);

    states.push({
      label,
      url: resolvedUrl,
      ...(matched ? { state_code: matched.code } : {}),
    });
  });

  return states;
}

export function filterDirectoryEntries(
  entries: readonly DirectoryEntry[],
  filters: {
    readonly city?: string | undefined;
    readonly school?: string | undefined;
  }
): DirectoryEntry[] {
  const cityNeedle = filters.city?.trim() ?? '';
  const schoolNeedle = filters.school?.trim().toLowerCase() ?? '';
  if (!cityNeedle && !schoolNeedle) {
    return [...entries];
  }

  return entries.filter((entry) => {
    if (cityNeedle) {
      const citySource = entry.city?.trim() ? entry.city : entry.context;
      if (!citySource || !matchesWordPhrase(citySource, cityNeedle)) {
        return false;
      }
    }
    if (schoolNeedle) {
      const schoolHaystack = [entry.label, entry.section]
        .filter((part): part is string => Boolean(part))
        .join(' ')
        .toLowerCase();
      if (!schoolHaystack.includes(schoolNeedle)) {
        return false;
      }
    }
    return true;
  });
}

export interface ParsedYearbookLocation {
  readonly city: string;
  readonly state: string;
  readonly location: string;
}

const IN_CITY_CODE_RE = /\bin\s+([A-Z][A-Za-z.'-]*(?:\s+[A-Za-z.'-]+){0,4}),\s*([A-Z]{2})(?=[.,;)\s]|$)/g;
const IN_CITY_STATE_NAME_RE =
  /\bin\s+([A-Z][A-Za-z.'-]*(?:\s+[A-Za-z.'-]+){0,4}),\s*([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})(?=[.,;)\s]|$)/g;
const PAREN_CITY_STATE_RE =
  /\(([A-Z][A-Za-z.'-]*(?:\s+[A-Za-z.'-]+){0,4}),\s*([A-Z]{2}|[A-Za-z][A-Za-z .]{2,25})\)/g;

export function parseYearbookLocation(input: {
  readonly description?: string | undefined;
  readonly creator?: string | undefined;
}): ParsedYearbookLocation | undefined {
  const description = input.description?.trim() ?? '';
  if (description) {
    for (const match of description.matchAll(IN_CITY_CODE_RE)) {
      const city = collapseWhitespace(match[1] ?? '');
      const jurisdiction = findJurisdiction(match[2] ?? '');
      if (city && jurisdiction) {
        return { city, state: jurisdiction.code, location: `${city}, ${jurisdiction.code}` };
      }
    }
    for (const match of description.matchAll(IN_CITY_STATE_NAME_RE)) {
      const city = collapseWhitespace(match[1] ?? '');
      const jurisdiction = findJurisdiction(match[2] ?? '');
      if (city && jurisdiction) {
        return { city, state: jurisdiction.code, location: `${city}, ${jurisdiction.code}` };
      }
    }
  }
  const creator = input.creator?.trim() ?? '';
  if (creator) {
    for (const match of creator.matchAll(PAREN_CITY_STATE_RE)) {
      const city = collapseWhitespace(match[1] ?? '');
      const rawState = (match[2] ?? '').replaceAll('.', '').trim();
      const jurisdiction = findJurisdiction(rawState);
      if (city && jurisdiction) {
        return { city, state: jurisdiction.code, location: `${city}, ${jurisdiction.code}` };
      }
    }
  }
  return undefined;
}

const VOLUME_YEAR_MIN = 1850;
const VOLUME_YEAR_MAX = 2030;
const VOLUME_YEAR_SPAN_RE =
  /(?<!\d)(18[5-9]\d|19\d{2}|20[0-2]\d|2030)\s*[-–—]\s*(18[5-9]\d|19\d{2}|20[0-2]\d|2030)(?!\d)/g;
const VOLUME_YEAR_TOKEN_RE = /(?<!\d)(18[5-9]\d|19\d{2}|20[0-2]\d|2030)(?!\d)/g;
const CLASSMATES_PREFIX_RE = /^classmates-yearbook-\d+-/i;

function isVolumeYear(year: number): boolean {
  return year >= VOLUME_YEAR_MIN && year <= VOLUME_YEAR_MAX;
}

function extractVolumeYearFromTitle(title: string): number | undefined {
  if (!title.trim()) {
    return undefined;
  }
  const spanRanges: Array<{ start: number; end: number; academicEndYear?: number }> = [];
  for (const match of title.matchAll(VOLUME_YEAR_SPAN_RE)) {
    const startYear = Number.parseInt(match[1] ?? '', 10);
    const endYear = Number.parseInt(match[2] ?? '', 10);
    const idx = match.index ?? 0;
    const endIdx = idx + match[0].length;
    if (endYear - startYear === 1 && isVolumeYear(endYear)) {
      spanRanges.push({ start: idx, end: endIdx, academicEndYear: endYear });
    } else {
      spanRanges.push({ start: idx, end: endIdx });
    }
  }
  for (const span of spanRanges) {
    if (span.academicEndYear !== undefined) {
      return span.academicEndYear;
    }
  }
  for (const match of title.matchAll(VOLUME_YEAR_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (spanRanges.some((span) => idx >= span.start && idx < span.end)) {
      continue;
    }
    const year = Number.parseInt(match[1] ?? '', 10);
    if (isVolumeYear(year)) {
      return year;
    }
  }
  return undefined;
}

function extractVolumeYearFromIdentifier(identifier: string): number | undefined {
  const cleaned = identifier.trim().replace(CLASSMATES_PREFIX_RE, '');
  if (!cleaned) {
    return undefined;
  }
  const match = new RegExp(VOLUME_YEAR_TOKEN_RE.source).exec(cleaned);
  if (!match?.[1]) {
    return undefined;
  }
  const year = Number.parseInt(match[1], 10);
  return isVolumeYear(year) ? year : undefined;
}

export function resolveYearbookVolumeYear(input: {
  readonly title: string;
  readonly identifier: string;
  readonly rawYear: string;
  readonly rawDate: string;
}): string {
  const explicitYear =
    extractVolumeYearFromTitle(input.title) ??
    extractVolumeYearFromIdentifier(input.identifier) ??
    extractFourDigitYear(input.rawYear) ??
    extractFourDigitYear(input.rawDate);
  if (explicitYear !== undefined) {
    return String(explicitYear);
  }
  return input.rawYear || input.rawDate;
}

function stringifyField(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item).trim() : ''))
      .filter(Boolean)
      .join('; ');
  }
  return '';
}

export function parseIaSearchResponse(
  raw: unknown,
  meta: { readonly query: string; readonly page: number; readonly rows: number }
): IaSearchPagePayload {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Internet Archive search returned unexpected JSON shape.');
  }
  const header = raw['responseHeader'];
  if (isPlainRecord(header) && header['status'] !== undefined && header['status'] !== 0) {
    throw new RecordRuntimeError(
      `Internet Archive search returned error status ${String(header['status'])}.`
    );
  }
  const response = raw['response'];
  if (!isPlainRecord(response)) {
    throw new RecordRuntimeError('Internet Archive search response missing response block.');
  }
  const numFound = typeof response['numFound'] === 'number' ? response['numFound'] : 0;
  const docs = Array.isArray(response['docs']) ? response['docs'] : [];

  const hits: YearbookSearchHit[] = [];
  for (const rawDoc of docs) {
    if (!isPlainRecord(rawDoc)) {
      continue;
    }
    const id = stringifyField(rawDoc['identifier']);
    if (!id) {
      continue;
    }
    const title = stringifyField(rawDoc['title']) || id;
    const creator = stringifyField(rawDoc['creator']);
    const description = stringifyField(rawDoc['description']);
    const date = stringifyField(rawDoc['date']);
    const rawYear = stringifyField(rawDoc['year']);
    const year = resolveYearbookVolumeYear({ title, identifier: id, rawYear, rawDate: date });
    const parsedLoc = parseYearbookLocation({ description, creator });

    hits.push({
      source: 'internet-archive',
      id,
      title,
      creator,
      year,
      date,
      ...(parsedLoc ? { location: parsedLoc.location, city: parsedLoc.city, state: parsedLoc.state } : {}),
      url: `${IA_BASE}/details/${encodeURIComponent(id)}`,
      followup_hint: `kinloom ia grep ${id} --pattern '<name>'`,
    });
  }

  return {
    total: numFound,
    query: meta.query,
    page: meta.page,
    rows: meta.rows,
    hits,
  };
}

function cleanOcrSnippet(raw: string, maxLen = 220): string {
  const cleaned = collapseWhitespace(raw.replaceAll('{{{', '').replaceAll('}}}', ''));
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen).trimEnd()} ...`;
}

export function parseIaFulltextResponse(
  raw: unknown,
  meta: {
    readonly query: string;
    readonly collection: string;
    readonly metadataFilter: string;
    readonly page: number;
    readonly rows: number;
  }
): IaFulltextPayload {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Internet Archive full-text search returned unexpected JSON shape.');
  }
  const response = raw['response'];
  if (!isPlainRecord(response)) {
    throw new RecordRuntimeError('Internet Archive full-text response missing response block.');
  }
  const body = isPlainRecord(response['body']) ? response['body'] : {};
  const hitsBlock = isPlainRecord(body['hits']) ? body['hits'] : {};
  const rawTotal = hitsBlock['total'];
  const total =
    typeof rawTotal === 'number'
      ? rawTotal
      : isPlainRecord(rawTotal) && typeof rawTotal['value'] === 'number'
        ? rawTotal['value']
        : 0;
  const rawHits = Array.isArray(hitsBlock['hits']) ? hitsBlock['hits'] : [];

  const hits: YearbookFulltextHit[] = [];
  for (const rawHit of rawHits) {
    if (!isPlainRecord(rawHit)) {
      continue;
    }
    const fields = isPlainRecord(rawHit['fields']) ? rawHit['fields'] : {};
    const identifier = stringifyField(fields['identifier']);
    if (!identifier) {
      continue;
    }
    const title = stringifyField(fields['title']) || identifier;
    const creator = stringifyField(fields['creator']);
    const description = stringifyField(fields['description']);
    const rawYear = stringifyField(fields['year']);
    const rawDate = stringifyField(fields['date']);
    const year = resolveYearbookVolumeYear({ title, identifier, rawYear, rawDate });
    const parsedLoc = parseYearbookLocation({ description, creator });

    const highlight = isPlainRecord(rawHit['highlight']) ? rawHit['highlight'] : {};
    const snippets = Array.isArray(highlight['text']) ? highlight['text'] : [];
    const firstSnippet =
      snippets.length > 0 && typeof snippets[0] === 'string' ? cleanOcrSnippet(snippets[0]) : '';

    hits.push({
      identifier,
      title,
      ...(creator ? { creator } : {}),
      year,
      ...(parsedLoc ? { location: parsedLoc.location, city: parsedLoc.city, state: parsedLoc.state } : {}),
      snippet: firstSnippet,
      url: `${IA_BASE}/details/${encodeURIComponent(identifier)}`,
      lookup_hint: `kinloom ia lookup ${identifier} --leaf 0`,
      page_hint: `kinloom ia page ${identifier} --leaf 0 --scale 2 --out ./yearbook-page.jpg`,
    });
  }

  return {
    total,
    query: meta.query,
    collection: meta.collection,
    metadata_filter: meta.metadataFilter,
    page: meta.page,
    rows: meta.rows,
    hits,
  };
}

export function filterFulltextHits(
  hits: readonly YearbookFulltextHit[],
  filters: {
    readonly school?: string | undefined;
    readonly city?: string | undefined;
    readonly state?: YearbookJurisdiction | undefined;
    readonly yearFrom?: number | undefined;
    readonly yearTo?: number | undefined;
  }
): YearbookFulltextHit[] {
  const schoolNeedle = filters.school?.trim().toLowerCase() ?? '';
  const cityNeedle = filters.city?.trim() ?? '';
  const state = filters.state;
  const { yearFrom, yearTo } = filters;

  if (!schoolNeedle && !cityNeedle && !state && yearFrom === undefined && yearTo === undefined) {
    return [...hits];
  }

  return hits.filter((hit) => {
    if (yearFrom !== undefined || yearTo !== undefined) {
      const hitYear = extractFourDigitYear(hit.year);
      if (hitYear === undefined) {
        return false;
      }
      if (yearFrom !== undefined && hitYear < yearFrom) {
        return false;
      }
      if (yearTo !== undefined && hitYear > yearTo) {
        return false;
      }
    }

    if (schoolNeedle) {
      const schoolHaystack = [hit.title, hit.creator, hit.identifier]
        .filter((part): part is string => Boolean(part))
        .join(' ')
        .toLowerCase();
      if (!schoolHaystack.includes(schoolNeedle)) {
        return false;
      }
    }

    if (cityNeedle) {
      if (hit.city) {
        if (!matchesWordPhrase(hit.city, cityNeedle)) {
          return false;
        }
      } else {
        const fallbackText = [hit.title, hit.creator, hit.snippet]
          .filter((part): part is string => Boolean(part))
          .join(' ');
        if (!matchesWordPhrase(fallbackText, cityNeedle)) {
          return false;
        }
      }
    }

    if (state) {
      if (hit.state) {
        if (hit.state !== state.code) {
          return false;
        }
      } else {
        const stateText = [hit.title, hit.creator, hit.snippet]
          .filter((part): part is string => Boolean(part))
          .join(' ');
        const matchesName = matchesWordPhrase(stateText, state.name);
        const matchesCode = new RegExp(`,\\s*${escapeRegExp(state.code)}\\b`).test(stateText);
        if (!matchesName && !matchesCode) {
          return false;
        }
      }
    }

    return true;
  });
}

export function isTexasYearbookRecord(entry: {
  readonly title: string;
  readonly type: string;
  readonly description: string;
}): boolean {
  const combined = `${entry.type} ${entry.title} ${entry.description}`.toLowerCase();
  return combined.includes('yearbook');
}

export function parseTexasOpenSearchResponse(
  raw: unknown,
  meta: {
    readonly query: string;
    readonly page: number;
    readonly yearFrom?: number | undefined;
    readonly yearTo?: number | undefined;
  }
): TexasYearbookPagePayload {
  if (!isPlainRecord(raw)) {
    throw new RecordRuntimeError('Portal to Texas History OpenSearch returned unexpected JSON shape.');
  }
  const feed = raw['feed'];
  if (!isPlainRecord(feed)) {
    throw new RecordRuntimeError('Portal to Texas History OpenSearch returned malformed feed.');
  }
  const rawTotal = feed['opensearch:totalResults'];
  const parsedTotal = Number.parseInt(String(rawTotal ?? '0'), 10);
  const total = Number.isInteger(parsedTotal) ? parsedTotal : 0;
  const rawEntries = Array.isArray(feed['entry']) ? feed['entry'] : feed['entry'] ? [feed['entry']] : [];

  const hits: YearbookSearchHit[] = [];
  for (const item of rawEntries) {
    if (!isPlainRecord(item)) {
      continue;
    }
    const id = stringifyField(item['id']);
    const title = stringifyField(item['title']);
    const creator = stringifyField(item['dc:creator']);
    const date = stringifyField(item['dc:date']);
    const description = stringifyField(item['dc:description']);
    const type = stringifyField(item['dc:type']);
    const url = stringifyField(item['link']);

    if (!isTexasYearbookRecord({ title, type, description })) {
      continue;
    }
    const extractedYear = extractFourDigitYear(date) ?? extractFourDigitYear(title);
    if (meta.yearFrom !== undefined || meta.yearTo !== undefined) {
      if (extractedYear === undefined) {
        continue;
      }
      if (meta.yearFrom !== undefined && extractedYear < meta.yearFrom) {
        continue;
      }
      if (meta.yearTo !== undefined && extractedYear > meta.yearTo) {
        continue;
      }
    }

    hits.push({
      source: 'portal-to-texas-history',
      id,
      title: title || id || '(no title)',
      creator,
      year: extractedYear !== undefined ? String(extractedYear) : date,
      date,
      url,
      ...(id ? { followup_hint: `kinloom texas-archives portal item ${id}` } : {}),
    });
  }

  return {
    total,
    query: meta.query,
    page: meta.page,
    hits,
  };
}
