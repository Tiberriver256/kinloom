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
import { httpGetJson, type UrlSecurityPolicy } from '../runtime/http.js';
import { cleanHtmlText } from '../runtime/parse.js';
import { handleRecordCommandError, isPlainRecord } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';

export const WIKIMEDIA_API_BASE = 'https://commons.wikimedia.org/w/api.php';
export const WIKIMEDIA_WIKI_BASE = 'https://commons.wikimedia.org/wiki';
export const WIKIMEDIA_USER_AGENT =
  'Kinloom/1.0 (https://github.com/Tiberriver256/kinloom; open-source genealogy CLI)';

const WIKIMEDIA_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['commons.wikimedia.org'],
  blockPrivateIps: true,
};

export type WikimediaRightsStatus =
  | 'public-domain'
  | 'cc-open'
  | 'cc-noncommercial-or-restricted'
  | 'unknown';

export interface WikimediaSearchHit {
  readonly pageid: number;
  readonly title: string;
  readonly snippet: string;
  readonly size: number | null;
  readonly wordcount: number | null;
  readonly timestamp: string | null;
  readonly file_url: string;
}

export interface WikimediaSearchResult {
  readonly query: string;
  readonly total_hits: number;
  readonly offset: number;
  readonly next_offset: number | null;
  readonly results: readonly WikimediaSearchHit[];
}

export interface WikimediaFileRecord {
  readonly pageid: number;
  readonly title: string;
  readonly direct_url: string | null;
  readonly description_url: string | null;
  readonly mime: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly size_bytes: number | null;
  readonly uploaded_at: string | null;
  readonly uploader: string | null;
  readonly artist: string | null;
  readonly date: string | null;
  readonly description: string | null;
  readonly credit: string | null;
  readonly license_short_name: string | null;
  readonly license_code: string | null;
  readonly license_url: string | null;
  readonly usage_terms: string | null;
  readonly copyrighted: boolean | null;
  readonly attribution_required: boolean | null;
  readonly rights_status: WikimediaRightsStatus;
  readonly rights_verified_open: boolean;
  readonly citation: string;
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  find: 'search',
  info: 'file',
  get: 'file',
};

const SEARCH_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum files to return (1..50, default: 10).',
  },
  {
    key: 'offset',
    kind: 'integer',
    flags: ['--offset'],
    min: 0,
    default: 0,
    metavar: 'N',
    help: '0-based result offset for pagination (default: 0).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const FILE_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const SEARCH_SPEC: CommandParseSpec = { options: SEARCH_OPTIONS, allowPositionals: true };
const FILE_SPEC: CommandParseSpec = { options: FILE_OPTIONS, allowPositionals: true };

export function renderWikimediaRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom wikimedia <command> [options]',
    summary: 'Search Wikimedia Commons media files and inspect extmetadata, licenses, and citations.',
    subcommands: [
      {
        name: 'search',
        summary: 'Search Wikimedia Commons files in namespace 6 (alias: find).',
      },
      {
        name: 'file',
        summary: 'Inspect imageinfo, extmetadata, license verification, and citation (aliases: info, get).',
      },
    ],
  });
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  if (typeof val !== 'string') {
    return null;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | null {
  const val = record[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function readExtMetadataString(ext: Record<string, unknown>, key: string): string | null {
  const entry = ext[key];
  if (!isPlainRecord(entry)) {
    return null;
  }
  const raw = entry['value'];
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw);
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = cleanHtmlText(raw, { stripScriptsAndStyles: true });
  return cleaned.length > 0 ? cleaned : null;
}

function parseExtBoolean(value: string | null): boolean | null {
  if (value === null) {
    return null;
  }
  const lower = value.toLowerCase();
  if (lower === 'true' || lower === 'yes') {
    return true;
  }
  if (lower === 'false' || lower === 'no') {
    return false;
  }
  return null;
}

export function normalizeWikimediaFileTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  const withoutPrefix = /^file:/i.test(trimmed) ? trimmed.slice(5).trim() : trimmed;
  if (!withoutPrefix) {
    throw new CliValidationError(
      'Missing Wikimedia Commons file title. Example: kinloom wikimedia file "File:Historic_Courthouse.jpg"'
    );
  }
  return `File:${withoutPrefix}`;
}

export function buildWikimediaFilePageUrl(title: string): string {
  return `${WIKIMEDIA_WIKI_BASE}/${encodeURIComponent(title.replace(/ /g, '_')).replace(/%3A/gi, ':')}`;
}

export function buildWikimediaSearchUrl(options: {
  readonly query: string;
  readonly limit: number;
  readonly offset: number;
}): string {
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srnamespace: '6',
    srsearch: options.query,
    srlimit: String(options.limit),
    sroffset: String(options.offset),
    format: 'json',
  });
  return `${WIKIMEDIA_API_BASE}?${params.toString()}`;
}

