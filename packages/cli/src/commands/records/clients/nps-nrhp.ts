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
import { DEFAULT_USER_AGENT, httpGetJson, type UrlSecurityPolicy } from '../runtime/http.js';
import { collapseWhitespace } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const NPS_NPGALLERY_BASE = 'https://npgallery.nps.gov';
export const NPS_NPGALLERY_SEARCH_URL = `${NPS_NPGALLERY_BASE}/Search`;

const NPS_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['npgallery.nps.gov'],
  blockPrivateIps: true,
};

interface StateFipsEntry {
  readonly code: string;
  readonly name: string;
  readonly fips: number;
}

const US_STATE_FIPS_ENTRIES: readonly StateFipsEntry[] = [
  { code: 'AL', name: 'Alabama', fips: 1 },
  { code: 'AK', name: 'Alaska', fips: 2 },
  { code: 'AZ', name: 'Arizona', fips: 4 },
  { code: 'AR', name: 'Arkansas', fips: 5 },
  { code: 'CA', name: 'California', fips: 6 },
  { code: 'CO', name: 'Colorado', fips: 8 },
  { code: 'CT', name: 'Connecticut', fips: 9 },
  { code: 'DE', name: 'Delaware', fips: 10 },
  { code: 'DC', name: 'District of Columbia', fips: 11 },
  { code: 'FL', name: 'Florida', fips: 12 },
  { code: 'GA', name: 'Georgia', fips: 13 },
  { code: 'HI', name: 'Hawaii', fips: 15 },
  { code: 'ID', name: 'Idaho', fips: 16 },
  { code: 'IL', name: 'Illinois', fips: 17 },
  { code: 'IN', name: 'Indiana', fips: 18 },
  { code: 'IA', name: 'Iowa', fips: 19 },
  { code: 'KS', name: 'Kansas', fips: 20 },
  { code: 'KY', name: 'Kentucky', fips: 21 },
  { code: 'LA', name: 'Louisiana', fips: 22 },
  { code: 'ME', name: 'Maine', fips: 23 },
  { code: 'MD', name: 'Maryland', fips: 24 },
  { code: 'MA', name: 'Massachusetts', fips: 25 },
  { code: 'MI', name: 'Michigan', fips: 26 },
  { code: 'MN', name: 'Minnesota', fips: 27 },
  { code: 'MS', name: 'Mississippi', fips: 28 },
  { code: 'MO', name: 'Missouri', fips: 29 },
  { code: 'MT', name: 'Montana', fips: 30 },
  { code: 'NE', name: 'Nebraska', fips: 31 },
  { code: 'NV', name: 'Nevada', fips: 32 },
  { code: 'NH', name: 'New Hampshire', fips: 33 },
  { code: 'NJ', name: 'New Jersey', fips: 34 },
  { code: 'NM', name: 'New Mexico', fips: 35 },
  { code: 'NY', name: 'New York', fips: 36 },
  { code: 'NC', name: 'North Carolina', fips: 37 },
  { code: 'ND', name: 'North Dakota', fips: 38 },
  { code: 'OH', name: 'Ohio', fips: 39 },
  { code: 'OK', name: 'Oklahoma', fips: 40 },
  { code: 'OR', name: 'Oregon', fips: 41 },
  { code: 'PA', name: 'Pennsylvania', fips: 42 },
  { code: 'RI', name: 'Rhode Island', fips: 44 },
  { code: 'SC', name: 'South Carolina', fips: 45 },
  { code: 'SD', name: 'South Dakota', fips: 46 },
  { code: 'TN', name: 'Tennessee', fips: 47 },
  { code: 'TX', name: 'Texas', fips: 48 },
  { code: 'UT', name: 'Utah', fips: 49 },
  { code: 'VT', name: 'Vermont', fips: 50 },
  { code: 'VA', name: 'Virginia', fips: 51 },
  { code: 'WA', name: 'Washington', fips: 53 },
  { code: 'WV', name: 'West Virginia', fips: 54 },
  { code: 'WI', name: 'Wisconsin', fips: 55 },
  { code: 'WY', name: 'Wyoming', fips: 56 },
  { code: 'AS', name: 'American Samoa', fips: 60 },
  { code: 'GU', name: 'Guam', fips: 66 },
  { code: 'MP', name: 'Northern Mariana Islands', fips: 69 },
  { code: 'PR', name: 'Puerto Rico', fips: 72 },
  { code: 'VI', name: 'Virgin Islands', fips: 78 },
];

