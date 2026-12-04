import { BrowserTimeoutError, type ChromiumLauncher } from '../../runtime/browser.js';
import { resolveCacheDir } from '../../runtime/cache.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import {
  encodeUrlPathPreservingSlashes,
  isPlainRecord,
  resolveEnvCacheTtlHours,
} from '../../runtime/primitives.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';

export const DEFAULT_CACHE_TTL_HOURS = 168;
export const DEFAULT_SEARCH_TIMEOUT_SEC = 45;
export const CACHE_SCHEMA = 1;

export const OAC_BASE = 'https://oac.cdlib.org';
export const CALISPHERE_BASE = 'https://calisphere.org';
export const PORTAL_BASE = 'https://archives.sos.ca.gov';
export const EXHIBITS_BASE = 'https://exhibits.sos.ca.gov';
export const MJC_BASE = 'https://mjclibrarydigitalcollections.org';
export const CDNC_BASE = 'https://cdnc.ucr.edu/cgi-bin/cdnc';
export const MINERVA_URL =
  'https://gencat.sos.ca.gov/webcat/request/DoMenuRequest' +
  '?SystemName=California+State+Archives&UserName=csa+public&Password=' +
  '&TemplateProcessID=6000_3355&bCachable=1&MenuName=Minerva+Online+Catalog';

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SEARCHABLE_SOURCES = ['oac', 'calisphere', 'portal', 'exhibits'] as const;
export type CaSearchableSource = (typeof SEARCHABLE_SOURCES)[number];

export const ALL_SOURCES = ['oac', 'calisphere', 'portal', 'exhibits', 'mjc', 'cdnc', 'minerva'] as const;
export type CaSource = (typeof ALL_SOURCES)[number];

export const MJC_COLLECTIONS = ['all', 'yearbooks', 'collegian', 'pirates-log', 'focus'] as const;
export type MjcCollection = (typeof MJC_COLLECTIONS)[number];

export const MJC_COLLECTION_IDS: Readonly<Record<Exclude<MjcCollection, 'all'>, string>> = {
  yearbooks: '1',
  collegian: '16',
  'pirates-log': '17',
  focus: '15',
};

export interface MjcSearchResultItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly publication?: string | undefined;
  readonly date?: string | undefined;
  readonly file_url?: string | undefined;
  readonly thumbnail_url?: string | undefined;
  readonly description?: string | undefined;
}

export interface MjcSearchResult {
  readonly source: 'mjc';
  readonly query: string;
  readonly collection: MjcCollection;
  readonly page: number;
  readonly url: string;
  readonly total: number | null;
  readonly results: readonly MjcSearchResultItem[];
}

export interface CaSearchResultItem {
  readonly id?: string | undefined;
  readonly title: string;
  readonly url: string;
  readonly kind?: string;
  readonly type?: string;
}

export interface CaSourceEntry {
  readonly source: CaSearchableSource;
  readonly url: string;
  readonly total: number | null;
  readonly results: readonly CaSearchResultItem[];
  readonly timed_out?: boolean;
  readonly error?: string;
}

export interface CaArchivesOverrides {
  readonly launcher?: ChromiumLauncher;
  readonly closeTimeoutMs?: number | undefined;
  readonly killGraceMs?: number | undefined;
}

export interface CaSourceOutput extends CaSourceEntry {
  readonly cache_hit: boolean;
}

