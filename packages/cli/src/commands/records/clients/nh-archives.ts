import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
  resolveSubcommandAlias,
} from '../runtime/args.js';
import {
  DEFAULT_USER_AGENT,
  httpRequest,
  looksLikeHtmlErrorPage,
  type UrlSecurityPolicy,
} from '../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const NHHS_BASE = 'https://www.nhhistory.org';
export const NHHS_RESEARCH_URL = `${NHHS_BASE}/Research`;
export const NHHS_CATALOG_URL = `${NHHS_BASE}/research/collections-catalog`;
export const NHHS_CATALOG_API_URL = `${NHHS_BASE}/api/collectionscatalog/search`;
export const NH_SOS_ARCHIVES_URL = 'https://www.sos.nh.gov/archives-vital-records-records-management';
export const NH_ROCKINGHAM_DEEDS_URL = 'https://www.nhdeeds.org/rockingham-home/';
export const NH_STRAFFORD_DEEDS_URL = 'https://www.nhdeeds.org/strafford-home/';

const NHHS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.nhhistory.org', 'nhhistory.org'],
  blockPrivateIps: true,
};

export type NhhsCatalogCategory = 'all' | 'archives' | 'biographies' | 'books' | 'objects' | 'photographs';
export type NhCountyFocus = 'Rockingham' | 'Strafford';

export interface NhhsCatalogHit {
  readonly id: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly description: string | null;
  readonly url: string;
  readonly image_url: string | null;
}

export interface NhhsResearchGuide {
  readonly section: string;
  readonly title: string;
  readonly url: string;
}

export interface NhOfflineArchiveGuide {
  readonly sos_nh_gov_notice: string;
  readonly sos_nh_gov_url: string;
  readonly pre_1900_vital_cards: {
    readonly summary: string;
    readonly coverage: string;
    readonly familysearch_catalog_url: string;
    readonly archive_contact_note: string;
  };
  readonly county_deeds: {
    readonly rockingham: {
      readonly county: 'Rockingham';
      readonly seat: string;
      readonly notes: string;
      readonly registry_url: string;
      readonly familysearch_catalog_url: string;
    };
    readonly strafford: {
      readonly county: 'Strafford';
      readonly seat: string;
      readonly notes: string;
      readonly registry_url: string;
      readonly familysearch_catalog_url: string;
    };
  };
  readonly recommended_for_county: string | null;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  catalog: 'search',
  nhhs: 'search',
  research: 'guides',
  offline: 'guides',
};

const CATEGORY_CHOICES: readonly NhhsCatalogCategory[] = [
  'all',
  'archives',
  'biographies',
  'books',
  'objects',
  'photographs',
];

const COUNTY_CHOICES: readonly NhCountyFocus[] = ['Rockingham', 'Strafford'];

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'category',
    kind: 'string',
    flags: ['--category', '--type'],
    choices: CATEGORY_CHOICES,
    default: 'all',
    metavar: 'CAT',
    help: 'Collection category: all, archives, biographies, books, objects, photographs (default: all).',
  },
  {
    key: 'startYear',
    kind: 'string',
    flags: ['--start-year', '--from'],
    metavar: 'YYYY',
    help: 'Start year filter (4 digits).',
  },
  {
    key: 'endYear',
    kind: 'string',
    flags: ['--end-year', '--to'],
    metavar: 'YYYY',
    help: 'End year filter (4 digits).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum catalog records to return (1..100, default: 10).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based page number (default: 1).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const GUIDES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '--filter', '-q'],
    metavar: 'TEXT',
    help: 'Optional keyword filter for New Hampshire Historical Society research guides.',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county', '-c'],
    choices: COUNTY_CHOICES,
    metavar: 'COUNTY',
    help: 'Highlight deed and archive guidance for "Rockingham" or "Strafford".',
  },
  {
    key: 'offline',
    kind: 'boolean',
    flags: ['--offline'],
    help: 'Emit curated NHHS and NH State Archives offline guides without making HTTP requests.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 20,
    metavar: 'N',
    help: 'Maximum research guide links to return (1..50, default: 20).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const GUIDES_SPEC: CommandParseSpec = { options: GUIDES_OPTIONS, allowPositionals: true };

export function renderNhArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom nh-archives <command> [options]',
    summary:
      'Search New Hampshire Historical Society Collections Catalog and emit NH State Archives vital/deed guides.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search New Hampshire Historical Society Collections Catalog (aliases: catalog, nhhs).',
      },
      {
        name: 'guides',
        summary:
          'Fetch NHHS research links and emit offline guides for pre-1900 vital cards and Rockingham/Strafford deeds (aliases: research, offline).',
      },
    ],
  });
}

function resolveQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom nh-archives search "Concord"');
  }
  return query;
}

