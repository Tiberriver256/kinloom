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
import { isBrokenPipeError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const DPLA_API_BASE = 'https://api.dp.la/v2/items';
export const DPLA_WEB_BASE = 'https://dp.la';
export const DPLA_KEY_DOCS_URL = 'https://pro.dp.la/developers/api-codex';

const DPLA_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['api.dp.la'],
  blockPrivateIps: true,
};

export const DPLA_HUB_ALIASES: Readonly<Record<string, string>> = {
  calisphere: 'Calisphere',
  michigan: 'Michigan Service Hub',
  'michigan service hub': 'Michigan Service Hub',
  'digital commonwealth': 'Digital Commonwealth',
  massachusetts: 'Digital Commonwealth',
  empire: 'Empire State Digital Network',
  'empire state digital network': 'Empire State Digital Network',
  ohio: 'Ohio Digital Network',
  'ohio digital network': 'Ohio Digital Network',
  minnesota: 'Minnesota Digital Library',
  'minnesota digital library': 'Minnesota Digital Library',
  texas: 'The Portal to Texas History',
  'portal to texas history': 'The Portal to Texas History',
  smithsonian: 'Smithsonian Institution',
  nara: 'National Archives and Records Administration',
  hathitrust: 'HathiTrust',
};

const US_STATE_NAMES: Readonly<Record<string, string>> = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
};

export interface DplaItemRecord {
  readonly id: string;
  readonly title: string;
  readonly creators: readonly string[];
  readonly date_display: string | null;
  readonly hub: string | null;
  readonly data_provider: string | null;
  readonly states: readonly string[];
  readonly types: readonly string[];
  readonly subjects: readonly string[];
  readonly description: string | null;
  readonly rights: string | null;
  readonly is_shown_at: string | null;
  readonly thumbnail_url: string | null;
  readonly dpla_url: string;
  readonly citation: string;
}

export interface DplaSearchResult {
  readonly query: string;
  readonly count: number;
  readonly page: number;
  readonly limit: number;
  readonly web_url: string;
  readonly results: readonly DplaItemRecord[];
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  find: 'search',
  get: 'item',
  show: 'item',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'hub',
    kind: 'string',
    flags: ['--hub'],
    metavar: 'HUB',
    help: 'DPLA service hub filter (e.g. Calisphere, Michigan Service Hub, Digital Commonwealth, Empire State Digital Network, Ohio Digital Network).',
  },
  {
    key: 'state',
    kind: 'string',
    flags: ['--state'],
    metavar: 'STATE',
    help: 'U.S. state name or 2-letter postal code filter.',
  },
  {
    key: 'startYear',
    kind: 'string',
    flags: ['--start-year'],
    metavar: 'YYYY',
    help: 'Earliest item year (4 digits, inclusive).',
  },
  {
    key: 'endYear',
    kind: 'string',
    flags: ['--end-year'],
    metavar: 'YYYY',
    help: 'Latest item year (4 digits, inclusive).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 100,
    default: 10,
    metavar: 'N',
    help: 'Maximum items to return (1..100, default: 10).',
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
  {
    key: 'apiKey',
    kind: 'string',
    flags: ['--api-key'],
    metavar: 'KEY',
    help: 'DPLA API v2 key (defaults to DPLA_API_KEY env var; never logged or printed).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const ITEM_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'apiKey',
    kind: 'string',
    flags: ['--api-key'],
    metavar: 'KEY',
    help: 'DPLA API v2 key (defaults to DPLA_API_KEY env var; never logged or printed).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const ITEM_SPEC: CommandParseSpec = { options: ITEM_OPTIONS, allowPositionals: true };

export function renderDplaRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom dpla <command> [options]',
    summary: 'Search and inspect Digital Public Library of America (DPLA) v2 items across U.S. hubs.',
    subcommands: [
      { name: 'search', summary: 'Search DPLA items by query, hub, state, and year range (alias: find).' },
      { name: 'item', summary: 'Fetch a single DPLA item by identifier (aliases: get, show).' },
    ],
    notes: [
      'Authentication:',
      '  Set DPLA_API_KEY in your environment or pass --api-key.',
      '  Request a free key by email: curl -X POST https://api.dp.la/v2/api_key/<your-email>',
      `  Documentation: ${DPLA_KEY_DOCS_URL}`,
    ],
  });
}