export interface CaPortalItem {
  readonly source: 'portal';
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

export interface CaExhibitsItem {
  readonly source: 'exhibits';
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly description: string;
  readonly url: string;
}

export interface RawBrowserLink {
  readonly href?: string;
  readonly text?: string;
}

export function isTimeoutFailure(err: unknown): boolean {
  if (err instanceof BrowserTimeoutError) {
    return true;
  }
  if (err instanceof Error) {
    return err.name === 'TimeoutError' || /timed?\s*out/i.test(err.message);
  }
  return false;
}

export function isNavigationContextDestroyed(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /execution context was destroyed|most likely because of a navigation/i.test(message);
}

export function oacUrl(query: string): string {
  return `${OAC_BASE}/search?q=${encodeUrlPathPreservingSlashes(query)}`;
}

export function calisphereUrl(query: string): string {
  return `${CALISPHERE_BASE}/search/?q=${encodeUrlPathPreservingSlashes(query)}`;
}

export function portalUrl(query: string): string {
  return `${PORTAL_BASE}/Items?SearchText=${encodeUrlPathPreservingSlashes(query)}`;
}

export function exhibitsUrl(query: string, limit = 10): string {
  return `${EXHIBITS_BASE}/api/items?search=${encodeUrlPathPreservingSlashes(query)}&per_page=${encodeUrlPathPreservingSlashes(String(limit))}`;
}

export function mjcUrl(
  query: string,
  options: { readonly collection?: MjcCollection | undefined; readonly page?: number | undefined } = {}
): string {
  const params = new URLSearchParams();
  const trimmed = query.trim();
  if (trimmed) {
    params.set('search', trimmed);
  }
  const collection = options.collection ?? 'all';
  if (collection !== 'all') {
    params.set('collection', MJC_COLLECTION_IDS[collection]);
  }
  if (options.page !== undefined && options.page > 1) {
    params.set('page', String(Math.trunc(options.page)));
  }
  const qs = params.toString();
  return qs ? `${MJC_BASE}/items/browse?${qs}` : `${MJC_BASE}/items/browse`;
}

export function cdncUrl(query: string): string {
  return `${CDNC_BASE}?a=q&r=1&results=1&txq=${encodeUrlPathPreservingSlashes(query)}&e=-------en--20--1--txt-txIN-------`;
}

export function buildUrl(source: CaSource, query: string, limit = 10): string {
  switch (source) {
    case 'oac':
      return oacUrl(query);
    case 'calisphere':
      return calisphereUrl(query);
    case 'portal':
      return portalUrl(query);
    case 'exhibits':
      return exhibitsUrl(query, limit);
    case 'mjc':
      return mjcUrl(query);
    case 'cdnc':
      return cdncUrl(query);
    case 'minerva':
      return MINERVA_URL;
  }
}

export function parsePortalSearchHtml(html: string, url: string, limit = 10): CaSourceEntry {
  const totalMatch = /Search Results \d+ to \d+ of (\d+)/.exec(html);
  const total = totalMatch ? Number.parseInt(totalMatch[1] ?? '', 10) : null;

  const $ = loadHtml(html);
  const seenIds = new Set<string>();
  const results: CaSearchResultItem[] = [];

  $('a[href]').each((_idx, el) => {
    const href = $(el).attr('href') ?? '';
    const match = /^\/Items\/Details\/(\d+)$/.exec(href);
    if (!match) {
      return;
    }
    const itemId = match[1];
    const title = collapseWhitespace($(el).text());
    if (!title || itemId === undefined || seenIds.has(itemId)) {
      return;
    }
    seenIds.add(itemId);
    results.push({
      id: itemId,
      title,
      url: `${PORTAL_BASE}${href}`,
    });
  });

  return {
    source: 'portal',
    url,
    total,
    results: results.slice(0, limit),
  };
}

export function parsePortalItemHtml(html: string, portalId: string, url: string): CaPortalItem {
  const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
  const rawTitle = titleMatch ? (titleMatch[1] ?? '').trim() : '(no title)';
  const title = rawTitle.replace(' | California Archives Search', '');
  return {
    source: 'portal',
    id: portalId,
    title,
    url,
  };
}

function classifyMjcPublication(title: string, fileUrl?: string): string | undefined {
  const combined = `${title} ${fileUrl ?? ''}`.toLowerCase();
  if (combined.includes('buccaneer') || combined.includes('yearbook')) {
    return 'The Buccaneer (Yearbook)';
  }
  if (combined.includes('collegian')) {
    return 'The Collegian (Newspaper)';
  }
  if (combined.includes('pirateslog') || /pirate'?s?\s*log/.test(combined)) {
    return "Pirate's Log (Newspaper)";
  }
  if (combined.includes('focus')) {
    return 'Focus (Newspaper)';
  }
  return undefined;
}

function extractMjcDate(title: string): string | undefined {
  const iso = /\b((?:19|20)\d{2}-\d{2}-\d{2})\b/.exec(title);
  if (iso?.[1]) {
    return iso[1];
  }
  const year = /\b((?:19|20)\d{2})\b/.exec(title);
  return year?.[1];
}

function normalizeMjcAssetUrl(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed, MJC_BASE);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname.toLowerCase() === 'mjclibrarydigitalcollections.org'
    ) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function parseMjcSearchHtml(
  html: string,
  options: {
    readonly query: string;
    readonly collection: MjcCollection;
    readonly page: number;
    readonly url: string;
    readonly limit?: number | undefined;
  }
): MjcSearchResult {
  const limit = Math.max(0, options.limit ?? 10);
  const totalMatch = /(?:Browse Items|Search)\s*\((\d+)\s+total\)/i.exec(html);
  const total = totalMatch ? Number.parseInt(totalMatch[1] ?? '', 10) : null;

  const $ = loadHtml(html);
  const seenIds = new Set<string>();
  const results: MjcSearchResultItem[] = [];

  const pushItem = (
    itemId: string,
    title: string,
    fileUrl: string | undefined,
    thumbnailUrl: string | undefined,
    description: string | undefined
  ): void => {
    if (!title || seenIds.has(itemId)) {
      return;
    }
    seenIds.add(itemId);
    const publication = classifyMjcPublication(title, fileUrl);
    const date = extractMjcDate(title);
    results.push({
      id: itemId,
      title,
      url: `${MJC_BASE}/items/show/${itemId}`,
      ...(publication ? { publication } : {}),
      ...(date ? { date } : {}),
      ...(fileUrl ? { file_url: fileUrl } : {}),
      ...(thumbnailUrl ? { thumbnail_url: thumbnailUrl } : {}),
      ...(description ? { description } : {}),
    });
  };

  $('.item.hentry').each((_idx, el) => {
    const link = $(el).find('h2 a[href*="/items/show/"], a.permalink[href*="/items/show/"]').first();
    const href = link.attr('href') ?? '';
    const match = /\/items\/show\/(\d+)/.exec(href);
    if (!match?.[1]) {
      return;
    }
    const title = collapseWhitespace(link.text());
    const img = $(el).find('img').first();
    const thumbnailUrl = normalizeMjcAssetUrl(img.attr('src'));
    const fileUrl = normalizeMjcAssetUrl(img.attr('title') ?? img.attr('alt'));
    const descText = collapseWhitespace($(el).find('.item-description').first().text());
    pushItem(match[1], title, fileUrl, thumbnailUrl, descText || undefined);
  });

  if (results.length === 0) {
    $('a[href*="/items/show/"]').each((_idx, el) => {
      const href = $(el).attr('href') ?? '';
      const match = /\/items\/show\/(\d+)/.exec(href);
      if (!match?.[1]) {
        return;
      }
      const title = collapseWhitespace($(el).text());
      pushItem(match[1], title, undefined, undefined, undefined);
    });
  }

  return {
    source: 'mjc',
    query: options.query,
    collection: options.collection,
    page: options.page,
    url: options.url,
    total,
    results: results.slice(0, limit),
  };
}