export function buildWikimediaFileUrl(normalizedTitle: string): string {
  const params = new URLSearchParams({
    action: 'query',
    titles: normalizedTitle,
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata|timestamp|user',
    format: 'json',
  });
  return `${WIKIMEDIA_API_BASE}?${params.toString()}`;
}

export function classifyWikimediaLicense(meta: {
  readonly licenseShortName: string | null;
  readonly licenseCode: string | null;
  readonly usageTerms: string | null;
  readonly copyrighted: boolean | null;
}): {
  readonly rights_status: WikimediaRightsStatus;
  readonly rights_verified_open: boolean;
} {
  const combined = [meta.licenseShortName, meta.licenseCode, meta.usageTerms]
    .filter((part): part is string => part !== null)
    .join(' ')
    .trim();

  if (
    /\b(?:non-?commercial|by-nc|cc-by-nc|nc-sa|nc-nd|no\s*derivatives|by-nd|cc-by-nd|all rights reserved)\b/i.test(
      combined
    )
  ) {
    return { rights_status: 'cc-noncommercial-or-restricted', rights_verified_open: false };
  }

  if (
    meta.copyrighted === false ||
    /\bpublic\s+domain\b/i.test(combined) ||
    /(?:^|[\s,])pd(?:[-/\s]|$)/i.test(combined) ||
    /\bcc[\s-]*0\b/i.test(combined)
  ) {
    return { rights_status: 'public-domain', rights_verified_open: true };
  }

  if (
    /\bcc[\s-]*by(?:\s*-\s*sa)?\b/i.test(combined) ||
    /\bcreative\s+commons\s+attribution\b/i.test(combined)
  ) {
    return { rights_status: 'cc-open', rights_verified_open: true };
  }

  if (meta.copyrighted === true && combined.length > 0) {
    return { rights_status: 'cc-noncommercial-or-restricted', rights_verified_open: false };
  }

  return { rights_status: 'unknown', rights_verified_open: false };
}

export function formatWikimediaCitation(record: {
  readonly title: string;
  readonly artist: string | null;
  readonly date: string | null;
  readonly descriptionUrl: string | null;
  readonly directUrl: string | null;
  readonly licenseShortName: string | null;
}): string {
  const cleanTitle = record.title.replace(/^File:/i, '').replace(/\.[^.]+$/, '');
  const creator = record.artist ?? 'Unknown creator';
  const datePart = record.date ?? 'n.d.';
  const urlPart = record.descriptionUrl ?? record.directUrl ?? buildWikimediaFilePageUrl(record.title);
  const licensePart = record.licenseShortName ?? 'license unverified';
  return `${creator}, "${cleanTitle}", ${datePart}, Wikimedia Commons (${urlPart}), ${licensePart}.`;
}

function assertNoMediaWikiError(payload: Record<string, unknown>): void {
  const errObj = payload['error'];
  if (isPlainRecord(errObj)) {
    const code = readOptionalString(errObj, 'code') ?? 'api_error';
    const info = readOptionalString(errObj, 'info') ?? 'MediaWiki API returned an error.';
    throw new RecordRuntimeError(`Wikimedia Commons API error (${code}): ${info}`);
  }
}

