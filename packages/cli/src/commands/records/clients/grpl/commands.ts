import fs from 'node:fs';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  mergeSearchQuery,
  type OptionSpec,
  parseCommandArgs,
} from '../../runtime/args.js';
import { atomicWriteFileSync, cachedJsonCall, sha256Hex } from '../../runtime/cache.js';
import { formatStoredCdpTarget, parseCdpTargetSpec } from '../../runtime/cdp.js';
import {
  isPlainRecord,
  resolveEnvCacheTtlHours,
  resolveSafeChildPath,
  resolveUserPathFromContext,
} from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
  GRPL_MAX_BRIDGE_IDLE_TIMEOUT_MS,
  GRPL_MIN_BRIDGE_IDLE_TIMEOUT_MS,
  inspectGrplBridgeStatus,
  startGrplBridgeServer,
  stopGrplBridge,
} from './bridge.js';
import {
  assertAllowedGrplUrl,
  buildGrplSearchUrl,
  detectArchivalMediaMagic,
  parseGrplDetailHtml,
  parseGrplObjectTarget,
  parseGrplSearchHtml,
  sanitizeGrplFilename,
} from './parsers.js';
import {
  loadGrplSession,
  normalizeGrplCookieHeader,
  resolveGrplCacheDir,
  resolveGrplConfigDir,
  saveGrplSession,
} from './session.js';
import {
  createGrplTransport,
  defaultGrplBrowserFactory,
  resolveGrplCdpEndpoint,
  runGrplInteractiveAuth,
} from './transport.js';
import {
  GRPL_DEFAULT_CACHE_TTL_HOURS,
  GRPL_DEFAULT_LIMIT,
  GRPL_DETAIL_TYPES,
  GRPL_MAX_LIMIT,
  GRPL_SEARCH_TYPES,
  type GrplCommandOverrides,
  type GrplDetailType,
  type GrplDownloadFileResult,
  GrplError,
  type GrplObjectDetail,
  type GrplSearchResult,
  type GrplSearchType,
} from './types.js';

const CDP_URL_OPTION: OptionSpec = {
  key: 'cdpUrl',
  kind: 'string',
  flags: ['--cdp-url'],
  metavar: 'URL|auto',
  help: 'Localhost Chrome DevTools Protocol URL or "auto" (reads DevToolsActivePort; or KINLOOM_GRPL_CDP_URL).',
};

const COOKIE_OPTION: OptionSpec = {
  key: 'cookie',
  kind: 'string',
  flags: ['--cookie'],
  metavar: 'COOKIE',
  help: 'Optional collectiveaccess session cookie value or Cookie header (or KINLOOM_GRPL_COOKIE).',
};

const JSON_OPTION: OptionSpec = {
  key: 'asJson',
  kind: 'boolean',
  flags: ['--json'],
  help: 'Emit structured JSON output.',
};

const REFRESH_OPTION: OptionSpec = {
  key: 'refresh',
  kind: 'boolean',
  flags: ['--refresh'],
  help: 'Bypass the SHA-256 disk cache and fetch a fresh page.',
};

const CACHE_DIR_OPTION: OptionSpec = {
  key: 'cacheDir',
  kind: 'string',
  flags: ['--cache-dir'],
  metavar: 'DIR',
  help: 'Override disk cache directory (default: ~/.cache/kinloom-grpl).',
};

const CACHE_TTL_OPTION: OptionSpec = {
  key: 'cacheTtlHours',
  kind: 'number',
  flags: ['--cache-ttl-hours'],
  min: 0,
  metavar: 'HOURS',
  help: `Cache TTL in hours (default: ${GRPL_DEFAULT_CACHE_TTL_HOURS}).`,
};

