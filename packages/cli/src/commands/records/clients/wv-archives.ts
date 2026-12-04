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
import { httpRequest, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../runtime/parse.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const WV_VRR_BASE = 'https://archive.wvculture.org/vrr';

export const WV_BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const WV_VRR_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['archive.wvculture.org'],
  blockPrivateIps: true,
};

export type WvRecordType = 'births' | 'deaths' | 'marriages';

export interface WvVitalRecord {
  readonly record_type: WvRecordType;
  readonly id: string | null;
  readonly result_number: number | null;
  readonly name: string;
  readonly groom: string | null;
  readonly bride: string | null;
  readonly date: string | null;
  readonly county: string | null;
  readonly detail_url: string | null;
  readonly image_url: string | null;
  readonly image_size: string | null;
}

export interface WvParsedResults {
  readonly total: number | null;
  readonly results: readonly WvVitalRecord[];
}

export interface WvSearchQuery {
  readonly recordType: WvRecordType;
  readonly surname?: string | undefined;
  readonly given?: string | undefined;
  readonly brideSurname?: string | undefined;
  readonly brideGiven?: string | undefined;
  readonly county?: string | undefined;
  readonly year?: string | undefined;
  readonly plusMinus?: number | undefined;
  readonly similar?: boolean | undefined;
  readonly limit: number;
}

interface WvEndpointMeta {
  readonly searchPage: string;
  readonly resultsPage: string;
  readonly tableId: string;
  readonly label: string;
}

const WV_ENDPOINTS: Readonly<Record<WvRecordType, WvEndpointMeta>> = {
  births: {
    searchPage: 'va_bcsearch.aspx',
    resultsPage: 'va_bcresults.aspx',
    tableId: 'VABirthsDataGrid',
    label: 'WV Birth Records',
  },
  deaths: {
    searchPage: 'va_dcsearch.aspx',
    resultsPage: 'va_dcresults.aspx',
    tableId: 'VADeathsDataGrid',
    label: 'WV Death Records',
  },
  marriages: {
    searchPage: 'va_mcsearch.aspx',
    resultsPage: 'va_mcresults.aspx',
    tableId: 'VAMarriageDataGrid',
    label: 'WV Marriage Records',
  },
};

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  birth: 'births',
  bc: 'births',
  death: 'deaths',
  dc: 'deaths',
  marriage: 'marriages',
  mc: 'marriages',
};

const COMMON_VITAL_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'surname',
    kind: 'string',
    flags: ['--surname', '--last', '-s'],
    metavar: 'NAME',
    help: 'Surname (or groom surname for marriages).',
  },
  {
    key: 'given',
    kind: 'string',
    flags: ['--given', '--first', '-g'],
    metavar: 'NAME',
    help: 'Given name (or groom given name for marriages).',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county', '-c'],
    metavar: 'COUNTY',
    help: 'West Virginia county filter (default: All).',
  },
  {
    key: 'year',
    kind: 'string',
    flags: ['--year', '-y'],
    metavar: 'YYYY',
    help: '4-digit event year filter (default: All).',
  },
  {
    key: 'plusMinus',
    kind: 'integer',
    flags: ['--plus-minus'],
    min: 0,
    max: 5,
    metavar: 'N',
    help: 'Year +/- variance (0..5; 0 means Exact).',
  },
  {
    key: 'similar',
    kind: 'boolean',
    flags: ['--similar'],
    help: 'Use phonetic/similar surname matching instead of exact.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 25,
    metavar: 'N',
    help: 'Maximum rows to return (1..100, default: 25).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const MARRIAGE_OPTIONS: readonly OptionSpec[] = [
  ...COMMON_VITAL_OPTIONS,
  {
    key: 'brideSurname',
    kind: 'string',
    flags: ['--bride-surname'],
    metavar: 'NAME',
    help: 'Bride surname filter (marriages only).',
  },
  {
    key: 'brideGiven',
    kind: 'string',
    flags: ['--bride-given'],
    metavar: 'NAME',
    help: 'Bride given name filter (marriages only).',
  },
];

const BIRTH_DEATH_SPEC: CommandParseSpec = { options: COMMON_VITAL_OPTIONS, allowPositionals: true };
const MARRIAGE_SPEC: CommandParseSpec = { options: MARRIAGE_OPTIONS, allowPositionals: true };

export function renderWvArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom wv-archives <command> [options]',
    summary: 'Search West Virginia Vital Research Records (births, deaths, marriages).',
    subcommands: [
      { name: 'births', summary: 'Search WV birth certificates and registers (aliases: birth, bc).' },
      { name: 'deaths', summary: 'Search WV death certificates and registers (aliases: death, dc).' },
      { name: 'marriages', summary: 'Search WV marriage registers and licenses (aliases: marriage, mc).' },
    ],
  });
}

