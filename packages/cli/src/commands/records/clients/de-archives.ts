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
import { CookieJar, DEFAULT_USER_AGENT, httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace, extractFormHiddenInputs, loadHtml } from '../runtime/parse.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const DE_SYDNEYPLUS_BASE = 'https://7080.sydneyplus.com';
export const DE_SYDNEYPLUS_PORTAL_URL = `${DE_SYDNEYPLUS_BASE}/archive/final/Portal.aspx?lang=en-US`;
export const DE_ARCHIVES_BASE = 'https://archives.delaware.gov';
export const DE_DIGITAL_ARCHIVES_URL = `${DE_ARCHIVES_BASE}/digital-archives/`;
export const DE_COPY_REQUEST_URL = `${DE_ARCHIVES_BASE}/visiting-researching-at-dpa/`;

const DE_SYDNEYPLUS_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['7080.sydneyplus.com'],
  blockPrivateIps: true,
};

const DE_ARCHIVES_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['archives.delaware.gov'],
  blockPrivateIps: true,
};

export type DeCounty = 'New Castle' | 'Kent' | 'Sussex';

export interface DePortalRecord {
  readonly record_id: string | null;
  readonly title: string;
  readonly date: string | null;
  readonly collection: string | null;
  readonly summary: string | null;
  readonly url: string;
}

export interface DeDigitalGuide {
  readonly section: string;
  readonly title: string;
  readonly url: string;
}

export interface DeColonialFallback {
  readonly summary: string;
  readonly copy_request_url: string;
  readonly familysearch_new_castle_catalog_url: string;
  readonly familysearch_kent_catalog_url: string;
  readonly familysearch_sussex_catalog_url: string;
  readonly recommended_for_county: string | null;
}

export interface DeSydneyPlusFormState {
  readonly actionUrl: string;
  readonly searchInputName: string;
  readonly postbackTarget: string;
  readonly hiddenInputs: Readonly<Record<string, string>>;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  portal: 'search',
  sydneyplus: 'search',
  'digital-archives': 'guides',
  collections: 'guides',
  resources: 'guides',
};

const COUNTY_CHOICES: readonly DeCounty[] = ['New Castle', 'Kent', 'Sussex'];

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county', '-c'],
    choices: COUNTY_CHOICES,
    metavar: 'COUNTY',
    help: 'Delaware county filter: "New Castle", "Kent", or "Sussex".',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const GUIDES_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '--filter', '-q'],
    metavar: 'TEXT',
    help: 'Optional keyword filter for guides and collections.',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county', '-c'],
    choices: COUNTY_CHOICES,
    metavar: 'COUNTY',
    help: 'Highlight colonial fallback guidance for "New Castle", "Kent", or "Sussex".',
  },
  {
    key: 'offline',
    kind: 'boolean',
    flags: ['--offline'],
    help: 'Return curated Delaware archive URLs and colonial fallback guidance without HTTP requests.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 20,
    metavar: 'N',
    help: 'Maximum guide links to return (1..50, default: 20).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const GUIDES_SPEC: CommandParseSpec = { options: GUIDES_OPTIONS, allowPositionals: true };

export function renderDeArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom de-archives <command> [options]',
    summary: 'Search Delaware Public Archives SydneyPlus Portal and digital archive research guides.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search Delaware Public Archives SydneyPlus Portal (aliases: portal, sydneyplus).',
      },
      {
        name: 'guides',
        summary:
          'List Delaware Digital Archives guides and colonial deed/probate fallback paths (aliases: digital-archives, collections).',
      },
    ],
  });
}

