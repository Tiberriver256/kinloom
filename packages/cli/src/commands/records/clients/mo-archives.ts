import { CliValidationError } from '../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
} from '../runtime/args.js';
import { cachedJsonCall } from '../runtime/cache.js';
import {
  AntiBotChallengeError,
  DEFAULT_RETRY_STATUSES,
  DEFAULT_USER_AGENT,
  detectAntiBotChallenge,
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
import { runDeath, runDetail, runDownload, runMdh, runPre1910 } from './moArchives/commands.js';
import { getMoCacheDir, resolveMoTtl } from './moArchives/domain.js';

export {
  type DeathRecord,
  type Pre1910BirthRecord,
  type Pre1910DeathRecord,
  parseDeathName,
  parseDeathRows,
  parseDetailFields,
  parsePre1910Rows,
} from './moArchives/domain.js';

export const SHSMO_DIGITAL_BASE = 'https://digital.shsmo.org';
export const SHSMO_COLLECTIONS_URL = `${SHSMO_DIGITAL_BASE}/digital/api/collections`;
export const MO_ARCHIVES_RESOURCES_URL = 'https://www.sos.mo.gov/archives/resources/resources';
export const MO_SOLDIERS_DB_URL = 'https://s1.sos.mo.gov/records/archives/archivesdb/soldiers/';
export const MO_LAND_DB_URL = 'https://s1.sos.mo.gov/records/archives/archivesdb/land/';
export const KCHISTORY_BASE = 'https://kchistory.org';

const SHSMO_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['digital.shsmo.org'],
  blockPrivateIps: true,
};

const SHSMO_MAX_ATTEMPTS = 4;
const SHSMO_BASE_BACKOFF_MS = 500;
const SHSMO_MAX_RETRY_AFTER_MS = 30_000;
const SHSMO_TIMEOUT_MS = 30_000;

export interface ShsmoCollection {
  readonly alias: string;
  readonly title: string;
  readonly description: string | null;
  readonly url: string;
}

export interface ShsmoCollectionsPayload {
  readonly total: number;
  readonly collections: readonly ShsmoCollection[];
}

export interface ShsmoItem {
  readonly collection: string;
  readonly item_id: string;
  readonly title: string;
  readonly date: string | null;
  readonly coverage: string | null;
  readonly description: string | null;
  readonly filetype: string | null;
  readonly url: string;
  readonly thumbnail_url: string | null;
  readonly citation: string;
}

export interface ShsmoSearchPayload {
  readonly query: string;
  readonly collection: string;
  readonly total: number;
  readonly request_url: string;
  readonly items: readonly ShsmoItem[];
}

export interface MoResourceLink {
  readonly title: string;
  readonly repository: string;
  readonly url: string;
  readonly access: 'browser' | 'cli';
  readonly notes: string;
  readonly cli_hint?: string | undefined;
}

export interface MoResourceGuide {
  readonly topic: 'soldiers' | 'land';
  readonly query: string | null;
  readonly county: string | null;
  readonly war: string | null;
  readonly resources: readonly MoResourceLink[];
}

const SHSMO_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '--terms', '-q'],
    metavar: 'TEXT',
    help: 'Search term (alias for positional QUERY).',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection', '-c'],
    default: 'all',
    metavar: 'ALIAS',
    help: 'SHSMO collection alias (default: all; e.g. plat, Maps, genealogy, amcw, ohc).',
  },
  {
    key: 'listCollections',
    kind: 'boolean',
    flags: ['--collections', '--list-collections'],
    help: 'List available SHSMO Digital Collections instead of searching items.',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    default: 20,
    min: 1,
    max: 100,
    metavar: 'N',
    help: 'Maximum records to return (1..100, default: 20).',
  },
  {
    key: 'cacheTtlHours',
    kind: 'number',
    flags: ['--cache-ttl-hours'],
    min: 0,
    metavar: 'HOURS',
    help: 'Cache TTL in hours (default 168, env KINLOOM_MO_ARCHIVES_CACHE_TTL_HOURS; 0 disables reads).',
  },
  {
    key: 'refresh',
    kind: 'boolean',
    flags: ['--refresh'],
    help: 'Bypass the disk cache for this request.',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
];

const SHSMO_SPEC: CommandParseSpec = {
  options: SHSMO_OPTIONS,
  allowPositionals: true,
};