function validateYear(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid --year value '${raw}' (expected 4-digit YYYY).`);
  }
  return trimmed;
}

function chooseNumRec(limit: number): string {
  if (limit <= 25) {
    return '25';
  }
  if (limit <= 50) {
    return '50';
  }
  return '100';
}

export function buildWvVrrUrls(query: WvSearchQuery): {
  readonly searchFormUrl: string;
  readonly resultsUrl: string;
} {
  const meta = WV_ENDPOINTS[query.recordType];
  const surname = query.surname?.trim() ?? '';
  const given = query.given?.trim() ?? '';
  const brideSurname = query.brideSurname?.trim() ?? '';
  const brideGiven = query.brideGiven?.trim() ?? '';
  const county = query.county?.trim() || 'All';
  const year = validateYear(query.year) ?? 'All';
  const hasAnyFilter =
    surname.length > 0 ||
    given.length > 0 ||
    brideSurname.length > 0 ||
    brideGiven.length > 0 ||
    county !== 'All' ||
    year !== 'All';

  if (!hasAnyFilter) {
    throw new CliValidationError(
      `At least one search filter is required (--surname, --given, --county, or --year). Example: kinloom wv-archives ${query.recordType} --surname Mercer`
    );
  }

  const plusMinus = query.plusMinus !== undefined && query.plusMinus > 0 ? String(query.plusMinus) : 'Exact';
  const searchMode = query.similar ? 'Similar' : 'Exact';
  const numRec = chooseNumRec(query.limit);

  const params = new URLSearchParams();
  if (query.recordType === 'marriages') {
    params.set('GroomsLastName', surname);
    params.set('GroomsFirstName', given);
    params.set('BridesLastName', brideSurname);
    params.set('BridesFirstName', brideGiven);
  } else {
    params.set('LastName', surname);
    params.set('FirstName', given);
    if (query.recordType === 'births') {
      params.set('Gender', 'NA');
    }
  }
  params.set('County', county);
  params.set('Year', year);
  params.set('PlusMinus', plusMinus);
  params.set('Search', searchMode);
  params.set('NumRec', numRec);

  return {
    searchFormUrl: `${WV_VRR_BASE}/${meta.searchPage}`,
    resultsUrl: `${WV_VRR_BASE}/${meta.resultsPage}?${params.toString()}`,
  };
}

function resolveVrrUrl(href: string | undefined): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed || trimmed.toLowerCase().startsWith('javascript:')) {
    return null;
  }
  try {
    return new URL(trimmed, `${WV_VRR_BASE}/`).toString();
  } catch {
    return null;
  }
}

function extractRecordId(detailUrl: string | null, imageUrl: string | null): string | null {
  for (const candidate of [detailUrl, imageUrl]) {
    if (!candidate) {
      continue;
    }
    try {
      const id = new URL(candidate).searchParams.get('Id');
      if (id?.trim()) {
        return id.trim();
      }
    } catch {
      // Ignore malformed candidate URL.
    }
  }
  return null;
}

export function parseWvVrrResultsHtml(
  html: string,
  recordType: WvRecordType,
  limit: number
): WvParsedResults {
  const totalMatch =
    /(?:found|total|matching)\s+([\d,]+)\s+(?:records?|results?)|([\d,]+)\s+(?:records?|results?)\s+found/i.exec(
      html
    );
  const rawTotal = totalMatch?.[1] ?? totalMatch?.[2];
  const total = rawTotal ? Number.parseInt(rawTotal.replace(/,/g, ''), 10) : null;

  const $ = loadHtml(html);
  const meta = WV_ENDPOINTS[recordType];
  let table = $(`table#${meta.tableId}`);
  if (table.length === 0) {
    table = $('table[id$="DataGrid"]').first();
  }

  const results: WvVitalRecord[] = [];
  if (table.length === 0) {
    return { total, results };
  }

  table.find('tr').each((rowIdx, trEl) => {
    if (results.length >= limit || rowIdx === 0) {
      return;
    }
    const cells = $(trEl).find('td');
    if (recordType === 'marriages') {
      if (cells.length < 6) {
        return;
      }
      const numText = collapseWhitespace(cells.eq(0).text());
      const resultNumber = /^\d+$/.test(numText) ? Number.parseInt(numText, 10) : null;
      const groomCell = cells.eq(1);
      const brideCell = cells.eq(2);
      const groom = collapseWhitespace(groomCell.text()) || null;
      const bride = collapseWhitespace(brideCell.text()) || null;
      const date = collapseWhitespace(cells.eq(3).text()) || null;
      const county = collapseWhitespace(cells.eq(4).text()) || null;
      const imgCell = cells.eq(5);
      const detailUrl =
        resolveVrrUrl(groomCell.find('a[href]').first().attr('href')) ??
        resolveVrrUrl(brideCell.find('a[href]').first().attr('href'));
      const imageAnchor = imgCell.find('a[href]').first();
      const imageUrl = resolveVrrUrl(imageAnchor.attr('href'));
      const imageSize = collapseWhitespace(imgCell.text()) || null;
      const combinedName = [groom, bride].filter(Boolean).join(' & ') || '(unnamed)';

      results.push({
        record_type: recordType,
        id: extractRecordId(detailUrl, imageUrl),
        result_number: resultNumber,
        name: combinedName,
        groom,
        bride,
        date,
        county,
        detail_url: detailUrl,
        image_url: imageUrl,
        image_size: imageSize,
      });
      return;
    }

    if (cells.length < 5) {
      return;
    }
    const numText = collapseWhitespace(cells.eq(0).text());
    const resultNumber = /^\d+$/.test(numText) ? Number.parseInt(numText, 10) : null;
    const nameCell = cells.eq(1);
    const name = collapseWhitespace(nameCell.text()) || '(unnamed)';
    const date = collapseWhitespace(cells.eq(2).text()) || null;
    const county = collapseWhitespace(cells.eq(3).text()) || null;
    const imgCell = cells.eq(4);
    const detailUrl = resolveVrrUrl(nameCell.find('a[href]').first().attr('href'));
    const imageUrl = resolveVrrUrl(imgCell.find('a[href]').first().attr('href'));
    const imageSize = collapseWhitespace(imgCell.text()) || null;

    results.push({
      record_type: recordType,
      id: extractRecordId(detailUrl, imageUrl),
      result_number: resultNumber,
      name,
      groom: null,
      bride: null,
      date,
      county,
      detail_url: detailUrl,
      image_url: imageUrl,
      image_size: imageSize,
    });
  });

  return { total, results };
}

