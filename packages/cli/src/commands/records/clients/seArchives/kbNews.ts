import { CliValidationError } from '../../../../errors.js';
import {
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgsOrHelp,
} from '../../runtime/args.js';
import { cachedJsonCall } from '../../runtime/cache.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import { KB_NEWS_SPEC, renderKbNewsHelp } from './cliSpecs.js';
import {
  ALLOWED_KB_NEWS_HOSTS,
  EM_TAG_RE,
  getCacheDir,
  KB_NEWS_GRANULARITY_MAP,
  KB_NEWS_ORIGIN,
  KB_NEWS_SEARCH_URL,
  KB_NEWS_SORT_MAP,
  resolveTtlHours,
  validatePaging,
} from './domain.js';
import { requestWithRetry } from './transport.js';

export interface KbNewsNotice {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly page: string;
  readonly edition: string;
  readonly hits_on_page: string;
  readonly snippets: string[];
  readonly url: string;
  readonly thumbnail_url?: string;
  readonly access_allowed?: boolean;
}

export interface KbNewsSearchResult {
  readonly query: string;
  readonly from: string;
  readonly to: string;
  readonly granularity: 'part' | 'issue';
  readonly total: number;
  readonly offset: number;
  readonly search_url: string;
  readonly results: KbNewsNotice[];
  readonly verified: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HITS_COUNT_RE = /(?:hittades\s+på|av)\s+([\d\s\u00A0]+)\s*(?:tidningssidor|tidningsnummer|träffar|\.)/i;
const GENERIC_HITS_RE = /(\d[\d\s\u00A0]*)\s+(?:tidningssidor|tidningsnummer|träffar)/i;
const EDITION_FROM_ARIA_RE = /Edition:\s*(.+)$/i;

function cleanText(raw: string): string {
  return collapseWhitespace(raw.replaceAll('\u00A0', ' '));
}

function parseSwedishCount(raw: string): number {
  return Number.parseInt(raw.replace(/[\s\u00A0]+/g, ''), 10);
}

function validateIsoDate(value: string, flagName: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flagName} '${value}'; expected YYYY-MM-DD.`);
  }
  return trimmed;
}

function validateKbYear(year: number | undefined, flagName: string): number | undefined {
  if (year === undefined) {
    return undefined;
  }
  if (year < 1645 || year > 2100) {
    throw new CliValidationError(`Invalid ${flagName} ${year}; expected a year between 1645 and 2100.`);
  }
  return year;
}

export function buildKbNewsSearchUrl(options: {
  readonly query: string;
  readonly from?: string;
  readonly to?: string;
  readonly granularity?: 'part' | 'issue';
  readonly sort?: string;
  readonly offset?: number;
  readonly newspaperId?: string;
}): string {
  const url = new URL(KB_NEWS_SEARCH_URL);
  url.searchParams.set('q', options.query);
  if (options.from) {
    url.searchParams.set('from', options.from);
  }
  if (options.to) {
    url.searchParams.set('to', options.to);
  }
  url.searchParams.set('searchGranularity', options.granularity ?? 'part');
  if (options.sort) {
    url.searchParams.set('sort', options.sort);
  }
  if (options.offset !== undefined && options.offset > 0) {
    url.searchParams.set('offset', String(options.offset));
  }
  if (options.newspaperId) {
    const idUri = options.newspaperId.startsWith('https://')
      ? options.newspaperId
      : `https://libris.kb.se/${options.newspaperId}#it`;
    url.searchParams.set('isPartOf.@id', idUri);
  }
  return url.toString();
}

export function isKbNewsSearchResult(value: unknown): value is KbNewsSearchResult {
  return (
    isPlainRecord(value) &&
    typeof value['query'] === 'string' &&
    Array.isArray(value['results']) &&
    typeof value['search_url'] === 'string'
  );
}