function validateYearOpt(value: string | undefined, flag: string): number | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${value}' (expected 4-digit YYYY).`);
  }
  return Number.parseInt(trimmed, 10);
}

function resolveSafeUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed || trimmed.startsWith('#') || trimmed.toLowerCase().startsWith('javascript:')) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, `${base}/`);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

export function buildNhOfflineArchiveGuide(county?: string): NhOfflineArchiveGuide {
  const normalizedCounty = county?.trim() || null;
  let recommended: string | null = null;
  if (normalizedCounty === 'Rockingham') {
    recommended =
      'Rockingham County deeds (post-1771 at Exeter/Brentwood) and pre-1771 New Hampshire Provincial Deeds (1643-1771 at NH State Archives) can be researched via NHDeeds Rockingham or FamilySearch microfilm catalogs; request certified copies offline where digital images are restricted.';
  } else if (normalizedCounty === 'Strafford') {
    recommended =
      'Strafford County deeds (formed 1771, organized 1773 at Dover) require checking NHDeeds Strafford for post-1773 books and New Hampshire Provincial Deeds (1643-1771) at NH State Archives for earlier colonial conveyances.';
  }

  return {
    sos_nh_gov_notice:
      'sos.nh.gov enforces an HTTP 403 anti-bot wall against automated HTTP clients. Kinloom will not bypass it; open sos.nh.gov manually in a browser or use offline/mail request channels and FamilySearch microfilm indexes.',
    sos_nh_gov_url: NH_SOS_ARCHIVES_URL,
    pre_1900_vital_cards: {
      summary:
        'New Hampshire Division of Archives and Records Management holds statewide pre-1900 vital record index cards (births, marriages, and deaths compiled from town clerk returns).',
      coverage: 'Town clerk returns through 1900 (earliest colonial entries through December 31, 1900).',
      familysearch_catalog_url:
        'https://www.familysearch.org/search/catalog/results?count=20&query=%2Bplace%3A%22United%20States%2C%20New%20Hampshire%22%20%2Bsubjects%3A%22Vital%20records%22',
      archive_contact_note:
        'Request copies in person or by mail from New Hampshire State Archives, 9 Ratification Way, Concord, NH 03301 (check sos.nh.gov manually in a browser for current fee schedules).',
    },
    county_deeds: {
      rockingham: {
        county: 'Rockingham',
        seat: 'Brentwood (historic Exeter)',
        notes:
          'Covers Rockingham County land records from 1771 onward; pre-1771 deeds belong to the New Hampshire Provincial Deeds series at NH State Archives.',
        registry_url: NH_ROCKINGHAM_DEEDS_URL,
        familysearch_catalog_url:
          'https://www.familysearch.org/search/catalog/results?count=20&query=%2Bplace%3A%22United%20States%2C%20New%20Hampshire%2C%20Rockingham%22%20%2Bsubjects%3A%22Land%20and%20property%22',
      },
      strafford: {
        county: 'Strafford',
        seat: 'Dover',
        notes:
          'Covers Strafford County deeds from 1773 onward (county erected 1771); earlier conveyances are filed in New Hampshire Provincial Deeds.',
        registry_url: NH_STRAFFORD_DEEDS_URL,
        familysearch_catalog_url:
          'https://www.familysearch.org/search/catalog/results?count=20&query=%2Bplace%3A%22United%20States%2C%20New%20Hampshire%2C%20Strafford%22%20%2Bsubjects%3A%22Land%20and%20property%22',
      },
    },
    recommended_for_county: recommended,
  };
}

export function buildNhhsCatalogRequestBody(options: {
  readonly query: string;
  readonly category?: NhhsCatalogCategory | undefined;
  readonly startYear?: string | undefined;
  readonly endYear?: string | undefined;
  readonly limit?: number | undefined;
  readonly page?: number | undefined;
}): Readonly<Record<string, unknown>> {
  const query = options.query.trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom nh-archives search "Concord"');
  }
  const startYear = validateYearOpt(options.startYear, '--start-year');
  const endYear = validateYearOpt(options.endYear, '--end-year');
  if (startYear !== undefined && endYear !== undefined && startYear > endYear) {
    throw new CliValidationError(
      `Invalid year range: --start-year (${startYear}) cannot exceed --end-year (${endYear}).`
    );
  }
  const hasYearFilter = startYear !== undefined || endYear !== undefined;
  const pageNumber = options.page ?? 1;
  const recordsPerPage = options.limit ?? 10;
  const type = options.category ?? 'all';

  if (hasYearFilter) {
    return {
      pageNumber,
      isAdvancedSearch: true,
      initialLoad: false,
      parentId: '',
      type,
      sortBy: 'relevance',
      recordsPerPage,
      basicSearch: {},
      advancedSearch: {
        luceneSearchType: 'all',
        inclusions: [{ fieldToSearch: 'all', searchText: query }],
        exclusions: [],
        exactYear: 0,
        startYear: startYear ?? 0,
        endYear: endYear ?? 0,
        requireImage: false,
        transcriptionsOnly: false,
      },
    };
  }

  return {
    pageNumber,
    isAdvancedSearch: false,
    initialLoad: false,
    parentId: '',
    type,
    sortBy: 'relevance',
    recordsPerPage,
    basicSearch: {
      luceneSearchType: 'all',
      requireImage: false,
      searchText: query,
      fieldToSearch: 'all',
    },
    advancedSearch: {},
  };
}