async function runWvVitalSearch(
  recordType: WvRecordType,
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const isMarriage = recordType === 'marriages';
  const spec = isMarriage ? MARRIAGE_SPEC : BIRTH_DEATH_SPEC;
  const parsed = parseCommandArgs(argv, spec);
  const meta = WV_ENDPOINTS[recordType];

  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: isMarriage
            ? 'kinloom wv-archives marriages [SURNAME] [--surname NAME] [--given NAME] [--bride-surname NAME] [--bride-given NAME] [--county NAME] [--year YYYY] [--limit N] [--json]'
            : `kinloom wv-archives ${recordType} [SURNAME] [--surname NAME] [--given NAME] [--county NAME] [--year YYYY] [--limit N] [--json]`,
          summary: `Search ${meta.label} at West Virginia Vital Research Records (${WV_VRR_BASE}/${meta.searchPage}).`,
          options: isMarriage ? MARRIAGE_OPTIONS : COMMON_VITAL_OPTIONS,
        })
      ),
    };
  }

  const positionalSurname =
    parsed.positionals
      .map((p) => p.trim())
      .filter(Boolean)
      .join(' ') || undefined;
  const surname = getStringOption(parsed, 'surname') ?? positionalSurname;
  const given = getStringOption(parsed, 'given');
  const brideSurname = isMarriage ? getStringOption(parsed, 'brideSurname') : undefined;
  const brideGiven = isMarriage ? getStringOption(parsed, 'brideGiven') : undefined;
  const county = getStringOption(parsed, 'county');
  const year = getStringOption(parsed, 'year');
  const plusMinus = getNumberOption(parsed, 'plusMinus');
  const similar = getBooleanOption(parsed, 'similar');
  const limit = getNumberOption(parsed, 'limit') ?? 25;
  const asJson = getBooleanOption(parsed, 'asJson');

  const { searchFormUrl, resultsUrl } = buildWvVrrUrls({
    recordType,
    surname,
    given,
    brideSurname,
    brideGiven,
    county,
    year,
    plusMinus,
    similar,
    limit,
  });

  const resp = await httpRequest(resultsUrl, {
    userAgent: WV_BROWSER_USER_AGENT,
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      Referer: searchFormUrl,
    },
    urlPolicy: WV_VRR_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(`${meta.label} returned HTTP ${resp.status} for ${resultsUrl}`);
  }

  const html = resp.bytes.toString('utf8');
  const { total, results } = parseWvVrrResultsHtml(html, recordType, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        record_type: recordType,
        search_form_url: searchFormUrl,
        results_url: resultsUrl,
        total,
        count: results.length,
        results,
      }),
    };
  }

  const headerCount = total !== null ? `${total} total (${results.length} shown)` : `${results.length} shown`;
  const lines: string[] = [`${meta.label}: ${headerCount}`];
  for (const row of results) {
    const details = [row.date, row.county, row.image_size].filter(Boolean).join(' | ');
    lines.push(`- ${row.name}${details ? ` | ${details}` : ''}`);
    if (row.detail_url) {
      lines.push(`  Record: ${row.detail_url}`);
    }
    if (row.image_url) {
      lines.push(`  Scan:   ${row.image_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runWvArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderWvArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'births':
        return await runWvVitalSearch('births', rest, ctx);
      case 'deaths':
        return await runWvVitalSearch('deaths', rest, ctx);
      case 'marriages':
        return await runWvVitalSearch('marriages', rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom wv-archives --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