export function parseKbNewsHtml(
  html: string,
  meta: {
    readonly query: string;
    readonly from: string;
    readonly to: string;
    readonly granularity: 'part' | 'issue';
    readonly offset: number;
    readonly searchUrl: string;
  }
): KbNewsSearchResult {
  const lower = html.toLowerCase();
  const looksLikeKb =
    lower.includes('svenska tidningar') ||
    lower.includes('tidningar.kb.se') ||
    lower.includes('search-hits-info') ||
    lower.includes('search-result-item') ||
    lower.includes('träfflista');
  if (!looksLikeKb) {
    throw new RecordRuntimeError(
      'KB Svenska tidningar returned unrecognized HTML instead of search results.'
    );
  }

  const $ = loadHtml(html);
  const results: KbNewsNotice[] = [];

  $('div.search-result-item').each((_idx, el) => {
    const card = $(el);
    const link = card.find('a.search-result-item-link[href]').first();
    const href = (link.attr('href') ?? '').trim();
    if (!href) {
      return;
    }
    const resolvedUrl = new URL(href, KB_NEWS_ORIGIN);
    const id = resolvedUrl.pathname.replace(/^\/+|\/+$/g, '');
    const title = cleanText(card.find('.search-result-item-title').first().text());
    const date = cleanText(card.find('.search-result-item-date').first().text());
    const page = cleanText(card.find('.search-result-item-page').first().text());
    const hitsOnPage = cleanText(card.find('.search-result-item-hits').first().text());

    let edition = cleanText(card.find('.search-result-item-thumbnail-wrapper .absolute span').first().text());
    if (!edition) {
      const ariaLabel = link.attr('aria-label') ?? '';
      const editionMatch = EDITION_FROM_ARIA_RE.exec(ariaLabel);
      if (editionMatch?.[1]) {
        edition = cleanText(editionMatch[1]);
      }
    }

    const thumbEl = card.find('img.search-result-item-thumb').first();
    const rawThumb = (thumbEl.attr('data-src') ?? thumbEl.attr('src') ?? '').trim();
    const thumbnailUrl = rawThumb ? new URL(rawThumb, KB_NEWS_ORIGIN).toString() : undefined;

    const snippets: string[] = [];
    card.find('span.snippet').each((_sIdx, sEl) => {
      const text = cleanText($(sEl).text());
      if (text) {
        snippets.push(text);
      }
    });

    results.push({
      id,
      title: title || id,
      date,
      page,
      edition,
      hits_on_page: hitsOnPage,
      snippets,
      url: resolvedUrl.toString(),
      ...(thumbnailUrl !== undefined ? { thumbnail_url: thumbnailUrl } : {}),
    });
  });

  const hitsInfoText = cleanText($('#search-hits-info').text());
  let total = results.length;
  if (hitsInfoText) {
    const m = HITS_COUNT_RE.exec(hitsInfoText) ?? GENERIC_HITS_RE.exec(hitsInfoText);
    if (m?.[1]) {
      total = parseSwedishCount(m[1]);
    } else if (/inga\s+träffar|0\s+träffar|0\s+tidningssidor/i.test(hitsInfoText)) {
      total = 0;
    }
  }

  return {
    query: meta.query,
    from: meta.from,
    to: meta.to,
    granularity: meta.granularity,
    total,
    offset: meta.offset,
    search_url: meta.searchUrl,
    results,
    verified: true,
  };
}