export function redactDplaSecret(text: string, apiKey?: string): string {
  let out = text.replace(/([?&]api_key=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  out = out.replace(/(api_key=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  const trimmedKey = apiKey?.trim() ?? '';
  if (trimmedKey.length > 0) {
    out = out.split(trimmedKey).join('[REDACTED]');
    const encoded = encodeURIComponent(trimmedKey);
    if (encoded !== trimmedKey) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out;
}

export function resolveDplaApiKey(cliApiKey: string | undefined, env: NodeJS.ProcessEnv): string {
  const fromCli = cliApiKey?.trim() ?? '';
  if (fromCli.length > 0) {
    return fromCli;
  }
  const fromEnv = env['DPLA_API_KEY']?.trim() ?? '';
  if (fromEnv.length > 0) {
    return fromEnv;
  }
  throw new CliValidationError(
    `Missing DPLA API key. Set DPLA_API_KEY in your environment or pass --api-key <key>. ` +
      `Register a free key by email with: curl -X POST https://api.dp.la/v2/api_key/<your-email> ` +
      `(see ${DPLA_KEY_DOCS_URL}).`
  );
}

export function normalizeDplaHub(rawHub: string | undefined): string | undefined {
  const trimmed = rawHub?.trim() ?? '';
  if (!trimmed) {
    return undefined;
  }
  return DPLA_HUB_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export function normalizeDplaState(rawState: string | undefined): string | undefined {
  const trimmed = rawState?.trim() ?? '';
  if (!trimmed) {
    return undefined;
  }
  const upper = trimmed.toUpperCase();
  return US_STATE_NAMES[upper] ?? trimmed;
}

function validateYear(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new CliValidationError(`Invalid ${flag} value '${value}' (expected 4-digit YYYY).`);
  }
  return trimmed;
}

export function buildDplaSearchParams(options: {
  readonly query: string;
  readonly hub?: string | undefined;
  readonly state?: string | undefined;
  readonly startYear?: string | undefined;
  readonly endYear?: string | undefined;
  readonly limit: number;
  readonly page: number;
}): URLSearchParams {
  const startYear = validateYear(options.startYear, '--start-year');
  const endYear = validateYear(options.endYear, '--end-year');
  if (startYear && endYear && Number.parseInt(startYear, 10) > Number.parseInt(endYear, 10)) {
    throw new CliValidationError(
      `Invalid year range: --start-year (${startYear}) must be <= --end-year (${endYear}).`
    );
  }

  const params = new URLSearchParams({
    q: options.query,
    page_size: String(options.limit),
    page: String(options.page),
  });
  const hub = normalizeDplaHub(options.hub);
  if (hub) {
    params.set('provider.name', hub);
  }
  const state = normalizeDplaState(options.state);
  if (state) {
    params.set('sourceResource.spatial.state', state);
  }
  if (startYear) {
    params.set('sourceResource.date.after', `${startYear}-01-01`);
  }
  if (endYear) {
    params.set('sourceResource.date.before', `${endYear}-12-31`);
  }
  return params;
}

export function buildDplaWebSearchUrl(options: {
  readonly query: string;
  readonly hub?: string | undefined;
  readonly state?: string | undefined;
}): string {
  const params = new URLSearchParams({ q: options.query });
  const hub = normalizeDplaHub(options.hub);
  if (hub) {
    params.set('partner', hub);
  }
  const state = normalizeDplaState(options.state);
  if (state) {
    params.set('state', state);
  }
  return `${DPLA_WEB_BASE}/search?${params.toString()}`;
}

export function validateDplaItemId(rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed || /[/\\?#\s]/.test(trimmed) || trimmed.includes('..')) {
    throw new CliValidationError(
      `Invalid DPLA item id '${rawId}'. Example: kinloom dpla item 335d4334c69819050e1dcce07b7333a4`
    );
  }
  return trimmed;
}

function extractStrings(value: unknown): string[] {
  if (typeof value === 'string') {
    const cleaned = collapseWhitespace(value);
    return cleaned ? [cleaned] : [];
  }
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') {
        const cleaned = collapseWhitespace(item);
        if (cleaned) {
          out.push(cleaned);
        }
      } else if (isPlainRecord(item) && typeof item['name'] === 'string') {
        const cleaned = collapseWhitespace(item['name']);
        if (cleaned) {
          out.push(cleaned);
        }
      }
    }
    return out;
  }
  if (isPlainRecord(value) && typeof value['name'] === 'string') {
    const cleaned = collapseWhitespace(value['name']);
    return cleaned ? [cleaned] : [];
  }
  return [];
}

function extractDateDisplay(value: unknown): string | null {
  if (typeof value === 'string') {
    return collapseWhitespace(value) || null;
  }
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      const cleaned = collapseWhitespace(entry);
      if (cleaned) {
        return cleaned;
      }
      continue;
    }
    if (!isPlainRecord(entry)) {
      continue;
    }
    const display = typeof entry['displayDate'] === 'string' ? collapseWhitespace(entry['displayDate']) : '';
    if (display) {
      return display;
    }
    const begin = typeof entry['begin'] === 'string' ? collapseWhitespace(entry['begin']) : '';
    const end = typeof entry['end'] === 'string' ? collapseWhitespace(entry['end']) : '';
    if (begin && end && begin !== end) {
      return `${begin}-${end}`;
    }
    if (begin || end) {
      return begin || end;
    }
  }
  return null;
}