export function buildDeColonialFallback(county?: string): DeColonialFallback {
  const normalizedCounty = county?.trim() || null;
  let recommended: string | null = null;
  if (normalizedCounty === 'New Castle') {
    recommended =
      'Colonial New Castle County deed books and probate packets are largely offline at Delaware Public Archives; request copies via DPA or inspect FamilySearch New Castle County microfilm reels.';
  } else if (normalizedCounty === 'Kent') {
    recommended =
      'Colonial Kent County deed books and estate/probate files require either a Delaware Public Archives copy request or FamilySearch Kent County microfilm catalog lookup.';
  } else if (normalizedCounty === 'Sussex') {
    recommended =
      'Colonial Sussex County land and probate originals can be requested through Delaware Public Archives or consulted via FamilySearch Sussex County microfilm reels.';
  }

  return {
    summary:
      'Colonial New Castle and Kent County deed and probate originals are largely undigitized on the open SydneyPlus portal; use Delaware Public Archives offline copy requests or FamilySearch catalog microfilms as fallback.',
    copy_request_url: DE_COPY_REQUEST_URL,
    familysearch_new_castle_catalog_url:
      'https://www.familysearch.org/search/catalog/results?count=20&placeId=190696&query=%2Bplace%3A%22United%20States%2C%20Delaware%2C%20New%20Castle%22',
    familysearch_kent_catalog_url:
      'https://www.familysearch.org/search/catalog/results?count=20&placeId=190695&query=%2Bplace%3A%22United%20States%2C%20Delaware%2C%20Kent%22',
    familysearch_sussex_catalog_url:
      'https://www.familysearch.org/search/catalog/results?count=20&placeId=190697&query=%2Bplace%3A%22United%20States%2C%20Delaware%2C%20Sussex%22',
    recommended_for_county: recommended,
  };
}

export function extractDeSydneyPlusForm(html: string): DeSydneyPlusFormState | null {
  const $ = loadHtml(html);
  const searchInput = $('input[name$="tbValue"]').first();
  const searchInputName = searchInput.attr('name')?.trim() ?? '';
  if (!searchInputName) {
    return null;
  }

  const formEl = $('form#form').length > 0 ? $('form#form').first() : $('form').first();
  const rawAction = formEl.attr('action')?.trim() || '/archive/final/Portal.aspx?lang=en-US';
  let actionUrl = DE_SYDNEYPLUS_PORTAL_URL;
  try {
    actionUrl = new URL(rawAction, `${DE_SYDNEYPLUS_BASE}/`).toString();
  } catch {
    actionUrl = DE_SYDNEYPLUS_PORTAL_URL;
  }

  const onKeyPress = searchInput.attr('onkeypress') ?? '';
  const targetMatch = /__doPostBack\([^'"]*['"]([^'"]+returnHandler)['"]/.exec(onKeyPress);
  const derivedTarget = searchInputName.replace(/\$sf\$[^$]+\$value0\$tbValue$/, '$returnHandler');
  const postbackTarget = targetMatch?.[1]?.replace(/\\+$/g, '') ?? derivedTarget;

  const hiddenInputs = extractFormHiddenInputs($, formEl.attr('id') ? `#${formEl.attr('id')}` : 'form');
  return {
    actionUrl,
    searchInputName,
    postbackTarget,
    hiddenInputs,
  };
}

function resolveUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed || trimmed.startsWith('#') || trimmed.toLowerCase().startsWith('javascript:')) {
    return null;
  }
  try {
    return new URL(trimmed, `${base}/`).toString();
  } catch {
    return null;
  }
}