export function buildNhhsCatalogWebUrl(options: {
  readonly query: string;
  readonly category?: string | undefined;
  readonly startYear?: string | undefined;
  readonly endYear?: string | undefined;
  readonly page?: number | undefined;
}): string {
  const params = new URLSearchParams({ q: options.query.trim(), mode: 'all', field: 'everything' });
  if (options.category && options.category !== 'all') {
    params.set('cat', options.category);
  }
  if (options.startYear?.trim()) {
    params.set('start_year', options.startYear.trim());
  }
  if (options.endYear?.trim()) {
    params.set('end_year', options.endYear.trim());
  }
  if (options.page !== undefined && options.page > 1) {
    params.set('p', String(options.page));
  }
  return `${NHHS_CATALOG_URL}?${params.toString()}`;
}

function readOptionalString(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

export function parseNhhsCatalogJson(
  payload: unknown,
  limit: number
): {
  readonly total: number;
  readonly page: number;
  readonly results: readonly NhhsCatalogHit[];
} {
  if (!isPlainRecord(payload) || !Array.isArray(payload['results'])) {
    throw new RecordRuntimeError('Unexpected New Hampshire Historical Society catalog JSON response.');
  }
  const total =
    typeof payload['totalSearchRecords'] === 'number' && Number.isFinite(payload['totalSearchRecords'])
      ? payload['totalSearchRecords']
      : payload['results'].length;
  const page =
    typeof payload['currentPage'] === 'number' && Number.isFinite(payload['currentPage'])
      ? payload['currentPage']
      : 1;

  const results: NhhsCatalogHit[] = [];
  for (const raw of payload['results'].slice(0, limit)) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const title = readOptionalString(raw['title']) ?? '(untitled record)';
    const url =
      resolveSafeUrlAgainst(readOptionalString(raw['url']) ?? undefined, NHHS_BASE) ?? NHHS_CATALOG_URL;
    const imageUrl = resolveSafeUrlAgainst(readOptionalString(raw['image']) ?? undefined, NHHS_BASE);
    results.push({
      id: readOptionalString(raw['id']),
      title,
      date: readOptionalString(raw['date']),
      description: readOptionalString(raw['description']),
      url,
      image_url: imageUrl,
    });
  }

  return { total, page, results };
}

export function parseNhhsResearchHtml(
  html: string,
  options: { readonly filter?: string | undefined; readonly limit: number }
): readonly NhhsResearchGuide[] {
  const $ = loadHtml(html);
  const scope = $('main').length > 0 ? $('main').first() : $('body');
  const filterLower = options.filter?.trim().toLowerCase() ?? '';
  const results: NhhsResearchGuide[] = [];
  const seen = new Set<string>();
  let currentSection = 'NHHS Research';

  scope.find('h2, h3, a[href]').each((_idx, el) => {
    if (results.length >= options.limit) {
      return;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'h2' || tag === 'h3') {
      const heading = collapseWhitespace($(el).text());
      if (heading) {
        currentSection = heading;
      }
      return;
    }
    const anchor = $(el);
    const title = collapseWhitespace(anchor.text());
    const url = resolveSafeUrlAgainst(anchor.attr('href'), NHHS_BASE);
    if (!title || !url || seen.has(url)) {
      return;
    }
    if (
      filterLower &&
      !title.toLowerCase().includes(filterLower) &&
      !currentSection.toLowerCase().includes(filterLower)
    ) {
      return;
    }
    seen.add(url);
    results.push({
      section: currentSection,
      title,
      url,
    });
  });

  return results;
}