const STATE_BY_LOOKUP = new Map<string, StateFipsEntry>();
for (const entry of US_STATE_FIPS_ENTRIES) {
  STATE_BY_LOOKUP.set(entry.code.toLowerCase(), entry);
  STATE_BY_LOOKUP.set(entry.name.toLowerCase(), entry);
  STATE_BY_LOOKUP.set(String(entry.fips), entry);
  STATE_BY_LOOKUP.set(String(entry.fips).padStart(2, '0'), entry);
}

export type NpsSearchOperand =
  | {
      readonly Term: string;
      readonly ContainsType: 'AllWords' | 'AnyWords' | 'Phrase';
      readonly Attribute: string;
    }
  | {
      readonly Term: string;
      readonly MatchType: 'Exact';
      readonly Attribute: string;
    }
  | {
      readonly LeftOperand: NpsSearchOperand;
      readonly RightOperand: NpsSearchOperand;
      readonly Operator: 'AND' | 'OR';
    };

export interface NpsNrhpSearchPayload {
  readonly SearchType: 'NRHP';
  readonly Branding: 'NRHP';
  readonly Page: number;
  readonly PageSize: number;
  readonly Action: 'Search';
  readonly SortTerms: readonly { readonly Term: string; readonly Ascending: boolean }[];
  readonly Operand?: NpsSearchOperand | undefined;
}

export interface NpsNrhpRecord {
  readonly reference_number: string;
  readonly title: string;
  readonly state: string | null;
  readonly county: string | null;
  readonly specific_location: string | null;
  readonly listed_date: string | null;
  readonly asset_type: string | null;
  readonly detail_url: string;
  readonly pdf_url: string | null;
  readonly photo_url: string | null;
  readonly citation: string;
}

export interface NpsNrhpSearchResult {
  readonly query: string;
  readonly state: string | null;
  readonly county: string | null;
  readonly total_count: number;
  readonly page: number;
  readonly limit: number;
  readonly results: readonly NpsNrhpRecord[];
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  find: 'search',
  get: 'ref',
  lookup: 'ref',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Property name search terms.',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'STATE',
    help: 'U.S. state or territory (2-letter code, full name, or FIPS code).',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'County/parish/borough name filter (applied case-insensitively).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum NRHP records to return (1..100, default: 10).',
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

const REF_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const REF_SPEC: CommandParseSpec = { options: REF_OPTIONS, allowPositionals: true };

export function renderNpsNrhpRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom nps-nrhp <command> [options]',
    summary: 'Search National Park Service NPGallery / National Register of Historic Places (NRHP).',
    subcommands: [
      {
        name: 'search',
        summary: 'Search NRHP properties by name, state, and county (alias: find).',
      },
      {
        name: 'ref',
        summary: 'Look up a single NRHP listing by reference number (aliases: get, lookup).',
      },
    ],
  });
}

export function resolveUsStateFips(rawState: string): StateFipsEntry {
  const key = collapseWhitespace(rawState).toLowerCase();
  const matched = STATE_BY_LOOKUP.get(key);
  if (!matched) {
    throw new CliValidationError(
      `Unrecognized U.S. state or territory '${rawState}'. Use a 2-letter postal code (e.g. PA, VA), full name, or FIPS code.`
    );
  }
  return matched;
}

export function normalizeCountyFilter(rawCounty: string): string {
  return collapseWhitespace(rawCounty)
    .toLowerCase()
    .replace(/\s+(?:county|parish|borough|census area|municipality)$/i, '')
    .trim();
}