export function parseKbNewsJson(
  raw: unknown,
  meta: {
    readonly query: string;
    readonly from: string;
    readonly to: string;
    readonly granularity: 'part' | 'issue';
    readonly offset: number;
    readonly searchUrl: string;
  }
): KbNewsSearchResult {
  if (!isPlainRecord(raw) || !Array.isArray(raw['hits'])) {
    throw new RecordRuntimeError('KB Svenska tidningar returned an unexpected JSON payload.');
  }

  const results: KbNewsNotice[] = [];
  for (const hit of raw['hits']) {
    if (!isPlainRecord(hit)) {
      continue;
    }
    const rawId = typeof hit['@id'] === 'string' ? hit['@id'].trim() : '';
    const isPartOf = isPlainRecord(hit['isPartOf']) ? hit['isPartOf'] : undefined;
    const title =
      (isPartOf && typeof isPartOf['title'] === 'string' && cleanText(isPartOf['title'])) ||
      (typeof hit['title'] === 'string' ? cleanText(hit['title']) : '');
    const date = typeof hit['datePublished'] === 'string' ? hit['datePublished'].trim() : '';
    const pageNum = hit['page'];
    const page = typeof pageNum === 'number' || typeof pageNum === 'string' ? `Sida ${pageNum}` : '';
    const edition = typeof hit['editionStatement'] === 'string' ? cleanText(hit['editionStatement']) : '';
    const hitsWithin = hit['hits_within_doc'];
    const hitsOnPage =
      typeof hitsWithin === 'number' && Number.isFinite(hitsWithin) ? `${hitsWithin} träffar` : '';

    const snippets: string[] = [];
    if (Array.isArray(hit['snippets'])) {
      for (const snip of hit['snippets']) {
        if (typeof snip === 'string') {
          const cleaned = cleanText(snip.replace(EM_TAG_RE, ''));
          if (cleaned) {
            snippets.push(cleaned);
          }
        }
      }
    }

    const entity = isPlainRecord(hit['hasIntellectualEntity']) ? hit['hasIntellectualEntity'] : undefined;
    const entityId = entity && typeof entity['@id'] === 'string' ? entity['@id'].trim() : '';
    const librisSlug = entityId ? (entityId.split('/').pop()?.split('#')[0] ?? '') : '';
    const partNum = hit['part'];
    let noticePath = librisSlug;
    if (librisSlug && partNum !== undefined && pageNum !== undefined) {
      noticePath = `${librisSlug}/part/${String(partNum)}/page/${String(pageNum)}`;
    }
    const url = noticePath
      ? `${KB_NEWS_ORIGIN}/${noticePath}?${new URLSearchParams({ q: meta.query }).toString()}`
      : rawId || meta.searchUrl;
    const thumbnailUrl =
      typeof hit['thumbnail'] === 'string' && hit['thumbnail'].trim() ? hit['thumbnail'].trim() : undefined;
    const accessAllowed = typeof hit['accessAllowed'] === 'boolean' ? hit['accessAllowed'] : undefined;

    results.push({
      id: noticePath || rawId || String(results.length + 1),
      title: title || rawId || '(untitled)',
      date,
      page,
      edition,
      hits_on_page: hitsOnPage,
      snippets,
      url,
      ...(thumbnailUrl !== undefined ? { thumbnail_url: thumbnailUrl } : {}),
      ...(accessAllowed !== undefined ? { access_allowed: accessAllowed } : {}),
    });
  }

  const totalRaw = raw['total'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : results.length;

  return {
    query: meta.query,
    from: meta.from,
    to: meta.to,
    granularity: meta.granularity,
    total,
    offset: meta.offset,
    search_url: meta.searchUrl,
    results,
    verified: true,
  };
}

export function parseKbNewsResponse(
  bodyText: string,
  contentType: string,
  meta: {
    readonly query: string;
    readonly from: string;
    readonly to: string;
    readonly granularity: 'part' | 'issue';
    readonly offset: number;
    readonly searchUrl: string;
  }
): KbNewsSearchResult {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    throw new RecordRuntimeError('KB Svenska tidningar returned an empty response body.');
  }
  const ct = contentType.toLowerCase();
  if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RecordRuntimeError(`KB Svenska tidningar returned invalid JSON: ${msg}`);
    }
    return parseKbNewsJson(parsed, meta);
  }
  return parseKbNewsHtml(bodyText, meta);
}

export function formatKbNewsText(
  result: KbNewsSearchResult,
  shown: readonly KbNewsNotice[],
  cacheHit: boolean
): string {
  const marker = cacheHit ? ' [cache]' : '';
  const rangePart = result.from || result.to ? ` | range=${result.from || '..'}..${result.to || '..'}` : '';
  const lines: string[] = [
    `KB Svenska tidningar "${result.query}"${rangePart} | total=${result.total} | offset=${result.offset} | showing ${shown.length}${marker}`,
  ];
  for (const item of shown) {
    const parts: string[] = [item.title];
    if (item.date) parts.push(item.date);
    if (item.page) parts.push(item.page);
    if (item.edition) parts.push(item.edition);
    if (item.hits_on_page) parts.push(item.hits_on_page);
    lines.push(`- ${parts.join(' | ')}`);
    for (const snip of item.snippets.slice(0, 2)) {
      const excerpt = snip.length > 180 ? `${snip.slice(0, 177)}...` : snip;
      lines.push(`    snippet: ${excerpt}`);
    }
    lines.push(`    url: ${item.url}`);
  }
  lines.push(`Search URL: ${result.search_url}`);
  return lines.join('\n');
}