function extractSpatialStates(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const candidate =
      typeof entry['state'] === 'string'
        ? collapseWhitespace(entry['state'])
        : typeof entry['name'] === 'string'
          ? collapseWhitespace(entry['name'])
          : '';
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      out.push(candidate);
    }
  }
  return out;
}

export function formatDplaCitation(item: {
  readonly title: string;
  readonly creators: readonly string[];
  readonly dateDisplay: string | null;
  readonly dataProvider: string | null;
  readonly hub: string | null;
  readonly dplaUrl: string;
}): string {
  const parts: string[] = [];
  if (item.creators.length > 0) {
    parts.push(item.creators.join('; '));
  }
  parts.push(`"${item.title}"`);
  if (item.dateDisplay) {
    parts.push(item.dateDisplay);
  }
  if (item.dataProvider) {
    parts.push(item.dataProvider);
  }
  if (item.hub && item.hub !== item.dataProvider) {
    parts.push(`via ${item.hub}`);
  }
  parts.push(`Digital Public Library of America (${item.dplaUrl})`);
  return `${parts.join(', ')}.`;
}

export function parseDplaDoc(raw: unknown): DplaItemRecord | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (!id) {
    return null;
  }

  const sr = isPlainRecord(raw['sourceResource']) ? raw['sourceResource'] : {};
  const titles = extractStrings(sr['title']);
  const title = titles[0] ?? '(untitled DPLA item)';
  const creators = extractStrings(sr['creator']);
  const dateDisplay = extractDateDisplay(sr['date']);
  const hub = extractStrings(raw['provider'])[0] ?? null;
  const dataProvider = extractStrings(raw['dataProvider'])[0] ?? null;
  const states = extractSpatialStates(sr['spatial']);
  const types = extractStrings(sr['type']);
  const subjects = extractStrings(sr['subject']);
  const descriptions = extractStrings(sr['description']);
  const rightsList = extractStrings(raw['rights'] ?? sr['rights']);
  const isShownAt =
    typeof raw['isShownAt'] === 'string' && raw['isShownAt'].trim() ? raw['isShownAt'].trim() : null;
  const thumbnailUrl =
    typeof raw['object'] === 'string' && raw['object'].trim() ? raw['object'].trim() : null;
  const dplaUrl = `${DPLA_WEB_BASE}/item/${encodeURIComponent(id)}`;

  const citation = formatDplaCitation({
    title,
    creators,
    dateDisplay,
    dataProvider,
    hub,
    dplaUrl,
  });

  return {
    id,
    title,
    creators,
    date_display: dateDisplay,
    hub,
    data_provider: dataProvider,
    states,
    types,
    subjects,
    description: descriptions[0] ?? null,
    rights: rightsList[0] ?? null,
    is_shown_at: isShownAt,
    thumbnail_url: thumbnailUrl,
    dpla_url: dplaUrl,
    citation,
  };
}

export function parseDplaSearchResponse(
  payload: unknown,
  options: {
    readonly query: string;
    readonly page: number;
    readonly limit: number;
    readonly webUrl: string;
  }
): DplaSearchResult {
  if (!isPlainRecord(payload) || !Array.isArray(payload['docs'])) {
    throw new RecordRuntimeError('DPLA API returned an unexpected JSON response shape.');
  }
  const count =
    typeof payload['count'] === 'number' && Number.isFinite(payload['count'])
      ? payload['count']
      : payload['docs'].length;
  const results: DplaItemRecord[] = [];
  for (const rawDoc of payload['docs'].slice(0, options.limit)) {
    const parsed = parseDplaDoc(rawDoc);
    if (parsed !== null) {
      results.push(parsed);
    }
  }
  return {
    query: options.query,
    count,
    page: options.page,
    limit: options.limit,
    web_url: options.webUrl,
    results,
  };
}

export function parseDplaItemResponse(payload: unknown, requestedId: string): DplaItemRecord {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError('DPLA item lookup returned non-object JSON.');
  }
  if (Array.isArray(payload['docs'])) {
    const first = payload['docs'][0];
    const parsed = parseDplaDoc(first);
    if (parsed !== null) {
      return parsed;
    }
    throw new RecordRuntimeError(`DPLA item not found: ${requestedId}`);
  }
  const single = parseDplaDoc(payload);
  if (single !== null) {
    return single;
  }
  throw new RecordRuntimeError(`DPLA item not found: ${requestedId}`);
}

function resolveSearchQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((part) => part.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom dpla search "Michigan plat map"');
  }
  return query;
}

async function runDplaSearch(
  argv: readonly string[],
  ctx: RecordCommandContext,
  trackKey: (key: string) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom dpla search [QUERY...] [--hub HUB] [--state STATE] [--start-year YYYY] [--end-year YYYY] [--limit N] [--page N] [--api-key KEY] [--json]',
          summary: 'Search the Digital Public Library of America (DPLA) v2 items API.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = resolveSearchQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const hub = getStringOption(parsed, 'hub');
  const state = getStringOption(parsed, 'state');
  const startYear = getStringOption(parsed, 'startYear');
  const endYear = getStringOption(parsed, 'endYear');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const page = getNumberOption(parsed, 'page') ?? 1;
  const asJson = getBooleanOption(parsed, 'asJson');

  const params = buildDplaSearchParams({ query, hub, state, startYear, endYear, limit, page });
  const apiKey = resolveDplaApiKey(getStringOption(parsed, 'apiKey'), ctx.env);
  trackKey(apiKey);

  params.set('api_key', apiKey);
  const requestUrl = `${DPLA_API_BASE}?${params.toString()}`;
  const webUrl = buildDplaWebSearchUrl({ query, hub, state });

  const { data } = await httpGetJson(requestUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: DPLA_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const result = parseDplaSearchResponse(data, { query, page, limit, webUrl });
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `DPLA: ${result.count} item(s) for "${result.query}" (page ${result.page}, showing ${result.results.length})`,
  ];
  for (const item of result.results) {
    const meta = [item.date_display, item.hub, item.data_provider].filter(Boolean).join(' | ');
    lines.push(`- [${item.id}] ${item.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${item.is_shown_at ?? item.dpla_url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runDplaItem(
  argv: readonly string[],
  ctx: RecordCommandContext,
  trackKey: (key: string) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, ITEM_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom dpla item <ID> [--api-key KEY] [--json]',
          summary: 'Fetch full metadata and archival citation for a single DPLA item.',
          options: ITEM_OPTIONS,
        })
      ),
    };
  }

  const rawId = parsed.positionals[0] ?? '';
  const id = validateDplaItemId(rawId);
  const asJson = getBooleanOption(parsed, 'asJson');
  const apiKey = resolveDplaApiKey(getStringOption(parsed, 'apiKey'), ctx.env);
  trackKey(apiKey);

  const requestUrl = `${DPLA_API_BASE}/${encodeURIComponent(id)}?${new URLSearchParams({ api_key: apiKey }).toString()}`;
  const { data } = await httpGetJson(requestUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: DPLA_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const item = parseDplaItemResponse(data, id);
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, item) };
  }

  const lines: string[] = [
    `${item.title} [${item.id}]`,
    `Date: ${item.date_display ?? 'unknown'}`,
    `Hub: ${item.hub ?? 'unknown'}`,
    `Data Provider: ${item.data_provider ?? 'unknown'}`,
  ];
  if (item.creators.length > 0) {
    lines.push(`Creators: ${item.creators.join('; ')}`);
  }
  if (item.states.length > 0) {
    lines.push(`Places: ${item.states.join('; ')}`);
  }
  if (item.is_shown_at) {
    lines.push(`Source URL: ${item.is_shown_at}`);
  }
  lines.push(`DPLA URL: ${item.dpla_url}`);
  lines.push(`Citation: ${item.citation}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runDplaCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  let activeApiKey: string | undefined = ctx.env['DPLA_API_KEY'];
  const trackKey = (key: string): void => {
    activeApiKey = key;
  };
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDplaRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runDplaSearch(rest, ctx, trackKey);
      case 'item':
        return await runDplaItem(rest, ctx, trackKey);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom dpla --help'.`);
    }
  } catch (err: unknown) {
    if (isBrokenPipeError(err)) {
      return { exitCode: 0, bytesOut: 0 };
    }
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeMessage = redactDplaSecret(rawMessage, activeApiKey);
    if (err instanceof CliValidationError) {
      ctx.io.stderr(`Error: ${safeMessage}`);
      return { exitCode: 2, bytesOut: 0 };
    }
    if (err instanceof RecordRuntimeError) {
      ctx.io.stderr(`Error: ${safeMessage}`);
      return { exitCode: err.exitCode, bytesOut: 0 };
    }
    ctx.io.stderr(`Error: ${safeMessage}`);
    return { exitCode: 1, bytesOut: 0 };
  }
};