const AUTH_OPTIONS: readonly OptionSpec[] = [
  CDP_URL_OPTION,
  COOKIE_OPTION,
  { key: 'daemon', kind: 'boolean', flags: ['--daemon'], help: 'Keep a local mode-0600 CDP bridge running.' },
  { key: 'stop', kind: 'boolean', flags: ['--stop'], help: 'Stop any running GRPL CDP bridge daemon.' },
  { key: 'status', kind: 'boolean', flags: ['--status'], help: 'Inspect stored session and bridge status.' },
  {
    key: 'idleMs',
    kind: 'integer',
    flags: ['--idle-ms'],
    min: GRPL_MIN_BRIDGE_IDLE_TIMEOUT_MS,
    max: GRPL_MAX_BRIDGE_IDLE_TIMEOUT_MS,
    default: GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
    metavar: 'MS',
    help: 'Bridge idle timeout in milliseconds (default: 14400000).',
  },
  {
    key: 'timeoutMs',
    kind: 'integer',
    flags: ['--timeout-ms'],
    min: 1_000,
    max: 600_000,
    default: 180_000,
    metavar: 'MS',
    help: 'Interactive authentication wait timeout in milliseconds (default: 180000).',
  },
  JSON_OPTION,
];

const BRIDGE_OPTIONS: readonly OptionSpec[] = [
  CDP_URL_OPTION,
  {
    key: 'idleMs',
    kind: 'integer',
    flags: ['--idle-ms'],
    min: GRPL_MIN_BRIDGE_IDLE_TIMEOUT_MS,
    max: GRPL_MAX_BRIDGE_IDLE_TIMEOUT_MS,
    default: GRPL_DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
    metavar: 'MS',
    help: 'Idle cool-off timeout in milliseconds.',
  },
];

const SEARCH_FILTER_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'type',
    kind: 'string',
    flags: ['--type', '-t'],
    choices: GRPL_SEARCH_TYPES,
    default: 'objects',
    metavar: 'TYPE',
    help: `Search scope (${GRPL_SEARCH_TYPES.join('|')}, default: objects).`,
  },
  {
    key: 'title',
    kind: 'string',
    flags: ['--title'],
    metavar: 'STR',
    help: 'Filter by title (preferred_labels).',
  },
  {
    key: 'idno',
    kind: 'string',
    flags: ['--idno'],
    metavar: 'STR',
    help: 'Filter by identifier / call number.',
  },
  { key: 'date', kind: 'string', flags: ['--date'], metavar: 'STR', help: 'Filter by date string.' },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection'],
    metavar: 'STR',
    help: 'Filter by collection title.',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page', '-p'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based result page number (default: 1).',
  },
];

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  ...SEARCH_FILTER_OPTIONS,
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: GRPL_MAX_LIMIT,
    default: GRPL_DEFAULT_LIMIT,
    metavar: 'N',
    help: `Maximum results to return (1..${GRPL_MAX_LIMIT}, default: ${GRPL_DEFAULT_LIMIT}).`,
  },
  CDP_URL_OPTION,
  COOKIE_OPTION,
  REFRESH_OPTION,
  CACHE_DIR_OPTION,
  CACHE_TTL_OPTION,
  JSON_OPTION,
];

const GET_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'type',
    kind: 'string',
    flags: ['--type', '-t'],
    choices: GRPL_DETAIL_TYPES,
    default: 'objects',
    metavar: 'TYPE',
    help: `Default detail type when given a bare ID (${GRPL_DETAIL_TYPES.join('|')}, default: objects).`,
  },
  CDP_URL_OPTION,
  COOKIE_OPTION,
  REFRESH_OPTION,
  CACHE_DIR_OPTION,
  CACHE_TTL_OPTION,
  JSON_OPTION,
];

const DOWNLOAD_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'outDir',
    kind: 'string',
    flags: ['--out-dir', '-o'],
    default: '.',
    metavar: 'DIR',
    help: 'Directory where verified media files are saved (default: current directory).',
  },
  {
    key: 'index',
    kind: 'integer',
    flags: ['--index'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based media representation index to download (default: 1).',
  },
  {
    key: 'all',
    kind: 'boolean',
    flags: ['--all'],
    help: 'Download all downloadable media representations for the object.',
  },
  {
    key: 'type',
    kind: 'string',
    flags: ['--type', '-t'],
    choices: GRPL_DETAIL_TYPES,
    default: 'objects',
    metavar: 'TYPE',
    help: `Default detail type when given a bare ID (${GRPL_DETAIL_TYPES.join('|')}, default: objects).`,
  },
  CDP_URL_OPTION,
  COOKIE_OPTION,
  REFRESH_OPTION,
  CACHE_DIR_OPTION,
  CACHE_TTL_OPTION,
  JSON_OPTION,
];