async function runNhSearch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom nh-archives search [QUERY...] [--query Q] [--category all|archives|biographies|books|objects|photographs] [--start-year YYYY] [--end-year YYYY] [--limit N] [--page N] [--json]',
          summary: 'Search New Hampshire Historical Society Collections Catalog.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = resolveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const category = (getStringOption(parsed, 'category') ?? 'all') as NhhsCatalogCategory;
  const startYear = getStringOption(parsed, 'startYear');
  const endYear = getStringOption(parsed, 'endYear');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const requestBody = buildNhhsCatalogRequestBody({
    query,
    category,
    startYear,
    endYear,
    limit,
    page,
  });
  const webUrl = buildNhhsCatalogWebUrl({ query, category, startYear, endYear, page });

  const resp = await httpRequest(NHHS_CATALOG_API_URL, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Referer: NHHS_CATALOG_URL,
    },
    body: JSON.stringify(requestBody),
    urlPolicy: NHHS_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `New Hampshire Historical Society catalog returned HTTP ${resp.status} for ${NHHS_CATALOG_API_URL}`
    );
  }
  if (looksLikeHtmlErrorPage(resp.bytes)) {
    throw new RecordRuntimeError(
      `Expected JSON from NHHS Collections Catalog (${NHHS_CATALOG_API_URL}), but received HTML (HTTP ${resp.status}).`
    );
  }

  let jsonPayload: unknown;
  try {
    jsonPayload = JSON.parse(resp.bytes.toString('utf8')) as unknown;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid JSON from NHHS Collections Catalog: ${message}`);
  }

  const { total, page: currentPage, results } = parseNhhsCatalogJson(jsonPayload, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        category,
        start_year: startYear?.trim() || null,
        end_year: endYear?.trim() || null,
        web_url: webUrl,
        total,
        page: currentPage,
        count: results.length,
        results,
      }),
    };
  }

  const lines: string[] = [
    `New Hampshire Historical Society Catalog: ${total} total (${results.length} shown, page ${currentPage}) for "${query}"`,
  ];
  for (const hit of results) {
    const meta = [hit.id, hit.date].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNhGuides(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, GUIDES_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom nh-archives guides [FILTER...] [--filter TEXT] [--county Rockingham|Strafford] [--offline] [--limit N] [--json]',
          summary:
            'Fetch NHHS research links and emit structured offline guides for NH State Archives pre-1900 vital cards and Rockingham/Strafford deeds.',
          options: GUIDES_OPTIONS,
        })
      ),
    };
  }

  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    parts.unshift(queryOpt);
  }
  const filter = parts.join(' ').trim() || undefined;
  const county = getStringOption(parsed, 'county');
  const offline = getBooleanOption(parsed, 'offline');
  const limit = getNumberOption(parsed, 'limit') ?? 20;
  const asJson = getBooleanOption(parsed, 'asJson');
  const offlineGuide = buildNhOfflineArchiveGuide(county);

  let guides: readonly NhhsResearchGuide[];
  if (offline) {
    guides = [
      { section: 'Collections', title: 'NHHS Collections Catalog', url: NHHS_CATALOG_URL },
      { section: 'Research', title: 'NHHS Research Hub', url: NHHS_RESEARCH_URL },
      { section: 'Research', title: 'NHHS Finding Aids', url: `${NHHS_BASE}/research/finding-aids` },
      { section: 'Genealogy', title: 'NHHS Genealogy Resources', url: `${NHHS_BASE}/research/genealogy` },
    ];
  } else {
    const resp = await httpRequest(NHHS_RESEARCH_URL, {
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      urlPolicy: NHHS_POLICY,
      maxAttempts: 3,
      rejectAntiBotChallenge: true,
      throwOnHttpError: false,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new RecordRuntimeError(
        `New Hampshire Historical Society Research page returned HTTP ${resp.status} for ${NHHS_RESEARCH_URL}`
      );
    }
    guides = parseNhhsResearchHtml(resp.bytes.toString('utf8'), { filter, limit });
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source_url: NHHS_RESEARCH_URL,
        catalog_url: NHHS_CATALOG_URL,
        offline,
        filter: filter ?? null,
        county: county ?? null,
        count: guides.length,
        guides,
        state_archives_and_deeds: offlineGuide,
      }),
    };
  }

  const lines: string[] = [
    `New Hampshire Historical Society Research Guides: ${guides.length} link(s)${filter ? ` matching "${filter}"` : ''}`,
  ];
  for (const g of guides) {
    lines.push(`- [${g.section}] ${g.title}`);
    lines.push(`  ${g.url}`);
  }
  lines.push(`NH State Archives (sos.nh.gov note): ${offlineGuide.sos_nh_gov_notice}`);
  lines.push(`Pre-1900 Vital Cards: ${offlineGuide.pre_1900_vital_cards.summary}`);
  lines.push(`  FamilySearch NH Vitals: ${offlineGuide.pre_1900_vital_cards.familysearch_catalog_url}`);
  lines.push(`Rockingham Deeds: ${offlineGuide.county_deeds.rockingham.registry_url}`);
  lines.push(`Strafford Deeds:  ${offlineGuide.county_deeds.strafford.registry_url}`);
  if (offlineGuide.recommended_for_county) {
    lines.push(`County Focus (${county}): ${offlineGuide.recommended_for_county}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runNhArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderNhArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runNhSearch(rest, ctx);
      case 'guides':
        return await runNhGuides(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom nh-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