const SOLDIERS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'nameOpt',
    kind: 'string',
    flags: ['--name', '--query', '-q'],
    metavar: 'NAME',
    help: 'Soldier surname or full name.',
  },
  {
    key: 'war',
    kind: 'string',
    flags: ['--war'],
    metavar: 'WAR',
    help: 'Conflict or period (e.g. Civil War, War of 1812, WWI).',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'Missouri county name.',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
];

const LAND_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'nameOpt',
    kind: 'string',
    flags: ['--name', '--query', '-q'],
    metavar: 'QUERY',
    help: 'Patentee surname, town, or land description.',
  },
  {
    key: 'county',
    kind: 'string',
    flags: ['--county'],
    metavar: 'COUNTY',
    help: 'Missouri county name.',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Output structured JSON.' },
];

const SOLDIERS_SPEC: CommandParseSpec = { options: SOLDIERS_OPTIONS, allowPositionals: true };
const LAND_SPEC: CommandParseSpec = { options: LAND_OPTIONS, allowPositionals: true };

export function renderMoArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom mo-archives <command> [options]',
    summary:
      'Search Missouri State Archives vital records, SHSMO Digital Collections, and Missouri archive guides.',
    subcommands: [
      { name: 'death', summary: 'Search Missouri Death Certificates, 1910-1975 (with images).' },
      {
        name: 'pre1910',
        summary: 'Search the pre-1910 Birth and Death Records Database (abstracts).',
      },
      { name: 'detail', summary: 'Fetch full abstracts for pre-1910 record IDs (from `pre1910`).' },
      { name: 'download', summary: 'Download death-certificate PDFs by image URL (from `death`).' },
      {
        name: 'shsmo',
        summary: 'Search State Historical Society of Missouri (SHSMO) Digital Collections JSON API.',
      },
      {
        name: 'soldiers',
        summary: 'Structured links for Missouri Soldiers Records, MSA resources, and KCPL MVSC.',
      },
      {
        name: 'land',
        summary: 'Structured links for Missouri Land Records, MSA resources, KCPL MVSC, and SHSMO plat maps.',
      },
      {
        name: 'mdh',
        summary: 'Show the Missouri Digital Heritage browser path (no machine interface).',
      },
    ],
  });
}

function renderShsmoHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom mo-archives shsmo [QUERY...] [options]',
    summary: 'Search State Historical Society of Missouri (SHSMO) Digital Collections (CONTENTdm JSON API).',
    options: SHSMO_OPTIONS,
    notes: [
      'Use --collections to list available SHSMO collection aliases.',
      'Open JSON API (no API key required). Cached under ~/.cache/kinloom-mo-archives.',
    ],
  });
}

function renderResourceGuideHelp(topic: 'soldiers' | 'land'): string {
  if (topic === 'soldiers') {
    return formatCommandUsage({
      usage: 'kinloom mo-archives soldiers [NAME...] [options]',
      summary: 'Build structured links for Missouri military records (MSA, KCPL MVSC, SHSMO Civil War).',
      options: SOLDIERS_OPTIONS,
    });
  }
  return formatCommandUsage({
    usage: 'kinloom mo-archives land [QUERY...] [options]',
    summary: 'Build structured links for Missouri land patents, plat maps, and KCPL MVSC.',
    options: LAND_OPTIONS,
  });
}