const URL_OPTIONS: readonly OptionSpec[] = [...SEARCH_FILTER_OPTIONS, JSON_OPTION];

const AUTH_SPEC: CommandParseSpec = { options: AUTH_OPTIONS, allowPositionals: false };
const BRIDGE_SPEC: CommandParseSpec = { options: BRIDGE_OPTIONS, allowPositionals: false };
const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const GET_SPEC: CommandParseSpec = {
  options: GET_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'object ID or URL',
};
const DOWNLOAD_SPEC: CommandParseSpec = {
  options: DOWNLOAD_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'object ID, detail URL, or media URL',
};
const URL_SPEC: CommandParseSpec = { options: URL_OPTIONS, allowPositionals: true };

export function renderGrplRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom grpl <command> [options]',
    summary:
      'Read-only, human-in-the-loop CDP-bridged CLI for Grand Rapids Public Library Digital Collections (https://digital.grpl.org/).',
    subcommands: [
      {
        name: 'auth',
        summary:
          'Authenticate in a visible Chrome window (/Ban/confirm or Cloudflare) or inspect/stop the local CDP bridge.',
      },
      {
        name: 'search',
        summary: 'Search GRPL objects, publications, collections, or entities with SHA-256 disk caching.',
      },
      {
        name: 'get',
        summary: 'Fetch and parse a GRPL object or publication detail page and its media links.',
      },
      {
        name: 'download',
        summary: 'Download verified archival media (JPEG/PNG/TIFF/PDF) with magic-byte and SHA-256 checks.',
      },
      {
        name: 'url',
        summary: 'Build an offline digital.grpl.org search URL without making network requests.',
      },
    ],
  });
}

function isValidCachedSearchResult(value: unknown): value is GrplSearchResult {
  return (
    isPlainRecord(value) &&
    value['ok'] === true &&
    value['source'] === 'grpl' &&
    Array.isArray(value['items'])
  );
}

function isValidCachedDetailResult(value: unknown): value is GrplObjectDetail {
  return (
    isPlainRecord(value) &&
    value['ok'] === true &&
    value['source'] === 'grpl' &&
    typeof value['objectId'] === 'string' &&
    Array.isArray(value['media'])
  );
}