function combineOperands(left: NpsSearchOperand | undefined, right: NpsSearchOperand): NpsSearchOperand {
  if (!left) {
    return right;
  }
  return {
    LeftOperand: left,
    RightOperand: right,
    Operator: 'AND',
  };
}

export function buildNpsNrhpSearchPayload(options: {
  readonly query?: string | undefined;
  readonly referenceNumber?: string | undefined;
  readonly stateEntry?: StateFipsEntry | undefined;
  readonly page: number;
  readonly pageSize: number;
}): NpsNrhpSearchPayload {
  let operand: NpsSearchOperand | undefined;

  if (options.referenceNumber) {
    operand = combineOperands(operand, {
      Term: 'ReferenceNumber',
      MatchType: 'Exact',
      Attribute: options.referenceNumber,
    });
  } else if (options.query) {
    operand = combineOperands(operand, {
      Term: 'Name',
      ContainsType: 'AllWords',
      Attribute: options.query,
    });
  }

  if (options.stateEntry) {
    operand = combineOperands(operand, {
      Term: 'StateAndCounty',
      MatchType: 'Exact',
      Attribute: String(options.stateEntry.fips),
    });
  }

  return {
    SearchType: 'NRHP',
    Branding: 'NRHP',
    Page: options.page,
    PageSize: options.pageSize,
    Action: 'Search',
    SortTerms: [{ Term: 'Name', Ascending: true }],
    ...(operand ? { Operand: operand } : {}),
  };
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  if (typeof val !== 'string') {
    return null;
  }
  const cleaned = collapseWhitespace(val);
  return cleaned.length > 0 ? cleaned : null;
}

