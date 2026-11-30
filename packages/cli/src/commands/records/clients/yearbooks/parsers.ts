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
  const cityNeedle = filters.city?.trim().toLowerCase() ?? '';
  const schoolNeedle = filters.school?.trim().toLowerCase() ?? '';
  if (!cityNeedle && !schoolNeedle) {
    return [...entries];
  }

  return entries.filter((entry) => {
    const haystack = [entry.label, entry.city, entry.context, entry.section, entry.url]
      .filter((part): part is string => Boolean(part))
      .join(' ')
      .toLowerCase();
    if (cityNeedle && !haystack.includes(cityNeedle)) {
      return false;
    }
    if (schoolNeedle && !haystack.includes(schoolNeedle)) {
      return false;
    }
    return true;
  });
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
    const date = stringifyField(rawDoc['date']);
    const rawYear = stringifyField(rawDoc['year']);
    const extractedYear = extractFourDigitYear(rawYear) ?? extractFourDigitYear(date);
    const year = extractedYear !== undefined ? String(extractedYear) : rawYear || date;

    hits.push({
      source: 'internet-archive',
      id,
      title,
      creator,
      year,
      date,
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
    const rawYear = stringifyField(fields['year']) || stringifyField(fields['date']);
    const extracted = extractFourDigitYear(rawYear);
    const year = extracted !== undefined ? String(extracted) : rawYear;

    const highlight = isPlainRecord(rawHit['highlight']) ? rawHit['highlight'] : {};
    const snippets = Array.isArray(highlight['text']) ? highlight['text'] : [];
    const firstSnippet =
      snippets.length > 0 && typeof snippets[0] === 'string' ? cleanOcrSnippet(snippets[0]) : '';

    hits.push({
      identifier,
      title,
      year,
      snippet: firstSnippet,
      url: `${IA_BASE}/details/${encodeURIComponent(identifier)}`,
      lookup_hint: `kinloom ia lookup ${identifier} --leaf 0`,
      page_hint: `kinloom ia page ${identifier} --leaf 0 --scale 2 --out ./yearbook-page.jpg`,
    });
  }

  return {
    total,
    query: meta.query,
    metadata_filter: meta.metadataFilter,
    page: meta.page,
    rows: meta.rows,
    hits,
  };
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