export function parseDeSydneyPlusHtml(
  html: string,
  limit: number
): {
  readonly total: number | null;
  readonly results: readonly DePortalRecord[];
} {
  const totalMatch =
    /(?:showing\s+\d+\s*(?:-|to)\s*\d+\s+of\s+([\d,]+))|(?:([\d,]+)\s+(?:results?|records?|items?)\s+found)/i.exec(
      html
    );
  const rawTotal = totalMatch?.[1] ?? totalMatch?.[2];
  const total = rawTotal ? Number.parseInt(rawTotal.replace(/,/g, ''), 10) : null;

  const $ = loadHtml(html);
  const results: DePortalRecord[] = [];
  const seenUrls = new Set<string>();

  const cardSelectors =
    '.lc-record, .brief-record, .result-item, .search-result-item, tr.lc-grid-row, table.results tbody tr';
  $(cardSelectors).each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const container = $(el);
    const linkEl = container.find('a[href]').first();
    const url = resolveUrlAgainst(linkEl.attr('href'), DE_SYDNEYPLUS_BASE) ?? DE_SYDNEYPLUS_PORTAL_URL;
    const title =
      collapseWhitespace(
        container.find('.record-title, .lc-title, h2, h3, h4').first().text() || linkEl.text()
      ) || '';
    if (!title) {
      return;
    }
    const recordId =
      collapseWhitespace(container.find('.record-id, .call-number, .accession').first().text()) ||
      /[?&](?:id|recid|p_[^=]+)=([^&]+)/i.exec(url)?.[1] ||
      null;
    const date = collapseWhitespace(container.find('.record-date, .date').first().text()) || null;
    const collection =
      collapseWhitespace(container.find('.record-collection, .collection, .series').first().text()) || null;
    const summary = collapseWhitespace(container.find('.record-summary, .summary, p').first().text()) || null;

    const dedupeKey = `${title}|${url}`;
    if (seenUrls.has(dedupeKey)) {
      return;
    }
    seenUrls.add(dedupeKey);

    results.push({
      record_id: recordId,
      title,
      date,
      collection,
      summary,
      url,
    });
  });

  if (results.length === 0) {
    $('a[href]').each((_idx, el) => {
      if (results.length >= limit) {
        return;
      }
      const anchor = $(el);
      const href = anchor.attr('href') ?? '';
      if (!/(?:Detail|Record|View|p_)/i.test(href)) {
        return;
      }
      const url = resolveUrlAgainst(href, DE_SYDNEYPLUS_BASE);
      const title = collapseWhitespace(anchor.text());
      if (!url || !title || seenUrls.has(url)) {
        return;
      }
      seenUrls.add(url);
      results.push({
        record_id: /[?&](?:id|recid)=([^&]+)/i.exec(url)?.[1] ?? null,
        title,
        date: null,
        collection: null,
        summary: null,
        url,
      });
    });
  }

  return { total, results };
}