function withMoAntiBotGuard(ctx: RecordCommandContext): RecordCommandContext {
  const baseFetch = ctx.fetchImpl;
  const guardedFetch: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    const reqUrl = response.url || (typeof input === 'string' ? input : String(input));
    const cfMitigated = (response.headers.get('cf-mitigated') ?? '').trim().toLowerCase();
    if (cfMitigated === 'challenge') {
      throw new AntiBotChallengeError('cloudflare', response.status, reqUrl, 'mo-archives');
    }
    const wafAction = (response.headers.get('x-amzn-waf-action') ?? '').trim().toLowerCase();
    if (wafAction === 'challenge') {
      throw new AntiBotChallengeError('waf', response.status, reqUrl, 'mo-archives');
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (response.status === 202 || response.status === 403 || contentType.includes('html')) {
      const sampleBytes = new Uint8Array(await response.clone().arrayBuffer());
      const challengeKind = detectAntiBotChallenge({
        status: response.status,
        headers: response.headers,
        bytes: sampleBytes,
      });
      if (challengeKind !== null) {
        throw new AntiBotChallengeError(challengeKind, response.status, reqUrl, 'mo-archives');
      }
    }
    return response;
  };
  return { ...ctx, fetchImpl: guardedFetch };
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function cleanShsmoHtmlText(raw: unknown): string | null {
  const str = asTrimmedString(raw);
  if (str === null) {
    return null;
  }
  // SHSMO API sometimes HTML-encodes HTML tags (e.g. `&lt;p&gt;...&lt;/p&gt;`).
  // Pass 1 decodes entities; pass 2 strips any resulting markup tags safely.
  const firstPass = loadHtml(str).text();
  const secondPass = firstPass.includes('<') ? loadHtml(firstPass).text() : firstPass;
  const cleaned = collapseWhitespace(secondPass);
  return cleaned.length > 0 ? cleaned : null;
}

export function buildShsmoSearchUrl(options: {
  readonly term: string;
  readonly collection?: string | undefined;
  readonly limit?: number | undefined;
}): string {
  const term = options.term.trim();
  if (!term) {
    throw new CliValidationError('Provide a search term as positional QUERY or via --query.');
  }
  const collection = (options.collection ?? 'all').trim() || 'all';
  if (!/^[A-Za-z0-9_-]+$/.test(collection)) {
    throw new CliValidationError(
      `Invalid SHSMO collection alias '${collection}' (expected letters, digits, '-' or '_').`
    );
  }
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 20)));
  const encodedTerm = encodeURIComponent(term);
  return `${SHSMO_DIGITAL_BASE}/digital/api/search/collection/${collection}/searchterm/${encodedTerm}/field/all/mode/all/conn/all/maxRecords/${limit}`;
}

function formatShsmoCitation(fields: {
  readonly title: string;
  readonly date: string | null;
  readonly collection: string;
  readonly itemId: string;
  readonly url: string;
}): string {
  const titlePart = fields.date ? `"${fields.title}" (${fields.date})` : `"${fields.title}"`;
  return `${titlePart}, collection ${fields.collection}, item ${fields.itemId}, State Historical Society of Missouri Digital Collections (${fields.url}).`;
}

export function parseShsmoCollections(data: Record<string, unknown>): ShsmoCollectionsPayload {
  const cards = Array.isArray(data['cards']) ? data['cards'] : [];
  const collections: ShsmoCollection[] = [];
  for (const card of cards) {
    if (!isPlainRecord(card)) {
      continue;
    }
    const alias = asTrimmedString(card['alias']);
    const title = asTrimmedString(card['title']);
    if (!alias || !title) {
      continue;
    }
    collections.push({
      alias,
      title,
      description: cleanShsmoHtmlText(card['description']),
      url: `${SHSMO_DIGITAL_BASE}/digital/collection/${encodeURIComponent(alias)}`,
    });
  }
  const rawTotal = data['totalCollections'];
  const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) ? rawTotal : collections.length;
  return { total, collections };
}

function resolveShsmoItemUrl(collection: string, itemId: string, itemLink: string | null): string {
  if (collection && itemId) {
    return `${SHSMO_DIGITAL_BASE}/digital/collection/${encodeURIComponent(collection)}/id/${encodeURIComponent(itemId)}`;
  }
  if (itemLink) {
    const normalized = itemLink.startsWith('/digital/')
      ? itemLink
      : itemLink.startsWith('/')
        ? `/digital${itemLink}`
        : `/digital/${itemLink}`;
    return `${SHSMO_DIGITAL_BASE}${normalized}`;
  }
  return `${SHSMO_DIGITAL_BASE}/digital/`;
}

function resolveShsmoThumbnailUrl(thumbnailUri: string | null): string | null {
  if (thumbnailUri === null) {
    return null;
  }
  if (thumbnailUri.startsWith('https://')) {
    return thumbnailUri;
  }
  if (thumbnailUri.startsWith('/digital/')) {
    return `${SHSMO_DIGITAL_BASE}${thumbnailUri}`;
  }
  if (thumbnailUri.startsWith('/')) {
    return `${SHSMO_DIGITAL_BASE}/digital${thumbnailUri}`;
  }
  return `${SHSMO_DIGITAL_BASE}/digital/${thumbnailUri}`;
}