function formatStateTitleCase(raw: string): string {
  return raw
    .toLowerCase()
    .split(' ')
    .map((word) => (word === 'of' ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

function extractListedDate(asset: Record<string, unknown>): string | null {
  const createDate = asset['ImageCreateDate'];
  if (isPlainRecord(createDate)) {
    const dateVal = readOptionalString(createDate, 'Date') ?? readOptionalString(createDate, 'Text');
    if (dateVal) {
      return dateVal;
    }
  }
  const dateTime = readOptionalString(asset, 'ImageCreateDateTime');
  if (dateTime) {
    return dateTime.split(' ')[0] ?? dateTime;
  }
  return null;
}

export function formatNpsNrhpCitation(record: {
  readonly title: string;
  readonly referenceNumber: string;
  readonly county: string | null;
  readonly state: string | null;
  readonly listedDate: string | null;
  readonly detailUrl: string;
}): string {
  const locationParts: string[] = [];
  if (record.county) {
    locationParts.push(`${record.county} County`);
  }
  if (record.state) {
    locationParts.push(formatStateTitleCase(record.state));
  }
  const parts: string[] = [`"${record.title}"`, 'National Register of Historic Places'];
  if (record.referenceNumber) {
    parts.push(`Ref. #${record.referenceNumber}`);
  }
  if (locationParts.length > 0) {
    parts.push(locationParts.join(', '));
  }
  if (record.listedDate) {
    parts.push(`listed ${record.listedDate}`);
  }
  parts.push(`National Park Service NPGallery (${record.detailUrl})`);
  return `${parts.join(', ')}.`;
}

export function parseNpsNrhpAsset(rawAsset: unknown): NpsNrhpRecord | null {
  if (!isPlainRecord(rawAsset)) {
    return null;
  }
  const refNum =
    readOptionalString(rawAsset, 'NRHP_ID') ??
    readOptionalString(rawAsset, 'ReferenceNumber') ??
    readOptionalString(rawAsset, 'AssetID') ??
    '';
  const title = readOptionalString(rawAsset, 'Title');
  if (!refNum && !title) {
    return null;
  }

  const locations = Array.isArray(rawAsset['Locations']) ? rawAsset['Locations'] : [];
  const primaryLoc = isPlainRecord(locations[0]) ? locations[0] : {};
  const state = readOptionalString(primaryLoc, 'StateName');
  const county = readOptionalString(primaryLoc, 'CountyName');
  const specificLocation = readOptionalString(primaryLoc, 'SpecificLocation');

  const nrhpId = readOptionalString(rawAsset, 'NRHP_ID') ?? readOptionalString(rawAsset, 'ReferenceNumber');
  const assetId = readOptionalString(rawAsset, 'AssetID');
  const textAssetId = readOptionalString(rawAsset, 'TextAssetID') ?? assetId;
  const photoAssetId =
    readOptionalString(rawAsset, 'PhotoAssetID') ?? readOptionalString(rawAsset, 'PairedAssetID');

  const detailUrl = nrhpId
    ? `${NPS_NPGALLERY_BASE}/AssetDetail/NRIS/${encodeURIComponent(nrhpId)}`
    : `${NPS_NPGALLERY_BASE}/AssetDetail/${encodeURIComponent(assetId ?? refNum)}`;
  const pdfUrl = textAssetId ? `${NPS_NPGALLERY_BASE}/GetAsset/${encodeURIComponent(textAssetId)}` : null;
  const photoUrl = photoAssetId ? `${NPS_NPGALLERY_BASE}/GetAsset/${encodeURIComponent(photoAssetId)}` : null;
  const listedDate = extractListedDate(rawAsset);
  const resolvedTitle = title ?? '(untitled NRHP property)';

  const citation = formatNpsNrhpCitation({
    title: resolvedTitle,
    referenceNumber: nrhpId ?? refNum,
    county,
    state,
    listedDate,
    detailUrl,
  });

  return {
    reference_number: nrhpId ?? refNum,
    title: resolvedTitle,
    state,
    county,
    specific_location: specificLocation,
    listed_date: listedDate,
    asset_type: readOptionalString(rawAsset, 'AssetType'),
    detail_url: detailUrl,
    pdf_url: pdfUrl,
    photo_url: photoUrl,
    citation,
  };
}

export function parseNpsNrhpSearchResponse(
  payload: unknown,
  options: {
    readonly query: string;
    readonly state: string | null;
    readonly county: string | null;
    readonly page: number;
    readonly limit: number;
  }
): NpsNrhpSearchResult {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError('NPS NPGallery returned non-object JSON.');
  }
  const errMsg = readOptionalString(payload, 'ErrorMessage');
  if (errMsg) {
    throw new RecordRuntimeError(`NPS NPGallery API error: ${errMsg}`);
  }
  if (!Array.isArray(payload['Results'])) {
    throw new RecordRuntimeError('NPS NPGallery returned an unexpected JSON response shape.');
  }

  const normalizedCounty = options.county ? normalizeCountyFilter(options.county) : null;
  const rawResults = payload['Results'];
  const parsedRecords: NpsNrhpRecord[] = [];
  for (const row of rawResults) {
    if (!isPlainRecord(row)) {
      continue;
    }
    const record = parseNpsNrhpAsset(row['Asset']);
    if (!record) {
      continue;
    }
    if (normalizedCounty) {
      const recordCounty = record.county ? normalizeCountyFilter(record.county) : '';
      if (!recordCounty?.includes(normalizedCounty)) {
        continue;
      }
    }
    parsedRecords.push(record);
    if (parsedRecords.length >= options.limit) {
      break;
    }
  }

  const serverCount =
    typeof payload['ResultCount'] === 'number' && Number.isFinite(payload['ResultCount'])
      ? payload['ResultCount']
      : rawResults.length;

  return {
    query: options.query,
    state: options.state,
    county: options.county,
    total_count: normalizedCounty ? parsedRecords.length : serverCount,
    page: options.page,
    limit: options.limit,
    results: parsedRecords,
  };
}

function resolveSearchQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((part) => part.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError(
      'Missing search query. Example: kinloom nps-nrhp search "Courthouse" --state PA'
    );
  }
  return query;
}

async function runNpsNrhpSearch(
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
            'kinloom nps-nrhp search [QUERY...] [--state STATE] [--county COUNTY] [--limit N] [--page N] [--json]',
          summary: 'Search the NPS NPGallery National Register of Historic Places (NRHP) JSON API.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = resolveSearchQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const rawState = getStringOption(parsed, 'state');
  const rawCounty = getStringOption(parsed, 'county')?.trim() || undefined;
  const stateEntry = rawState ? resolveUsStateFips(rawState) : undefined;
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const fetchPageSize = rawCounty ? Math.min(100, Math.max(limit * 5, 50)) : limit;
  const body = buildNpsNrhpSearchPayload({
    query,
    stateEntry,
    page,
    pageSize: fetchPageSize,
  });

  const { data } = await httpGetJson(NPS_NPGALLERY_SEARCH_URL, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    urlPolicy: NPS_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const result = parseNpsNrhpSearchResponse(data, {
    query,
    state: stateEntry?.name ?? null,
    county: rawCounty ?? null,
    page,
    limit,
  });

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const filterNote = [result.county ? `${result.county} County` : null, result.state]
    .filter(Boolean)
    .join(', ');
  const lines: string[] = [
    `NPS NRHP: ${result.total_count} listing(s) for "${result.query}"${filterNote ? ` (${filterNote})` : ''} (showing ${result.results.length})`,
  ];
  for (const item of result.results) {
    const loc = [item.county ? `${item.county} County` : null, item.state].filter(Boolean).join(', ');
    lines.push(
      `- [${item.reference_number}] ${item.title}${loc ? ` | ${loc}` : ''}${item.listed_date ? ` | listed ${item.listed_date}` : ''}`
    );
    if (item.specific_location) {
      lines.push(`  Location: ${item.specific_location}`);
    }
    lines.push(`  Detail: ${item.detail_url}`);
    if (item.pdf_url) {
      lines.push(`  PDF: ${item.pdf_url}`);
    }
    if (item.photo_url) {
      lines.push(`  Photo: ${item.photo_url}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNpsNrhpRef(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, REF_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom nps-nrhp ref <NRHP_REF_NUMBER> [--json]',
          summary: 'Look up a single NRHP listing by its Reference Number.',
          options: REF_OPTIONS,
        })
      ),
    };
  }

  const refNum = (parsed.positionals[0] ?? '').trim();
  if (!refNum || !/^[A-Za-z0-9-]+$/.test(refNum)) {
    throw new CliValidationError(
      `Invalid NRHP reference number '${refNum}'. Example: kinloom nps-nrhp ref 71000702`
    );
  }
  const asJson = getBooleanOption(parsed, 'asJson');

  const body = buildNpsNrhpSearchPayload({
    referenceNumber: refNum,
    page: 1,
    pageSize: 5,
  });

  const { data } = await httpGetJson(NPS_NPGALLERY_SEARCH_URL, {
    method: 'POST',
    userAgent: DEFAULT_USER_AGENT,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    urlPolicy: NPS_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const parsedResult = parseNpsNrhpSearchResponse(data, {
    query: refNum,
    state: null,
    county: null,
    page: 1,
    limit: 5,
  });
  const record = parsedResult.results[0];
  if (!record) {
    throw new RecordRuntimeError(`NPS NRHP listing not found for reference number: ${refNum}`);
  }

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, record) };
  }

  const lines: string[] = [
    `${record.title} [NRHP #${record.reference_number}]`,
    `Location: ${[record.specific_location, record.county ? `${record.county} County` : null, record.state].filter(Boolean).join(' | ') || 'unknown'}`,
    `Listed: ${record.listed_date ?? 'unknown'}`,
    `Detail URL: ${record.detail_url}`,
  ];
  if (record.pdf_url) {
    lines.push(`PDF URL: ${record.pdf_url}`);
  }
  if (record.photo_url) {
    lines.push(`Photo URL: ${record.photo_url}`);
  }
  lines.push(`Citation: ${record.citation}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runNpsNrhpCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderNpsNrhpRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runNpsNrhpSearch(rest, ctx);
      case 'ref':
        return await runNpsNrhpRef(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom nps-nrhp --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