export async function runKbNews(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, KB_NEWS_SPEC, renderKbNewsHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const query = (getStringOption(parsed, 'query') ?? parsed.positionals[0] ?? '').trim();
  if (!query) {
    throw new CliValidationError('Provide a search query via positional QUERY or --query.');
  }

  const limit = getNumberOption(parsed, 'limit') as number;
  const offset = getNumberOption(parsed, 'offset') as number;
  validatePaging(limit, offset);

  const yearMin = validateKbYear(getNumberOption(parsed, 'yearMin'), '--year-min');
  const yearMax = validateKbYear(getNumberOption(parsed, 'yearMax'), '--year-max');
  if (yearMin !== undefined && yearMax !== undefined && yearMin > yearMax) {
    throw new CliValidationError('--year-min must not be greater than --year-max.');
  }

  const fromOpt = (getStringOption(parsed, 'from') ?? '').trim();
  const toOpt = (getStringOption(parsed, 'to') ?? '').trim();
  const from = fromOpt ? validateIsoDate(fromOpt, '--from') : yearMin !== undefined ? `${yearMin}-01-01` : '';
  const to = toOpt ? validateIsoDate(toOpt, '--to') : yearMax !== undefined ? `${yearMax}-12-31` : '';
  if (from && to && from > to) {
    throw new CliValidationError('--from date must not be later than --to date.');
  }

  const rawGranularity = (getStringOption(parsed, 'granularity') as string).trim().toLowerCase();
  const granularity = KB_NEWS_GRANULARITY_MAP[rawGranularity];
  if (!granularity) {
    throw new CliValidationError(
      `Unsupported --granularity '${rawGranularity}'; choose part, page, or issue.`
    );
  }

  const rawSort = (getStringOption(parsed, 'sort') as string).trim().toLowerCase();
  const sort = KB_NEWS_SORT_MAP[rawSort];
  if (sort === undefined) {
    throw new CliValidationError(
      `Unsupported --sort '${rawSort}'; choose relevance, date-asc, date-desc, title-asc, or title-desc.`
    );
  }

  const newspaperFilter = (getStringOption(parsed, 'newspaper') ?? '').trim().toLowerCase();
  const newspaperId = (getStringOption(parsed, 'newspaperId') ?? '').trim();

  const searchUrl = buildKbNewsSearchUrl({
    query,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    granularity,
    ...(sort ? { sort } : {}),
    ...(offset > 0 ? { offset } : {}),
    ...(newspaperId ? { newspaperId } : {}),
  });

  const ttlHours = resolveTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx);
  const { value: result, cacheHit } = await cachedJsonCall<KbNewsSearchResult>({
    cacheDir: getCacheDir(ctx),
    kind: 'kb:news',
    payload: { query, from, to, granularity, sort, offset, newspaperId },
    ttlHours,
    refresh: getBooleanOption(parsed, 'refresh'),
    fetch: async () => {
      const res = await requestWithRetry(ctx, {
        url: searchUrl,
        allowedHosts: ALLOWED_KB_NEWS_HOSTS,
        headers: { Accept: 'text/html, application/json;q=0.9' },
      });
      const bodyText = res.bytes.toString('utf8');
      return parseKbNewsResponse(bodyText, res.headers.get('content-type') ?? '', {
        query,
        from,
        to,
        granularity,
        offset,
        searchUrl,
      });
    },
    cacheable: (r) => Boolean(r.verified),
    validateCached: isKbNewsSearchResult,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  const filtered = newspaperFilter
    ? result.results.filter((item) => item.title.toLowerCase().includes(newspaperFilter))
    : result.results;
  const shown = filtered.slice(0, limit);

  if (getBooleanOption(parsed, 'asJson')) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query: result.query,
        from: result.from || null,
        to: result.to || null,
        granularity: result.granularity,
        total: result.total,
        offset: result.offset,
        returned: shown.length,
        search_url: result.search_url,
        results: shown,
        cache_hit: cacheHit,
      }),
      cacheHit,
    };
  }

  return {
    exitCode: 0,
    bytesOut: emitStdout(ctx.io, formatKbNewsText(result, shown, cacheHit)),
    cacheHit,
  };
}