export function isMjcSearchResult(value: unknown): value is MjcSearchResult {
  return (
    isPlainRecord(value) &&
    value['source'] === 'mjc' &&
    typeof value['url'] === 'string' &&
    Array.isArray(value['results'])
  );
}

export function isMjcResultCacheable(entry: MjcSearchResult): boolean {
  return entry.results.length > 0 || entry.total !== null;
}

export function formatMjcText(entry: MjcSearchResult & { readonly cache_hit: boolean }): string[] {
  const lines: string[] = [];
  const shown = entry.results.length;
  let header = `MJC Digital Collections [${entry.collection}]`;
  if (entry.total !== null) {
    header += shown !== entry.total ? ` (${entry.total} total, showing ${shown})` : ` (${entry.total} total)`;
  } else {
    header += ` (showing ${shown})`;
  }
  if (entry.cache_hit) {
    header += ' [cache]';
  }
  lines.push(header);
  lines.push(`  ${entry.url}`);
  if (entry.results.length === 0) {
    lines.push('  No results.');
    return lines;
  }
  entry.results.forEach((item, idx) => {
    const meta = [item.publication, item.date].filter(Boolean).join(' | ');
    lines.push(`  ${idx + 1}. ${item.title}${meta ? ` [${meta}]` : ''}`);
    lines.push(`     ${item.url}`);
    if (item.file_url) {
      lines.push(`     PDF: ${item.file_url}`);
    }
  });
  return lines;
}