export async function runGrplAuthSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: GrplCommandOverrides | undefined,
  trackSecret: (s: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, AUTH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom grpl auth [--cdp-url <url|auto>] [--cookie <val>] [--daemon] [--stop] [--status] [--json]',
          summary:
            'Authenticate interactively with digital.grpl.org in a visible browser or manage the local CDP bridge.',
          options: AUTH_OPTIONS,
        })
      ),
    };
  }

  const asJson = getBooleanOption(parsed, 'asJson');
  const stopFlag = getBooleanOption(parsed, 'stop');
  const statusFlag = getBooleanOption(parsed, 'status');
  const daemonFlag = getBooleanOption(parsed, 'daemon');
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const rawCookie = getStringOption(parsed, 'cookie');
  const idleMs = Number(getNumberOption(parsed, 'idleMs'));
  const timeoutMs = Number(getNumberOption(parsed, 'timeoutMs'));
  trackSecret(rawCookie);

  if (stopFlag) {
    const result = await stopGrplBridge(ctx.env);
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, { ok: true, ...result }) };
    }
    const msg = result.stopped
      ? `Stopped GRPL CDP bridge daemon (pid ${String(result.pid)}).`
      : result.cleanedStale
        ? 'Cleaned stale GRPL CDP bridge files.'
        : 'No active GRPL CDP bridge daemon was running.';
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, msg) };
  }

  if (statusFlag) {
    const session = loadGrplSession(ctx.env);
    const bridge = await inspectGrplBridgeStatus(ctx.env);
    const payload = {
      ok: true,
      config_dir: resolveGrplConfigDir(ctx.env),
      has_session: session !== null,
      cdp_url: session?.cdp_url ?? null,
      has_cookie: Boolean(session?.cookie),
      authenticated_at: session?.authenticated_at ?? null,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    const lines = [
      `GRPL session: ${session ? `configured (${session.authenticated_at})` : 'not configured'}`,
      `CDP target: ${session?.cdp_url ?? 'none'}`,
      `Stored cookie: ${session?.cookie ? 'present (redacted)' : 'none'}`,
      `Bridge daemon: ${bridge.active ? `active (pid ${bridge.pid}, expires ${bridge.expires_at})` : 'inactive'}`,
    ];
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
  }

  if (rawCookie !== undefined) {
    const normalizedCookie = normalizeGrplCookieHeader(rawCookie);
    trackSecret(normalizedCookie);
    const sessionPath = saveGrplSession(ctx.env, {
      schema: 1,
      cookie: normalizedCookie,
      authenticated_at: new Date(ctx.nowMs()).toISOString(),
    });
    if (asJson) {
      return {
        exitCode: 0,
        bytesOut: emitJsonStdout(ctx.io, { ok: true, mode: 'cookie', session_path: sessionPath }),
      };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(ctx.io, `Saved GRPL session cookie (mode 0600) to ${sessionPath}.`),
    };
  }

  const authResult = await runGrplInteractiveAuth({
    cdpUrl,
    daemon: daemonFlag,
    idleTimeoutMs: idleMs,
    timeoutMs,
    ctx,
    overrides,
  });

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        ok: true,
        authenticated: true,
        cdp_url: authResult.session.cdp_url ?? null,
        has_session_cookie: authResult.hasSessionCookie,
        bridge_active: authResult.bridgeActive,
        session_path: authResult.sessionPath,
      }),
    };
  }
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      `Authenticated with GRPL Digital Collections (${authResult.session.cdp_url ? `CDP: ${authResult.session.cdp_url}` : 'visible browser profile'}). Session saved to ${authResult.sessionPath}.`
    ),
  };
}

export async function runGrplBridgeSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: GrplCommandOverrides | undefined
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, BRIDGE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom grpl _bridge [--cdp-url <url|auto>] [--idle-ms <ms>]',
          summary: 'Internal localhost CDP bridge daemon for `kinloom grpl`.',
          options: BRIDGE_OPTIONS,
        })
      ),
    };
  }
  const rawCdp = getStringOption(parsed, 'cdpUrl') ?? 'auto';
  const cdpTarget = formatStoredCdpTarget(parseCdpTargetSpec(rawCdp));
  const resolvedCdpUrl = resolveGrplCdpEndpoint(cdpTarget, ctx.env);
  const idleTimeoutMs = Number(getNumberOption(parsed, 'idleMs'));
  const server = await startGrplBridgeServer({
    env: ctx.env,
    cdpTarget,
    resolvedCdpUrl,
    browserFactory: overrides?.browserFactory ?? defaultGrplBrowserFactory,
    idleTimeoutMs,
    registerSignalHandlers: true,
    nowMs: ctx.nowMs,
  });
  await server.closed;
  return { exitCode: 0, bytesOut: 0 };
}