export function parseWikimediaSearchResponse(
  payload: unknown,
  query: string,
  offset: number,
  limit: number
): WikimediaSearchResult {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError('Wikimedia Commons search returned non-object JSON.');
  }
  assertNoMediaWikiError(payload);

  const queryObj = payload['query'];
  if (!isPlainRecord(queryObj) || !Array.isArray(queryObj['search'])) {
    throw new RecordRuntimeError('Wikimedia Commons search returned an unexpected JSON shape.');
  }

  const searchInfo = isPlainRecord(queryObj['searchinfo']) ? queryObj['searchinfo'] : {};
  const rawSearch = queryObj['search'];
  const totalHits = readOptionalNumber(searchInfo, 'totalhits') ?? rawSearch.length;

  const continueObj = isPlainRecord(payload['continue']) ? payload['continue'] : {};
  const nextOffset = readOptionalNumber(continueObj, 'sroffset');

  const results: WikimediaSearchHit[] = [];
  for (const entry of rawSearch.slice(0, limit)) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const pageid = readOptionalNumber(entry, 'pageid');
    const title = readOptionalString(entry, 'title');
    if (pageid === null || title === null) {
      continue;
    }
    const rawSnippet = readOptionalString(entry, 'snippet') ?? '';
    results.push({
      pageid,
      title,
      snippet: rawSnippet ? cleanHtmlText(rawSnippet, { stripScriptsAndStyles: true }) : '',
      size: readOptionalNumber(entry, 'size'),
      wordcount: readOptionalNumber(entry, 'wordcount'),
      timestamp: readOptionalString(entry, 'timestamp'),
      file_url: buildWikimediaFilePageUrl(title),
    });
  }

  return {
    query,
    total_hits: totalHits,
    offset,
    next_offset: nextOffset,
    results,
  };
}

export function parseWikimediaFileResponse(payload: unknown, requestedTitle: string): WikimediaFileRecord {
  if (!isPlainRecord(payload)) {
    throw new RecordRuntimeError('Wikimedia Commons file lookup returned non-object JSON.');
  }
  assertNoMediaWikiError(payload);

  const queryObj = payload['query'];
  const pagesObj = isPlainRecord(queryObj) ? queryObj['pages'] : undefined;
  if (!isPlainRecord(pagesObj)) {
    throw new RecordRuntimeError('Wikimedia Commons file lookup returned an unexpected JSON shape.');
  }

  const pageValues = Object.values(pagesObj);
  const firstPage = pageValues[0];
  if (!isPlainRecord(firstPage)) {
    throw new RecordRuntimeError(`Wikimedia Commons file not found: ${requestedTitle}`);
  }
  if ('missing' in firstPage) {
    const missingTitle = readOptionalString(firstPage, 'title') ?? requestedTitle;
    throw new RecordRuntimeError(`Wikimedia Commons file not found: ${missingTitle}`);
  }

  const pageid = readOptionalNumber(firstPage, 'pageid');
  const title = readOptionalString(firstPage, 'title') ?? requestedTitle;
  const imageinfoArr = Array.isArray(firstPage['imageinfo']) ? firstPage['imageinfo'] : [];
  const info = imageinfoArr[0];
  if (pageid === null || !isPlainRecord(info)) {
    throw new RecordRuntimeError(`Wikimedia Commons file has no imageinfo metadata: ${title}`);
  }

  const ext = isPlainRecord(info['extmetadata']) ? info['extmetadata'] : {};
  const directUrl = readOptionalString(info, 'url');
  const descriptionUrl = readOptionalString(info, 'descriptionurl') ?? buildWikimediaFilePageUrl(title);
  const artist = readExtMetadataString(ext, 'Artist');
  const date = readExtMetadataString(ext, 'DateTimeOriginal') ?? readExtMetadataString(ext, 'DateTime');
  const description =
    readExtMetadataString(ext, 'ImageDescription') ?? readExtMetadataString(ext, 'ObjectName');
  const credit = readExtMetadataString(ext, 'Credit');
  const licenseShortName = readExtMetadataString(ext, 'LicenseShortName');
  const licenseCode = readExtMetadataString(ext, 'License');
  const licenseUrl = readExtMetadataString(ext, 'LicenseUrl');
  const usageTerms = readExtMetadataString(ext, 'UsageTerms');
  const copyrighted = parseExtBoolean(readExtMetadataString(ext, 'Copyrighted'));
  const attributionRequired = parseExtBoolean(readExtMetadataString(ext, 'AttributionRequired'));

  const rights = classifyWikimediaLicense({
    licenseShortName,
    licenseCode,
    usageTerms,
    copyrighted,
  });

  const citation = formatWikimediaCitation({
    title,
    artist,
    date,
    descriptionUrl,
    directUrl,
    licenseShortName,
  });

  return {
    pageid,
    title,
    direct_url: directUrl,
    description_url: descriptionUrl,
    mime: readOptionalString(info, 'mime'),
    width: readOptionalNumber(info, 'width'),
    height: readOptionalNumber(info, 'height'),
    size_bytes: readOptionalNumber(info, 'size'),
    uploaded_at: readOptionalString(info, 'timestamp'),
    uploader: readOptionalString(info, 'user'),
    artist,
    date,
    description,
    credit,
    license_short_name: licenseShortName,
    license_code: licenseCode,
    license_url: licenseUrl,
    usage_terms: usageTerms,
    copyrighted,
    attribution_required: attributionRequired,
    rights_status: rights.rights_status,
    rights_verified_open: rights.rights_verified_open,
    citation,
  };
}