export function parseShsmoSearchResponse(
  data: Record<string, unknown>,
  meta: { readonly query: string; readonly collection: string; readonly requestUrl: string }
): ShsmoSearchPayload {
  const rawItems = Array.isArray(data['items']) ? data['items'] : [];
  const items: ShsmoItem[] = [];

  for (const raw of rawItems) {
    if (!isPlainRecord(raw)) {
      continue;
    }
    const collection = asTrimmedString(raw['collectionAlias']) ?? meta.collection;
    const rawItemId = raw['itemId'];
    const itemId =
      typeof rawItemId === 'string' || typeof rawItemId === 'number' ? String(rawItemId).trim() : '';

    const fieldMap = new Map<string, string>();
    const metadataFields = Array.isArray(raw['metadataFields']) ? raw['metadataFields'] : [];
    for (const mf of metadataFields) {
      if (!isPlainRecord(mf)) {
        continue;
      }
      const fieldName = asTrimmedString(mf['field'])?.toLowerCase();
      const fieldValue = cleanShsmoHtmlText(mf['value']);
      if (fieldName && fieldValue && !fieldMap.has(fieldName)) {
        fieldMap.set(fieldName, fieldValue);
      }
    }

    const title = fieldMap.get('title') ?? asTrimmedString(raw['title']) ?? '(untitled)';
    const date = fieldMap.get('date') ?? null;
    const coverage = fieldMap.get('covera') ?? fieldMap.get('coverage') ?? null;
    const description = fieldMap.get('descri') ?? fieldMap.get('description') ?? null;
    const filetype = asTrimmedString(raw['filetype']);
    const itemLink = asTrimmedString(raw['itemLink']);
    const url = resolveShsmoItemUrl(collection, itemId, itemLink);
    const thumbnailUrl = resolveShsmoThumbnailUrl(asTrimmedString(raw['thumbnailUri']));

    items.push({
      collection,
      item_id: itemId,
      title,
      date,
      coverage,
      description,
      filetype,
      url,
      thumbnail_url: thumbnailUrl,
      citation: formatShsmoCitation({ title, date, collection, itemId: itemId || 'unknown', url }),
    });
  }

  const rawTotal = data['totalResults'];
  const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) ? rawTotal : items.length;
  return {
    query: meta.query,
    collection: meta.collection,
    total,
    request_url: meta.requestUrl,
    items,
  };
}

async function fetchShsmoJson(ctx: RecordCommandContext, url: string): Promise<Record<string, unknown>> {
  const response = await httpRequest(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    userAgent: DEFAULT_USER_AGENT,
    timeoutMs: SHSMO_TIMEOUT_MS,
    maxAttempts: SHSMO_MAX_ATTEMPTS,
    baseBackoffMs: SHSMO_BASE_BACKOFF_MS,
    maxRetryAfterMs: SHSMO_MAX_RETRY_AFTER_MS,
    retryStatuses: DEFAULT_RETRY_STATUSES,
    urlPolicy: SHSMO_URL_POLICY,
    rejectAntiBotChallenge: true,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (looksLikeHtmlErrorPage(response.bytes)) {
    throw new RecordRuntimeError(
      `SHSMO returned an HTML page instead of JSON (HTTP ${response.status}) for ${response.url}.`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.bytes.toString('utf8'));
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`SHSMO returned truncated or invalid JSON for ${response.url}: ${detail}`);
  }
  if (!isPlainRecord(parsed)) {
    throw new RecordRuntimeError(`SHSMO returned non-object JSON payload for ${response.url}.`);
  }
  return parsed;
}

function isShsmoCollectionsPayload(value: unknown): value is ShsmoCollectionsPayload {
  return isPlainRecord(value) && typeof value['total'] === 'number' && Array.isArray(value['collections']);
}

function isShsmoSearchPayload(value: unknown): value is ShsmoSearchPayload {
  return (
    isPlainRecord(value) &&
    typeof value['query'] === 'string' &&
    typeof value['collection'] === 'string' &&
    typeof value['total'] === 'number' &&
    Array.isArray(value['items'])
  );
}