export function extractOmekaTitle(item: Record<string, unknown>): string {
  if (typeof item['o:title'] === 'string' && item['o:title'].length > 0) {
    return item['o:title'];
  }
  const vals = item['dcterms:title'];
  if (Array.isArray(vals) && vals.length > 0 && isPlainRecord(vals[0])) {
    const val = vals[0]['@value'];
    if (typeof val === 'string' && val.length > 0) {
      return val;
    }
  }
  return '(untitled)';
}

export function extractOmekaTypes(item: Record<string, unknown>): string {
  const raw = item['@type'];
  if (!Array.isArray(raw)) {
    return '';
  }
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry !== 'o:Item').join(', ');
}

export function parseExhibitsSearchPayload(
  rawJson: string,
  url: string,
  totalHeader: string | null
): CaSourceEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid JSON from ${url}: ${message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new RecordRuntimeError(`Unexpected JSON response from ${url}`);
  }
  const parsedHdr = totalHeader ? Number.parseInt(totalHeader, 10) : Number.NaN;
  const total = Number.isInteger(parsedHdr) ? parsedHdr : parsed.length;

  const results: CaSearchResultItem[] = [];
  for (const rawItem of parsed) {
    if (!isPlainRecord(rawItem)) {
      continue;
    }
    const itemId = String(rawItem['o:id'] ?? '');
    results.push({
      id: itemId,
      title: extractOmekaTitle(rawItem),
      type: extractOmekaTypes(rawItem),
      url: `${EXHIBITS_BASE}/s/exhibits/item/${itemId}`,
    });
  }
  return {
    source: 'exhibits',
    url,
    total,
    results,
  };
}