export async function runGrplSearchSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: GrplCommandOverrides | undefined,
  trackSecret: (s: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, SEARCH_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom grpl search [query] [--type objects|publications|collections|entities|multi] [--title <str>] [--idno <str>] [--date <str>] [--collection <str>] [--page <n>] [--limit <n>] [--cdp-url auto] [--json]',
          summary: 'Search Grand Rapids Public Library Digital Collections.',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = mergeSearchQuery(parsed.positionals, undefined) || undefined;
  const type = String(getStringOption(parsed, 'type')) as GrplSearchType;
  const title = getStringOption(parsed, 'title');
  const idno = getStringOption(parsed, 'idno');
  const date = getStringOption(parsed, 'date');
  const collection = getStringOption(parsed, 'collection');
  const page = Number(getNumberOption(parsed, 'page'));
  const limit = Number(getNumberOption(parsed, 'limit'));
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const cookie = getStringOption(parsed, 'cookie');
  const refresh = getBooleanOption(parsed, 'refresh');
  const asJson = getBooleanOption(parsed, 'asJson');
  const cacheDir = resolveGrplCacheDir(ctx.env, getStringOption(parsed, 'cacheDir'));
  const ttlHours = resolveEnvCacheTtlHours(
    getNumberOption(parsed, 'cacheTtlHours'),
    ctx.env,
    'KINLOOM_GRPL_CACHE_TTL_HOURS',
    GRPL_DEFAULT_CACHE_TTL_HOURS
  );
  trackSecret(cookie);

  const searchParams = { query, type, title, idno, date, collection, page, limit };
  const searchUrl = buildGrplSearchUrl(searchParams);

  const { value: result, cacheHit } = await cachedJsonCall<GrplSearchResult>({
    cacheDir,
    kind: 'grpl-search',
    payload: { searchUrl, limit },
    ttlHours,
    refresh,
    validateCached: isValidCachedSearchResult,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
    fetch: async () => {
      const transport = createGrplTransport({ cdpUrl, cookie, ctx, overrides });
      try {
        const resp = await transport.get(searchUrl, 'text/html,application/xhtml+xml');
        return parseGrplSearchHtml(resp.bytes.toString('utf8'), searchParams, resp.url);
      } finally {
        await transport.close();
      }
    },
  });

  if (asJson) {
    return {
      exitCode: 0,
      cacheHit,
      bytesOut: emitJsonStdout(ctx.io, { ...result, cached: cacheHit }),
    };
  }

  const lines: string[] = [
    `GRPL ${result.type} search "${result.query}" (page ${result.page}): ${result.resultCount} total (${result.returned} shown)${cacheHit ? ' [cached]' : ''}`,
  ];
  for (const item of result.items) {
    const meta = [item.identifier, item.date, item.collection].filter(Boolean).join(' | ');
    lines.push(`- [${item.objectId}] ${item.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${item.detailUrl}`);
  }
  if (result.hasNextPage) {
    lines.push(`Next page: --page ${result.page + 1}`);
  }
  return { exitCode: 0, cacheHit, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function fetchGrplDetailCached(options: {
  readonly rawTarget: string;
  readonly defaultType: GrplDetailType;
  readonly cdpUrl?: string | undefined;
  readonly cookie?: string | undefined;
  readonly refresh: boolean;
  readonly cacheDir: string;
  readonly ttlHours: number;
  readonly ctx: RecordCommandContext;
  readonly overrides: GrplCommandOverrides | undefined;
}): Promise<{ readonly value: GrplObjectDetail; readonly cacheHit: boolean }> {
  const target = parseGrplObjectTarget(options.rawTarget, options.defaultType);
  return cachedJsonCall<GrplObjectDetail>({
    cacheDir: options.cacheDir,
    kind: 'grpl-detail',
    payload: { detailUrl: target.detailUrl },
    ttlHours: options.ttlHours,
    refresh: options.refresh,
    validateCached: isValidCachedDetailResult,
    nowMs: options.ctx.nowMs,
    sleepFn: options.ctx.sleepFn,
    fetch: async () => {
      const transport = createGrplTransport({
        cdpUrl: options.cdpUrl,
        cookie: options.cookie,
        ctx: options.ctx,
        overrides: options.overrides,
      });
      try {
        const resp = await transport.get(target.detailUrl, 'text/html,application/xhtml+xml');
        return parseGrplDetailHtml(resp.bytes.toString('utf8'), target);
      } finally {
        await transport.close();
      }
    },
  });
}

export async function runGrplGetSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: GrplCommandOverrides | undefined,
  trackSecret: (s: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, GET_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom grpl get <object-id-or-url> [--type objects|publications] [--cdp-url auto] [--json]',
          summary: 'Fetch and parse a GRPL Digital Collections detail page.',
          options: GET_OPTIONS,
        })
      ),
    };
  }

  const rawTarget = parsed.positionals[0] ?? '';
  const defaultType = String(getStringOption(parsed, 'type')) as GrplDetailType;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const cookie = getStringOption(parsed, 'cookie');
  const refresh = getBooleanOption(parsed, 'refresh');
  const asJson = getBooleanOption(parsed, 'asJson');
  const cacheDir = resolveGrplCacheDir(ctx.env, getStringOption(parsed, 'cacheDir'));
  const ttlHours = resolveEnvCacheTtlHours(
    getNumberOption(parsed, 'cacheTtlHours'),
    ctx.env,
    'KINLOOM_GRPL_CACHE_TTL_HOURS',
    GRPL_DEFAULT_CACHE_TTL_HOURS
  );
  trackSecret(cookie);

  const { value: detail, cacheHit } = await fetchGrplDetailCached({
    rawTarget,
    defaultType,
    cdpUrl,
    cookie,
    refresh,
    cacheDir,
    ttlHours,
    ctx,
    overrides,
  });

  if (asJson) {
    return {
      exitCode: 0,
      cacheHit,
      bytesOut: emitJsonStdout(ctx.io, { ...detail, cached: cacheHit }),
    };
  }

  const lines: string[] = [
    `${detail.title} [${detail.recordType}/${detail.objectId}]${cacheHit ? ' [cached]' : ''}`,
    `URL: ${detail.detailUrl}`,
  ];
  if (detail.identifier) lines.push(`Identifier: ${detail.identifier}`);
  if (detail.dates.length > 0) lines.push(`Dates: ${detail.dates.join('; ')}`);
  if (detail.collection) lines.push(`Collection: ${detail.collection}`);
  if (detail.physicalNotes.length > 0) lines.push(`Physical/Container: ${detail.physicalNotes.join('; ')}`);
  if (detail.subjects.length > 0) lines.push(`Subjects: ${detail.subjects.join('; ')}`);
  if (detail.rights) lines.push(`Rights: ${detail.rights}`);
  if (detail.description) lines.push(`Description: ${detail.description}`);
  lines.push(`Media representations: ${detail.media.length}`);
  for (let i = 0; i < detail.media.length; i += 1) {
    const m = detail.media[i];
    if (m) {
      lines.push(`  ${i + 1}. [${m.kind}] ${m.url}`);
    }
  }
  return { exitCode: 0, cacheHit, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runGrplDownloadSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: GrplCommandOverrides | undefined,
  trackSecret: (s: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DOWNLOAD_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom grpl download <object-id-or-url> [--out-dir <dir>] [--index <n>] [--all] [--cdp-url auto] [--json]',
          summary:
            'Download verified archival media representations (JPEG/PNG/TIFF/PDF) from digital.grpl.org.',
          options: DOWNLOAD_OPTIONS,
        })
      ),
    };
  }

  const rawTarget = parsed.positionals[0] ?? '';
  const defaultType = String(getStringOption(parsed, 'type')) as GrplDetailType;
  const outDir = resolveUserPathFromContext(getStringOption(parsed, 'outDir') ?? '.', ctx);
  const index = Number(getNumberOption(parsed, 'index'));
  const downloadAll = getBooleanOption(parsed, 'all');
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const cookie = getStringOption(parsed, 'cookie');
  const refresh = getBooleanOption(parsed, 'refresh');
  const asJson = getBooleanOption(parsed, 'asJson');
  const cacheDir = resolveGrplCacheDir(ctx.env, getStringOption(parsed, 'cacheDir'));
  const ttlHours = resolveEnvCacheTtlHours(
    getNumberOption(parsed, 'cacheTtlHours'),
    ctx.env,
    'KINLOOM_GRPL_CACHE_TTL_HOURS',
    GRPL_DEFAULT_CACHE_TTL_HOURS
  );
  trackSecret(cookie);

  let objectId = 'direct';
  let recordType: GrplDetailType = defaultType;
  let mediaUrls: string[];

  const isDirectMedia =
    /^https?:\/\//i.test(rawTarget) &&
    !rawTarget.includes('/Detail/objects/') &&
    !rawTarget.includes('/Detail/publications/') &&
    !rawTarget.includes('/Detail/collections/') &&
    !rawTarget.includes('/Detail/entities/');

  if (isDirectMedia) {
    const safeDirect = assertAllowedGrplUrl(rawTarget).toString();
    mediaUrls = [safeDirect];
  } else {
    const { value: detail } = await fetchGrplDetailCached({
      rawTarget,
      defaultType,
      cdpUrl,
      cookie,
      refresh,
      cacheDir,
      ttlHours,
      ctx,
      overrides,
    });
    objectId = detail.objectId;
    recordType = detail.recordType;
    const downloadable = detail.media.filter((m) => m.kind !== 'iiif');
    if (downloadable.length === 0) {
      throw new GrplError(
        'NOT_FOUND',
        `No downloadable archival media representations were found on ${detail.detailUrl}.`,
        { exitCode: 1, requiresInteractiveHuman: false }
      );
    }
    if (downloadAll) {
      mediaUrls = downloadable.map((m) => m.url);
    } else {
      const selected = downloadable[index - 1];
      if (!selected) {
        throw new GrplError(
          'INVALID_ARGUMENT',
          `Media index ${index} out of range (object ${objectId} has ${downloadable.length} downloadable representation(s)).`,
          { exitCode: 2, requiresInteractiveHuman: false }
        );
      }
      mediaUrls = [selected.url];
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const files: GrplDownloadFileResult[] = [];
  const transport = createGrplTransport({ cdpUrl, cookie, ctx, overrides });
  try {
    for (let i = 0; i < mediaUrls.length; i += 1) {
      const url = mediaUrls[i];
      if (!url) continue;
      const resp = await transport.get(url, 'image/*,application/pdf,*/*;q=0.8');
      const detected = detectArchivalMediaMagic(resp.bytes);
      if (!detected) {
        throw new GrplError(
          'INVALID_MEDIA',
          `Downloaded payload from ${resp.url} failed magic-byte validation (expected JPEG, PNG, TIFF, PDF, GIF, or WebP; received ${resp.contentType}, ${resp.bytes.length} bytes).`,
          { exitCode: 1, requiresInteractiveHuman: false }
        );
      }
      const filename = sanitizeGrplFilename({
        objectId,
        recordType,
        index: downloadAll ? i + 1 : index,
        ext: detected.ext,
      });
      const destPath = resolveSafeChildPath(outDir, filename, {
        rejectDoubleDotSubstring: true,
        escapeRootLabel: 'output directory',
      });
      atomicWriteFileSync(destPath, resp.bytes);
      files.push({
        objectId,
        sourceUrl: resp.url,
        outputPath: destPath,
        bytes: resp.bytes.length,
        sha256: sha256Hex(resp.bytes),
        format: detected.format,
        contentType: detected.contentType,
      });
    }
  } finally {
    await transport.close();
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { ok: true, source: 'grpl', count: files.length, files }),
    };
  }
  const lines = files.map(
    (f) => `Saved ${f.outputPath} (${f.format.toUpperCase()}, ${f.bytes} bytes, sha256:${f.sha256})`
  );
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runGrplUrlSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, URL_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom grpl url [query] [--type objects|publications|collections|entities|multi] [--title <str>] [--idno <str>] [--date <str>] [--collection <str>] [--page <n>] [--json]',
          summary: 'Build an offline digital.grpl.org CollectiveAccess search URL.',
          options: URL_OPTIONS,
        })
      ),
    };
  }

  const query = mergeSearchQuery(parsed.positionals, undefined) || undefined;
  const type = String(getStringOption(parsed, 'type')) as GrplSearchType;
  const title = getStringOption(parsed, 'title');
  const idno = getStringOption(parsed, 'idno');
  const date = getStringOption(parsed, 'date');
  const collection = getStringOption(parsed, 'collection');
  const page = Number(getNumberOption(parsed, 'page'));
  const asJson = getBooleanOption(parsed, 'asJson');

  const url = buildGrplSearchUrl({ query, type, title, idno, date, collection, page });
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, { ok: true, source: 'grpl', type, url }) };
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, url) };
}