function resolveSearchQuery(positionals: readonly string[], queryOpt: string | undefined): string {
  const parts = positionals.map((part) => part.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom wikimedia search "courthouse"');
  }
  return query;
}

async function runWikimediaSearch(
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
          usage: 'kinloom wikimedia search [QUERY...] [--query Q] [--limit N] [--offset N] [--json]',
          summary: 'Search Wikimedia Commons files in namespace 6 (no API key required).',
          options: SEARCH_OPTIONS,
        })
      ),
    };
  }

  const query = resolveSearchQuery(parsed.positionals, getStringOption(parsed, 'queryOpt'));
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const offset = getNumberOption(parsed, 'offset') ?? 0;
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildWikimediaSearchUrl({ query, limit, offset });
  const { data } = await httpGetJson(apiUrl, {
    userAgent: WIKIMEDIA_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: WIKIMEDIA_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const result = parseWikimediaSearchResponse(data, query, offset, limit);
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
  }

  const lines: string[] = [
    `Wikimedia Commons: ${result.total_hits} file(s) matched "${result.query}" (showing ${result.results.length}, offset ${result.offset})`,
  ];
  for (const hit of result.results) {
    lines.push(`- ${hit.title} (pageid ${hit.pageid})`);
    if (hit.snippet) {
      lines.push(`  ${hit.snippet}`);
    }
    lines.push(`  ${hit.file_url}`);
  }
  if (result.next_offset !== null) {
    lines.push(`Next page: --offset ${result.next_offset}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runWikimediaFile(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, FILE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom wikimedia file <File:Title> [--json]',
          summary: 'Fetch full imageinfo and extmetadata for a Wikimedia Commons file.',
          options: FILE_OPTIONS,
        })
      ),
    };
  }

  const rawTitle = parsed.positionals.join(' ').trim();
  const normalizedTitle = normalizeWikimediaFileTitle(rawTitle);
  const asJson = getBooleanOption(parsed, 'asJson');

  const apiUrl = buildWikimediaFileUrl(normalizedTitle);
  const { data } = await httpGetJson(apiUrl, {
    userAgent: WIKIMEDIA_USER_AGENT,
    headers: { Accept: 'application/json' },
    urlPolicy: WIKIMEDIA_URL_POLICY,
    rejectAntiBotChallenge: true,
    maxAttempts: 4,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  const record = parseWikimediaFileResponse(data, normalizedTitle);
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, record) };
  }

  const dims =
    record.width !== null && record.height !== null ? `${record.width}x${record.height}` : 'unknown';
  const lines: string[] = [
    `${record.title} (pageid ${record.pageid})`,
    `License: ${record.license_short_name ?? 'unknown'} [${record.rights_status}; open=${record.rights_verified_open ? 'yes' : 'no'}]`,
    `MIME / Dimensions: ${record.mime ?? 'unknown'} | ${dims}${record.size_bytes !== null ? ` (${record.size_bytes} bytes)` : ''}`,
    `Artist: ${record.artist ?? 'unknown'}`,
    `Date: ${record.date ?? 'unknown'}`,
  ];
  if (record.direct_url) {
    lines.push(`Direct URL: ${record.direct_url}`);
  }
  if (record.description_url) {
    lines.push(`Description URL: ${record.description_url}`);
  }
  lines.push(`Citation: ${record.citation}`);
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runWikimediaCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderWikimediaRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'search':
        return await runWikimediaSearch(rest, ctx);
      case 'file':
        return await runWikimediaFile(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom wikimedia --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