export function parseExhibitsItemPayload(rawJson: string, exhibitsId: string, url: string): CaExhibitsItem {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid JSON from ${url}: ${message}`);
  }
  if (!isPlainRecord(parsed)) {
    throw new RecordRuntimeError(`Unexpected JSON response from ${url}`);
  }
  let desc = '';
  const descVals = parsed['dcterms:description'];
  if (Array.isArray(descVals)) {
    for (const val of descVals) {
      if (isPlainRecord(val) && typeof val['@value'] === 'string' && val['@value'].length > 0) {
        desc = val['@value'];
        break;
      }
    }
  }
  return {
    source: 'exhibits',
    id: exhibitsId,
    title: extractOmekaTitle(parsed),
    type: extractOmekaTypes(parsed),
    description: desc.slice(0, 500),
    url: `${EXHIBITS_BASE}/s/exhibits/item/${exhibitsId}`,
  };
}

export function dedupeOacLinks(
  links: readonly RawBrowserLink[],
  base: string,
  limit: number
): CaSearchResultItem[] {
  const seen = new Set<string>();
  const results: CaSearchResultItem[] = [];
  for (const link of links) {
    const href = typeof link.href === 'string' ? link.href : '';
    const text = typeof link.text === 'string' ? link.text.trim() : '';
    if (!href || !text || seen.has(href)) {
      continue;
    }
    seen.add(href);
    const kind = href.includes('_aspace_') ? 'component' : 'collection';
    results.push({ title: text, url: `${base}${href}`, kind });
    if (results.length >= limit) {
      break;
    }
  }
  return results;
}

export function dedupeCalisphereLinks(
  links: readonly RawBrowserLink[],
  base: string,
  limit: number
): CaSearchResultItem[] {
  const seen = new Set<string>();
  const results: CaSearchResultItem[] = [];
  for (const link of links) {
    const href = typeof link.href === 'string' ? link.href : '';
    const title = typeof link.text === 'string' ? link.text.trim() : '';
    if (!href.startsWith('/item/') || !title) {
      continue;
    }
    const fullUrl = `${base}${href}`;
    if (seen.has(fullUrl)) {
      continue;
    }
    seen.add(fullUrl);
    results.push({ title, url: fullUrl });
    if (results.length >= limit) {
      break;
    }
  }
  return results;
}

export function makeTimedOutEntry(source: CaSearchableSource, url: string, message: string): CaSourceEntry {
  return {
    source,
    url,
    total: null,
    results: [],
    timed_out: true,
    error: message,
  };
}

export function isSourceCacheable(entry: CaSourceEntry): boolean {
  return !entry.timed_out && !entry.error && (entry.results.length > 0 || entry.total !== null);
}

export function isCaSourceEntry(value: unknown): value is CaSourceEntry {
  return (
    isPlainRecord(value) &&
    typeof value['source'] === 'string' &&
    typeof value['url'] === 'string' &&
    Array.isArray(value['results'])
  );
}

export function isCaPortalItem(value: unknown): value is CaPortalItem {
  return (
    isPlainRecord(value) &&
    value['source'] === 'portal' &&
    typeof value['id'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['url'] === 'string'
  );
}

export function isCaExhibitsItem(value: unknown): value is CaExhibitsItem {
  return (
    isPlainRecord(value) &&
    value['source'] === 'exhibits' &&
    typeof value['id'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['url'] === 'string'
  );
}

export function getCacheDir(ctx: RecordCommandContext): string {
  return resolveCacheDir({
    env: ctx.env,
    envVars: ['KINLOOM_CA_ARCHIVES_CACHE_DIR'],
    defaultSubdir: 'kinloom-ca-archives',
  });
}

export function resolveTtl(cliTtl: number | undefined, ctx: RecordCommandContext): number {
  return resolveEnvCacheTtlHours(
    cliTtl,
    ctx.env,
    'KINLOOM_CA_ARCHIVES_CACHE_TTL_HOURS',
    DEFAULT_CACHE_TTL_HOURS
  );
}

export function formatSourceText(entry: CaSourceOutput): string[] {
  const lines: string[] = [];
  const total = entry.total;
  const shown = entry.results.length;
  let header: string = entry.source;
  if (total !== null) {
    header += ` (${total} total`;
    if (shown !== total) {
      header += `, showing ${shown})`;
    } else {
      header += ')';
    }
  } else {
    header += ` (showing ${shown})`;
  }
  if (entry.cache_hit) {
    header += ' [cache]';
  }
  lines.push(header);
  lines.push(`  ${entry.url}`);
  if (entry.error) {
    lines.push(entry.timed_out ? `  Timed out: ${entry.error}` : `  Error: ${entry.error}`);
    return lines;
  }
  if (entry.results.length === 0) {
    lines.push('  No results.');
  }
  entry.results.forEach((result, idx) => {
    let line = `  ${idx + 1}. ${result.title}`;
    if (result.kind) {
      line += ` [${result.kind}]`;
    }
    if (result.type) {
      line += ` (${result.type})`;
    }
    lines.push(line);
    lines.push(`     ${result.url}`);
  });
  return lines;
}