async function runShsmo(rest: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(rest, SHSMO_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderShsmoHelp()) };
  }

  const listCollections = getBooleanOption(parsed, 'listCollections');
  const asJson = getBooleanOption(parsed, 'asJson');
  const refresh = getBooleanOption(parsed, 'refresh');
  const ttlHours = resolveMoTtl(getNumberOption(parsed, 'cacheTtlHours'), ctx);

  if (listCollections) {
    const { value: result, cacheHit } = await cachedJsonCall<ShsmoCollectionsPayload>({
      cacheDir: getMoCacheDir(ctx),
      kind: 'shsmo_collections',
      payload: { url: SHSMO_COLLECTIONS_URL },
      ttlHours,
      refresh,
      fetch: async () => parseShsmoCollections(await fetchShsmoJson(ctx, SHSMO_COLLECTIONS_URL)),
      cacheable: (r) => r.collections.length > 0,
      validateCached: isShsmoCollectionsPayload,
      nowMs: ctx.nowMs,
      sleepFn: ctx.sleepFn,
    });

    if (asJson) {
      return {
        exitCode: 0,
        bytesOut: emitJsonStdout(ctx.io, { ...result, cache_hit: cacheHit }),
        cacheHit,
      };
    }
    const marker = cacheHit ? ' [cache]' : '';
    const lines: string[] = [`SHSMO Digital Collections: ${result.total}${marker}`];
    for (const col of result.collections) {
      lines.push(`- ${col.alias} | ${col.title} | ${col.url}`);
    }
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
  }

  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  const query = parts.length > 0 ? parts.join(' ') : (queryOpt ?? '');
  const collection = getStringOption(parsed, 'collection') ?? 'all';
  const limit = getNumberOption(parsed, 'limit') ?? 20;

  const requestUrl = buildShsmoSearchUrl({ term: query, collection, limit });

  const { value: result, cacheHit } = await cachedJsonCall<ShsmoSearchPayload>({
    cacheDir: getMoCacheDir(ctx),
    kind: 'shsmo_search',
    payload: { query, collection, limit },
    ttlHours,
    refresh,
    fetch: async () => {
      const raw = await fetchShsmoJson(ctx, requestUrl);
      return parseShsmoSearchResponse(raw, { query, collection, requestUrl });
    },
    cacheable: (r) => r.items.length > 0,
    validateCached: isShsmoSearchPayload,
    nowMs: ctx.nowMs,
    sleepFn: ctx.sleepFn,
  });

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, { ...result, cache_hit: cacheHit }),
      cacheHit,
    };
  }

  const marker = cacheHit ? ' [cache]' : '';
  const lines: string[] = [
    `SHSMO (${result.collection}) | Total: ${result.total} | showing ${result.items.length}${marker}`,
  ];
  for (const item of result.items) {
    const summary = [item.date ?? '', item.title, item.coverage ?? '', item.url].filter(Boolean);
    lines.push(`- ${summary.join(' | ')}`);
    lines.push(`  Citation: ${item.citation}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')), cacheHit };
}

export function buildMissouriResourceGuide(
  topic: 'soldiers' | 'land',
  options: {
    readonly query?: string | undefined;
    readonly county?: string | undefined;
    readonly war?: string | undefined;
  } = {}
): MoResourceGuide {
  const query = asTrimmedString(options.query);
  const county = asTrimmedString(options.county);
  const war = asTrimmedString(options.war);

  const kcParts = [query, county, war].filter((part): part is string => part !== null);
  const kcSearchUrl =
    kcParts.length > 0
      ? `${KCHISTORY_BASE}/search?q=${encodeURIComponent(kcParts.join(' '))}`
      : `${KCHISTORY_BASE}/`;
  const shsmoTerm = kcParts.length > 0 ? kcParts.join(' ') : 'Missouri';

  if (topic === 'soldiers') {
    return {
      topic,
      query,
      county,
      war,
      resources: [
        {
          title: "Missouri Soldiers' Records: War of 1812 - World War I",
          repository: 'Missouri State Archives',
          url: MO_SOLDIERS_DB_URL,
          access: 'browser',
          notes:
            'Search War of 1812, Mexican-American War, Civil War (Union and Confederate), Spanish-American War, and WWI service cards.',
        },
        {
          title: 'Missouri State Archives Online Research Resources',
          repository: 'Missouri State Archives (Secretary of State)',
          url: MO_ARCHIVES_RESOURCES_URL,
          access: 'browser',
          notes:
            'Master directory of Missouri State Archives online databases (military, naturalization, judicial, and county records).',
        },
        {
          title: 'Missouri Valley Special Collections (KCPL)',
          repository: 'Kansas City Public Library',
          url: kcSearchUrl,
          access: 'browser',
          notes:
            'Digitized Kansas City and western Missouri vertical files, biographies, city directories, and military histories.',
        },
        {
          title: 'American Civil War in Missouri Digital Collection',
          repository: 'State Historical Society of Missouri',
          url: `${SHSMO_DIGITAL_BASE}/digital/collection/amcw`,
          access: 'cli',
          notes: 'Search open SHSMO Civil War manuscripts, letters, and photographs directly from the CLI.',
          cli_hint: `kinloom mo-archives shsmo ${JSON.stringify(shsmoTerm)} --collection amcw`,
        },
      ],
    };
  }

  return {
    topic,
    query,
    county,
    war: null,
    resources: [
      {
        title: 'Missouri Land Records and Land Patents',
        repository: 'Missouri State Archives',
        url: MO_LAND_DB_URL,
        access: 'browser',
        notes:
          'Index to Missouri state land sales (swamp, seminary, township school, and saline lands) complementing federal BLM GLO patents.',
      },
      {
        title: 'Missouri State Archives Online Research Resources',
        repository: 'Missouri State Archives (Secretary of State)',
        url: MO_ARCHIVES_RESOURCES_URL,
        access: 'browser',
        notes:
          'Directory of Missouri State Archives land, plat, French/Spanish land grant, and county deed research indexes.',
      },
      {
        title: 'Missouri Valley Special Collections (KCPL)',
        repository: 'Kansas City Public Library',
        url: kcSearchUrl,
        access: 'browser',
        notes: 'Historical Kansas City and Missouri county plat books, Sanborn maps, and property histories.',
      },
      {
        title: 'Plat Maps of Missouri Digital Collection',
        repository: 'State Historical Society of Missouri',
        url: `${SHSMO_DIGITAL_BASE}/digital/collection/plat`,
        access: 'cli',
        notes: 'Search open SHSMO Missouri county plat maps and historical maps directly from the CLI.',
        cli_hint: `kinloom mo-archives shsmo ${JSON.stringify(shsmoTerm)} --collection plat`,
      },
    ],
  };
}

function runResourceGuide(
  topic: 'soldiers' | 'land',
  rest: readonly string[],
  ctx: RecordCommandContext
): RecordCommandOutcome {
  const spec = topic === 'soldiers' ? SOLDIERS_SPEC : LAND_SPEC;
  const parsed = parseCommandArgs(rest, spec);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderResourceGuideHelp(topic)) };
  }

  const posQuery = parsed.positionals
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');
  const nameOpt = getStringOption(parsed, 'nameOpt')?.trim();
  const query = posQuery || nameOpt || undefined;
  const county = getStringOption(parsed, 'county');
  const war = topic === 'soldiers' ? getStringOption(parsed, 'war') : undefined;
  const asJson = getBooleanOption(parsed, 'asJson');

  const guide = buildMissouriResourceGuide(topic, { query, county, war });
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, guide) };
  }

  const headerParts = [`Missouri ${topic} archive resources`];
  if (guide.query) headerParts.push(`query="${guide.query}"`);
  if (guide.county) headerParts.push(`county="${guide.county}"`);
  if (guide.war) headerParts.push(`war="${guide.war}"`);
  const lines: string[] = [headerParts.join(' | ')];
  for (const link of guide.resources) {
    lines.push(`- ${link.title} (${link.repository})`);
    lines.push(`  URL: ${link.url}`);
    lines.push(`  Notes: ${link.notes}`);
    if (link.cli_hint) {
      lines.push(`  CLI: ${link.cli_hint}`);
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runMoArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  const guardedCtx = withMoAntiBotGuard(ctx);
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(guardedCtx.io, renderMoArchivesRootHelp()) };
    }
    const [subcmd, ...rest] = args;

    switch (subcmd) {
      case 'death':
        return await runDeath(rest, guardedCtx);
      case 'pre1910':
        return await runPre1910(rest, guardedCtx);
      case 'detail':
        return await runDetail(rest, guardedCtx);
      case 'download':
        return await runDownload(rest, guardedCtx);
      case 'mdh':
        return runMdh(rest, guardedCtx);
      case 'shsmo':
        return await runShsmo(rest, guardedCtx);
      case 'soldiers':
        return runResourceGuide('soldiers', rest, guardedCtx);
      case 'land':
        return runResourceGuide('land', rest, guardedCtx);
      default:
        throw new CliValidationError(`No such command '${subcmd}'. Run 'kinloom mo-archives --script-help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, guardedCtx);
  }
};