export function parseDeDigitalGuidesHtml(
  html: string,
  options: { readonly filter?: string | undefined; readonly limit: number }
): readonly DeDigitalGuide[] {
  const $ = loadHtml(html);
  const scope = $('main').length > 0 ? $('main').first() : $('body');
  const filterLower = options.filter?.trim().toLowerCase() ?? '';
  const results: DeDigitalGuide[] = [];
  const seen = new Set<string>();
  let currentSection = 'Digital Archives';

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
    const url = resolveUrlAgainst(anchor.attr('href'), DE_ARCHIVES_BASE);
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

function buildEffectiveQuery(
  positionals: readonly string[],
  queryOpt: string | undefined,
  county: string | undefined
): string {
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const baseQuery = parts.join(' ').trim();
  if (!baseQuery) {
    throw new CliValidationError('Missing search query. Example: kinloom de-archives search "New Castle"');
  }
  if (county && !baseQuery.toLowerCase().includes(county.toLowerCase())) {
    return `${baseQuery} ${county}`;
  }
  return baseQuery;
}

async function runDeSearch(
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
            'kinloom de-archives search [QUERY...] [--query Q] [--county "New Castle"|Kent|Sussex] [--limit N] [--json]',
          summary: 'Search Delaware Public Archives SydneyPlus Portal.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const county = getStringOption(parsed, 'county');
  const query = buildEffectiveQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'), county);
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const asJson = getBooleanOption(parsed, 'asJson');
  const fallback = buildDeColonialFallback(county);

  const cookieJar = new CookieJar();
  const initResp = await httpRequest(DE_SYDNEYPLUS_PORTAL_URL, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: DE_SYDNEYPLUS_POLICY,
    cookieJar,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (initResp.status < 200 || initResp.status >= 300) {
    throw new RecordRuntimeError(
      `Delaware Public Archives Portal returned HTTP ${initResp.status} for ${DE_SYDNEYPLUS_PORTAL_URL}`
    );
  }

  const initHtml = initResp.bytes.toString('utf8');
  const form = extractDeSydneyPlusForm(initHtml);
  let resultHtml = initHtml;

  if (form) {
    const bodyParams = new URLSearchParams();
    for (const [k, v] of Object.entries(form.hiddenInputs)) {
      bodyParams.set(k, v);
    }
    bodyParams.set('__EVENTTARGET', form.postbackTarget);
    bodyParams.set('__EVENTARGUMENT', '');
    bodyParams.set(form.searchInputName, query);

    const postResp = await httpRequest(form.actionUrl, {
      method: 'POST',
      userAgent: DEFAULT_USER_AGENT,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
        Referer: DE_SYDNEYPLUS_PORTAL_URL,
      },
      body: bodyParams.toString(),
      urlPolicy: DE_SYDNEYPLUS_POLICY,
      cookieJar,
      maxAttempts: 3,
      rejectAntiBotChallenge: true,
      throwOnHttpError: false,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });

    if (postResp.status < 200 || postResp.status >= 300) {
      throw new RecordRuntimeError(`Delaware Public Archives Portal search returned HTTP ${postResp.status}`);
    }
    resultHtml = postResp.bytes.toString('utf8');
  }

  const { total, results } = parseDeSydneyPlusHtml(resultHtml, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        county: county ?? null,
        portal_url: DE_SYDNEYPLUS_PORTAL_URL,
        total,
        count: results.length,
        results,
        colonial_deed_probate_fallback: fallback,
      }),
    };
  }

  const totalLabel = total !== null ? `${total} total (${results.length} shown)` : `${results.length} shown`;
  const lines: string[] = [`Delaware Public Archives Portal: ${totalLabel} for "${query}"`];
  for (const hit of results) {
    const meta = [hit.record_id, hit.date, hit.collection].filter(Boolean).join(' | ');
    lines.push(`- ${hit.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  lines.push(`Fallback: ${fallback.recommended_for_county ?? fallback.summary}`);
  lines.push(`  Copy requests: ${fallback.copy_request_url}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runDeGuides(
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
            'kinloom de-archives guides [FILTER...] [--filter TEXT] [--county "New Castle"|Kent|Sussex] [--offline] [--limit N] [--json]',
          summary:
            'Fetch Delaware Digital Archives collection guides and emit offline/FamilySearch fallback guidance for colonial deeds and probate.',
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
  const fallback = buildDeColonialFallback(county);

  let guides: readonly DeDigitalGuide[] = [];
  if (!offline) {
    const resp = await httpRequest(DE_DIGITAL_ARCHIVES_URL, {
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      urlPolicy: DE_ARCHIVES_POLICY,
      maxAttempts: 3,
      rejectAntiBotChallenge: true,
      throwOnHttpError: false,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new RecordRuntimeError(
        `Delaware Digital Archives returned HTTP ${resp.status} for ${DE_DIGITAL_ARCHIVES_URL}`
      );
    }
    guides = parseDeDigitalGuidesHtml(resp.bytes.toString('utf8'), { filter, limit });
  } else {
    guides = [
      {
        section: 'Portal',
        title: 'Delaware Public Archives SydneyPlus Portal',
        url: DE_SYDNEYPLUS_PORTAL_URL,
      },
      { section: 'Digital Archives', title: 'Delaware Digital Archives Hub', url: DE_DIGITAL_ARCHIVES_URL },
      { section: 'Research & Copies', title: 'Visiting & Copy Requests (DPA)', url: DE_COPY_REQUEST_URL },
    ];
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        source_url: DE_DIGITAL_ARCHIVES_URL,
        portal_url: DE_SYDNEYPLUS_PORTAL_URL,
        offline,
        filter: filter ?? null,
        county: county ?? null,
        count: guides.length,
        guides,
        colonial_deed_probate_fallback: fallback,
      }),
    };
  }

  const lines: string[] = [
    `Delaware Digital Archives Guides: ${guides.length} link(s)${filter ? ` matching "${filter}"` : ''}`,
  ];
  for (const g of guides) {
    lines.push(`- [${g.section}] ${g.title}`);
    lines.push(`  ${g.url}`);
  }
  lines.push(`Colonial Deed & Probate Fallback: ${fallback.recommended_for_county ?? fallback.summary}`);
  lines.push(`  DPA Copy Requests:       ${fallback.copy_request_url}`);
  lines.push(`  FamilySearch New Castle: ${fallback.familysearch_new_castle_catalog_url}`);
  lines.push(`  FamilySearch Kent:       ${fallback.familysearch_kent_catalog_url}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runDeArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDeArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runDeSearch(rest, ctx);
      case 'guides':
        return await runDeGuides(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom de-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
