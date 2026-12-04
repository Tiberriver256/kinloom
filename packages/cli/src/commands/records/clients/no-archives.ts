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

export const NO_NB_API_BASE = 'https://api.nb.no';
export const NO_NB_ITEMS_URL = `${NO_NB_API_BASE}/catalog/v1/items`;
export const NO_NB_WEB_BASE = 'https://www.nb.no';
export const NO_DIGITALARKIVET_BASE = 'https://www.digitalarkivet.no';
export const NO_DIGITALARKIVET_PERSONS_URL = `${NO_DIGITALARKIVET_BASE}/en/search/persons/advanced`;

const NO_NB_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['api.nb.no'],
  blockPrivateIps: true,
};

const NO_DIGITALARKIVET_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.digitalarkivet.no', 'digitalarkivet.no'],
  blockPrivateIps: true,
};

export type NoNbMediaTypeChoice =
  | 'all'
  | 'books'
  | 'newspapers'
  | 'photos'
  | 'periodicals'
  | 'maps'
  | 'bøker'
  | 'aviser'
  | 'bilder'
  | 'tidsskrift'
  | 'kart';

const NB_MEDIATYPE_MAP: Readonly<Record<NoNbMediaTypeChoice, string | null>> = {
  all: null,
  books: 'bøker',
  bøker: 'bøker',
  newspapers: 'aviser',
  aviser: 'aviser',
  photos: 'bilder',
  bilder: 'bilder',
  periodicals: 'tidsskrift',
  tidsskrift: 'tidsskrift',
  maps: 'kart',
  kart: 'kart',
};

const NB_MEDIATYPE_CHOICES: readonly NoNbMediaTypeChoice[] = [
  'all',
  'books',
  'newspapers',
  'photos',
  'periodicals',
  'maps',
  'bøker',
  'aviser',
  'bilder',
  'tidsskrift',
  'kart',
];

export interface NoNbItem {
  readonly id: string;
  readonly title: string;
  readonly creators: readonly string[];
  readonly media_types: readonly string[];
  readonly issued: string | null;
  readonly publisher: string | null;
  readonly languages: readonly string[];
  readonly is_digital: boolean;
  readonly is_public_domain: boolean;
  readonly viewability: string | null;
  readonly url: string;
  readonly iiif_manifest: string | null;
}

export interface NoNbCatalogResult {
  readonly page: number;
  readonly size: number;
  readonly total: number | null;
  readonly total_pages: number | null;
  readonly next_url: string | null;
  readonly results: readonly NoNbItem[];
}

export interface NoDigitalarkivetPersonHit {
  readonly record_id: string | null;
  readonly name: string;
  readonly born: string | null;
  readonly gender: string | null;
  readonly domicile: string | null;
  readonly event_date: string | null;
  readonly position: string | null;
  readonly role: string | null;
  readonly source_title: string | null;
  readonly source_url: string | null;
  readonly url: string;
}

export interface NoDigitalarkivetParseResult {
  readonly total: number | null;
  readonly next_url: string | null;
  readonly results: readonly NoDigitalarkivetPersonHit[];
}

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  library: 'nb',
  books: 'nb',
  newspapers: 'nb',
  photos: 'nb',
  catalog: 'nb',
  digitalarkivet: 'persons',
  person: 'persons',
  search: 'persons',
  da: 'persons',
};

const NB_OPTIONS: readonly OptionSpec[] = [
  { key: 'queryOpt', kind: 'string', flags: ['--query', '-q'], metavar: 'QUERY', help: 'Search terms.' },
  {
    key: 'mediaType',
    kind: 'string',
    flags: ['--media-type', '-m'],
    choices: NB_MEDIATYPE_CHOICES,
    default: 'all',
    metavar: 'TYPE',
    help: 'NB media type facet: all, books (bøker), newspapers (aviser), photos (bilder), periodicals (tidsskrift), maps (kart).',
  },
  {
    key: 'from',
    kind: 'integer',
    flags: ['--from'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Optional start year filter (1000..2100).',
  },
  {
    key: 'to',
    kind: 'integer',
    flags: ['--to'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Optional end year filter (1000..2100).',
  },
  {
    key: 'digitalOnly',
    kind: 'boolean',
    flags: ['--digital-only'],
    help: 'Restrict to digitally accessible NB items.',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 0,
    max: 500,
    default: 0,
    metavar: 'N',
    help: '0-based NB catalog page number (default: 0).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum items to return per page (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const PERSONS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'NAME',
    help: 'Full name or surname (splits "First Last" when --first/--last are omitted).',
  },
  {
    key: 'firstName',
    kind: 'string',
    flags: ['--first', '--firstname'],
    metavar: 'NAME',
    help: 'Given name filter (firstname).',
  },
  {
    key: 'lastName',
    kind: 'string',
    flags: ['--last', '--lastname'],
    metavar: 'SURNAME',
    help: 'Surname / patronymic filter (lastname).',
  },
  {
    key: 'birthFrom',
    kind: 'integer',
    flags: ['--birth-from'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Birth year lower bound (birth_year_from).',
  },
  {
    key: 'birthTo',
    kind: 'integer',
    flags: ['--birth-to'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Birth year upper bound (birth_year_to).',
  },
  {
    key: 'birthPlace',
    kind: 'string',
    flags: ['--birth-place'],
    metavar: 'PLACE',
    help: 'Place of birth filter (birth_place).',
  },
  {
    key: 'domicile',
    kind: 'string',
    flags: ['--domicile'],
    metavar: 'PLACE',
    help: 'Residence / farm / parish domicile filter (domicile).',
  },
  {
    key: 'from',
    kind: 'integer',
    flags: ['--from'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Event year lower bound (event_year_from).',
  },
  {
    key: 'to',
    kind: 'integer',
    flags: ['--to'],
    min: 1000,
    max: 2100,
    metavar: 'YEAR',
    help: 'Event year upper bound (event_year_to).',
  },
  {
    key: 'page',
    kind: 'integer',
    flags: ['--page'],
    min: 1,
    max: 500,
    default: 1,
    metavar: 'N',
    help: '1-based results page number (default: 1).',
  },
  {
    key: 'limit',
    kind: 'integer',
    flags: ['--limit', '-n'],
    min: 1,
    max: 50,
    default: 10,
    metavar: 'N',
    help: 'Maximum person records to return (1..50, default: 10).',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

const NB_SPEC: CommandParseSpec = { options: NB_OPTIONS, allowPositionals: true };
const PERSONS_SPEC: CommandParseSpec = { options: PERSONS_OPTIONS, allowPositionals: true };

export function renderNoArchivesRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom no-archives <command> [options]',
    summary:
      'Query Norwegian open archives: National Library of Norway (api.nb.no) HAL+JSON catalog and Digitalarkivet person search.',
    subcommands: [
      {
        name: 'nb',
        summary:
          'Search National Library of Norway (Nasjonalbiblioteket) books, newspapers, and photos (aliases: library, books, newspapers, photos, catalog).',
      },
      {
        name: 'persons',
        summary:
          'Search Digitalarkivet (National Archives of Norway) advanced person index (aliases: digitalarkivet, person, search, da).',
      },
    ],
  });
}

function resolveUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.toLowerCase().startsWith('javascript:') ||
    trimmed.toLowerCase().startsWith('mailto:')
  ) {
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

function normalizeHttpsPort(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' && parsed.port === '443') {
      parsed.port = '';
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function validateYearBounds(
  from: number | undefined,
  to: number | undefined,
  fromFlag: string,
  toFlag: string
): void {
  if (from !== undefined && to !== undefined && from > to) {
    throw new CliValidationError(`${fromFlag} (${from}) must be <= ${toFlag} (${to}).`);
  }
}

export function buildNbSearchUrl(options: {
  readonly query: string;
  readonly mediaType?: NoNbMediaTypeChoice | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly digitalOnly?: boolean | undefined;
  readonly page?: number | undefined;
  readonly size?: number | undefined;
}): string {
  const url = new URL(NO_NB_ITEMS_URL);
  url.searchParams.set('q', options.query);
  const facet = options.mediaType ? NB_MEDIATYPE_MAP[options.mediaType] : null;
  if (facet) {
    url.searchParams.append('filter', `mediatype:${facet}`);
  }
  if (options.from !== undefined || options.to !== undefined) {
    const start = options.from !== undefined ? `${options.from}0101` : '*';
    const end = options.to !== undefined ? `${options.to}1231` : '*';
    url.searchParams.append('filter', `date:[${start} TO ${end}]`);
  }
  if (options.digitalOnly) {
    url.searchParams.set('digitalAccessibleOnly', 'true');
  }
  url.searchParams.set('page', String(options.page ?? 0));
  url.searchParams.set('size', String(options.size ?? 10));
  return url.toString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined;
}

function prop(rec: Record<string, unknown> | undefined, key: string): unknown {
  return rec ? rec[key] : undefined;
}

function readTrimmedString(value: unknown): string | null {
  return typeof value === 'string' ? collapseWhitespace(value) || null : null;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    const trimmed = readTrimmedString(item);
    if (trimmed) {
      out.push(trimmed);
    }
  }
  return out;
}

function extractNbLinkHref(links: unknown, rel: string): string | null {
  const href = readTrimmedString(prop(asRecord(prop(asRecord(links), rel)), 'href'));
  return href ? normalizeHttpsPort(href) : null;
}

export function parseNbCatalogJson(raw: unknown, limit: number): NoNbCatalogResult {
  const root = asRecord(raw);
  if (!root) {
    throw new RecordRuntimeError('National Library of Norway API returned a non-object JSON payload.');
  }

  const pageObj = asRecord(prop(root, 'page'));
  const pageNum = readFiniteNumber(prop(pageObj, 'number')) ?? 0;
  const pageSize = readFiniteNumber(prop(pageObj, 'size')) ?? limit;
  const total = readFiniteNumber(prop(pageObj, 'totalElements'));
  const totalPages = readFiniteNumber(prop(pageObj, 'totalPages'));
  const nextUrl = extractNbLinkHref(prop(root, '_links'), 'next');

  const embedded = asRecord(prop(root, '_embedded'));
  const embeddedItems = prop(embedded, 'items');
  const rawItems = Array.isArray(embeddedItems) ? embeddedItems : [];

  const results: NoNbItem[] = [];
  for (const entry of rawItems) {
    if (results.length >= limit) {
      break;
    }
    const itemRec = asRecord(entry);
    if (!itemRec) {
      continue;
    }
    const id = readTrimmedString(prop(itemRec, 'id')) ?? '';
    const metadata = asRecord(prop(itemRec, 'metadata'));
    const accessInfo = asRecord(prop(itemRec, 'accessInfo'));
    const originInfo = asRecord(prop(metadata, 'originInfo'));
    const identifiers = asRecord(prop(metadata, 'identifiers'));

    let title = readTrimmedString(prop(metadata, 'title')) ?? '';
    const titleInfos = prop(metadata, 'titleInfos');
    if (!title && Array.isArray(titleInfos)) {
      for (const info of titleInfos) {
        const alt = readTrimmedString(prop(asRecord(info), 'title'));
        if (alt) {
          title = alt;
          break;
        }
      }
    }
    if (!title && !id) {
      continue;
    }

    const languages: string[] = [];
    const rawLanguages = prop(metadata, 'languages');
    if (Array.isArray(rawLanguages)) {
      for (const lang of rawLanguages) {
        const code = readTrimmedString(prop(asRecord(lang), 'code')) ?? readTrimmedString(lang);
        if (code) {
          languages.push(code);
        }
      }
    }

    const urn = readTrimmedString(prop(identifiers, 'urn')) ?? '';
    const itemLinks = prop(itemRec, '_links');
    const selfUrl = extractNbLinkHref(itemLinks, 'self');
    const iiifManifest = extractNbLinkHref(itemLinks, 'presentation');
    const slug = urn || id;
    const publicUrl = slug
      ? `${NO_NB_WEB_BASE}/items/${encodeURIComponent(slug)}`
      : (selfUrl ?? NO_NB_ITEMS_URL);

    results.push({
      id: id || urn || publicUrl,
      title: title || id,
      creators: readStringArray(prop(metadata, 'creators')),
      media_types: readStringArray(prop(metadata, 'mediaTypes')),
      issued: readTrimmedString(prop(originInfo, 'issued')),
      publisher: readTrimmedString(prop(originInfo, 'publisher')),
      languages,
      is_digital: prop(accessInfo, 'isDigital') === true,
      is_public_domain: prop(accessInfo, 'isPublicDomain') === true,
      viewability: readTrimmedString(prop(accessInfo, 'viewability')),
      url: publicUrl,
      iiif_manifest: iiifManifest,
    });
  }

  return {
    page: pageNum,
    size: pageSize,
    total,
    total_pages: totalPages,
    next_url: nextUrl,
    results,
  };
}

export function buildDigitalarkivetPersonsUrl(options: {
  readonly firstName?: string | undefined;
  readonly lastName?: string | undefined;
  readonly birthFrom?: number | undefined;
  readonly birthTo?: number | undefined;
  readonly birthPlace?: string | undefined;
  readonly domicile?: string | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly page?: number | undefined;
}): string {
  const url = new URL(NO_DIGITALARKIVET_PERSONS_URL);
  if (options.firstName?.trim()) {
    url.searchParams.set('firstname', options.firstName.trim());
  }
  if (options.lastName?.trim()) {
    url.searchParams.set('lastname', options.lastName.trim());
  }
  if (options.birthFrom !== undefined) {
    url.searchParams.set('birth_year_from', String(options.birthFrom));
  }
  if (options.birthTo !== undefined) {
    url.searchParams.set('birth_year_to', String(options.birthTo));
  }
  if (options.birthPlace?.trim()) {
    url.searchParams.set('birth_place', options.birthPlace.trim());
  }
  if (options.domicile?.trim()) {
    url.searchParams.set('domicile', options.domicile.trim());
  }
  if (options.from !== undefined) {
    url.searchParams.set('event_year_from', String(options.from));
  }
  if (options.to !== undefined) {
    url.searchParams.set('event_year_to', String(options.to));
  }
  if (options.page !== undefined && options.page > 1) {
    url.searchParams.set('page', String(options.page));
  }
  return url.toString();
}

function stripFieldLabel(raw: string, labelPattern: RegExp): string | null {
  const cleaned = collapseWhitespace(raw.replace(labelPattern, ''));
  return cleaned || null;
}

export function parseDigitalarkivetPersonsHtml(html: string, limit: number): NoDigitalarkivetParseResult {
  const $ = loadHtml(html);

  const dataHits = $('[data-hits]').first().attr('data-hits')?.trim();
  const textHitsMatch = /resulted\s+in\s+([\d,.\s]+)\s+hits?/i.exec(html);
  const rawHits = dataHits || textHitsMatch?.[1];
  const parsedTotal = rawHits ? Number.parseInt(rawHits.replace(/[,.\s]/g, ''), 10) : Number.NaN;
  const total = Number.isFinite(parsedTotal) ? parsedTotal : null;

  const nextHref = $('.pagination a[title="Next"], .pagination a[rel="next"]').first().attr('href');
  const nextUrl = resolveUrlAgainst(nextHref, NO_DIGITALARKIVET_BASE);

  const results: NoDigitalarkivetPersonHit[] = [];
  const seen = new Set<string>();

  $('#searchResultList .unit, .result-list .unit').each((_idx, el) => {
    if (results.length >= limit) {
      return;
    }
    const card = $(el);
    const linkEl = card.find('.name a[href]').first();
    const url = resolveUrlAgainst(linkEl.attr('href'), NO_DIGITALARKIVET_BASE);
    if (!url) {
      return;
    }

    const bornRaw = collapseWhitespace(linkEl.find('.born').first().text());
    const linkClone = linkEl.clone();
    linkClone.find('.born').remove();
    const name = collapseWhitespace(linkClone.text());
    if (!name) {
      return;
    }

    const dedupeKey = `${name}|${url}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);

    const srGender = collapseWhitespace(card.find('.gender .sr-only').first().text())
      .replace(/^\(/, '')
      .replace(/\)$/, '')
      .trim();
    let gender: string | null = srGender || null;
    if (!gender) {
      if (card.find('.gender .fa-venus').length > 0) {
        gender = 'female';
      } else if (card.find('.gender .fa-mars').length > 0) {
        gender = 'male';
      }
    }

    const domicile = stripFieldLabel(card.find('.place').first().text(), /^(?:Domicile|Bosted)\s*:\s*/i);
    const eventDate = stripFieldLabel(card.find('.action').first().text(), /^(?:H|Event|Hendelse)\s*:\s*/i);
    const position = stripFieldLabel(
      card.find('.stilling-stand').first().text(),
      /^(?:Pos\.?\/Status|Stilling\/stand)\s*:\s*/i
    );
    const role = stripFieldLabel(card.find('.role').first().text(), /^(?:Role|Rolle)\s*:\s*/i);

    const sourceLink = card.find('.source a[href]').first();
    const sourceTitle = collapseWhitespace(sourceLink.text()) || null;
    const sourceUrl = resolveUrlAgainst(sourceLink.attr('href'), NO_DIGITALARKIVET_BASE);
    const recordId = /\/view\/([^?#]+)/i.exec(url)?.[1] ?? null;

    results.push({
      record_id: recordId,
      name,
      born: bornRaw || null,
      gender,
      domicile,
      event_date: eventDate,
      position,
      role,
      source_title: sourceTitle,
      source_url: sourceUrl,
      url,
    });
  });

  return { total, next_url: nextUrl, results };
}

function resolveNameParts(
  positionals: readonly string[],
  queryOpt: string | undefined,
  firstNameOpt: string | undefined,
  lastNameOpt: string | undefined
): { readonly firstName: string | undefined; readonly lastName: string | undefined } {
  let firstName = firstNameOpt?.trim() || undefined;
  let lastName = lastNameOpt?.trim() || undefined;
  const parts = positionals.map((p) => p.trim()).filter(Boolean);
  if (queryOpt?.trim()) {
    parts.unshift(queryOpt.trim());
  }
  const combined = parts.join(' ').trim();
  if (combined && !firstName && !lastName) {
    const tokens = combined.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      lastName = tokens[0];
    } else if (tokens.length >= 2) {
      lastName = tokens[tokens.length - 1];
      firstName = tokens.slice(0, -1).join(' ');
    }
  }
  return { firstName, lastName };
}

async function runNoNb(argv: readonly string[], ctx: RecordCommandContext): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, NB_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom no-archives nb [QUERY...] [--query Q] [--media-type TYPE] [--from YEAR] [--to YEAR] [--digital-only] [--page N] [--limit N] [--json]',
          summary:
            'Search National Library of Norway (api.nb.no) HAL+JSON catalog across books, newspapers, photos, periodicals, and maps.',
          options: NB_OPTIONS,
        })
      ),
    };
  }

  const parts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    parts.unshift(queryOpt);
  }
  const query = parts.join(' ').trim();
  if (!query) {
    throw new CliValidationError('Missing search query. Example: kinloom no-archives nb "Nils Lindholm"');
  }

  const mediaType = getStringOption(parsed, 'mediaType') as NoNbMediaTypeChoice;
  const from = getNumberOption(parsed, 'from');
  const to = getNumberOption(parsed, 'to');
  const digitalOnly = getBooleanOption(parsed, 'digitalOnly');
  const page = getNumberOption(parsed, 'page') as number;
  const limit = getNumberOption(parsed, 'limit') as number;
  const asJson = getBooleanOption(parsed, 'asJson');
  validateYearBounds(from, to, '--from', '--to');

  const requestUrl = buildNbSearchUrl({
    query,
    mediaType,
    from,
    to,
    digitalOnly,
    page,
    size: limit,
  });

  const resp = await httpRequest(requestUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/hal+json, application/json' },
    urlPolicy: NO_NB_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `National Library of Norway API returned HTTP ${resp.status} for ${requestUrl}`
    );
  }
  if (looksLikeHtmlErrorPage(resp.bytes)) {
    throw new RecordRuntimeError(
      `Expected HAL+JSON from National Library of Norway (${requestUrl}), but received an HTML page.`
    );
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(resp.bytes.toString('utf8'));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid JSON from National Library of Norway API: ${message}`);
  }

  const catalog = parseNbCatalogJson(rawJson, limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query,
        media_type: mediaType,
        from: from ?? null,
        to: to ?? null,
        digital_only: digitalOnly,
        request_url: requestUrl,
        page: catalog.page,
        size: catalog.size,
        total: catalog.total,
        total_pages: catalog.total_pages,
        next_url: catalog.next_url,
        count: catalog.results.length,
        results: catalog.results,
      }),
    };
  }

  const totalLabel =
    catalog.total !== null
      ? `${catalog.total} total (${catalog.results.length} shown)`
      : `${catalog.results.length} shown`;
  const lines: string[] = [
    `National Library of Norway (NB): ${totalLabel} for "${query}" (page ${catalog.page})`,
  ];
  for (const item of catalog.results) {
    const meta = [
      item.issued,
      item.media_types.join(','),
      item.creators.slice(0, 2).join('; '),
      item.is_digital ? 'digital' : null,
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${item.title}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${item.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

async function runNoPersons(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, PERSONS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom no-archives persons [NAME...] [--first NAME] [--last SURNAME] [--birth-from YEAR] [--birth-to YEAR] [--birth-place PLACE] [--domicile PLACE] [--from YEAR] [--to YEAR] [--page N] [--limit N] [--json]',
          summary: 'Search Digitalarkivet (National Archives of Norway) advanced person index.',
          options: PERSONS_OPTIONS,
        })
      ),
    };
  }

  const { firstName, lastName } = resolveNameParts(
    parsed.positionals,
    getStringOption(parsed, 'queryOpt'),
    getStringOption(parsed, 'firstName'),
    getStringOption(parsed, 'lastName')
  );
  const birthFrom = getNumberOption(parsed, 'birthFrom');
  const birthTo = getNumberOption(parsed, 'birthTo');
  const birthPlace = getStringOption(parsed, 'birthPlace')?.trim() || undefined;
  const domicile = getStringOption(parsed, 'domicile')?.trim() || undefined;
  const from = getNumberOption(parsed, 'from');
  const to = getNumberOption(parsed, 'to');
  const page = getNumberOption(parsed, 'page') as number;
  const limit = getNumberOption(parsed, 'limit') as number;
  const asJson = getBooleanOption(parsed, 'asJson');

  if (!firstName && !lastName && !birthPlace && !domicile) {
    throw new CliValidationError(
      'Provide at least one search filter (NAME, --first, --last, --birth-place, or --domicile). Example: kinloom no-archives persons "Nils Lindholm"'
    );
  }
  validateYearBounds(birthFrom, birthTo, '--birth-from', '--birth-to');
  validateYearBounds(from, to, '--from', '--to');

  const searchUrl = buildDigitalarkivetPersonsUrl({
    firstName,
    lastName,
    birthFrom,
    birthTo,
    birthPlace,
    domicile,
    from,
    to,
    page,
  });

  const resp = await httpRequest(searchUrl, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    urlPolicy: NO_DIGITALARKIVET_POLICY,
    maxAttempts: 3,
    rejectAntiBotChallenge: true,
    throwOnHttpError: false,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
  });

  if (resp.status < 200 || resp.status >= 300) {
    throw new RecordRuntimeError(
      `Digitalarkivet person search returned HTTP ${resp.status} for ${searchUrl}`
    );
  }

  const parsedHtml = parseDigitalarkivetPersonsHtml(resp.bytes.toString('utf8'), limit);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        first_name: firstName ?? null,
        last_name: lastName ?? null,
        birth_from: birthFrom ?? null,
        birth_to: birthTo ?? null,
        birth_place: birthPlace ?? null,
        domicile: domicile ?? null,
        from: from ?? null,
        to: to ?? null,
        page,
        search_url: searchUrl,
        total: parsedHtml.total,
        next_url: parsedHtml.next_url,
        count: parsedHtml.results.length,
        results: parsedHtml.results,
      }),
    };
  }

  const queryLabel = [firstName, lastName, domicile, birthPlace].filter(Boolean).join(' ');
  const totalLabel =
    parsedHtml.total !== null
      ? `${parsedHtml.total} total (${parsedHtml.results.length} shown)`
      : `${parsedHtml.results.length} shown`;
  const lines: string[] = [`Digitalarkivet Persons: ${totalLabel} for "${queryLabel}" (page ${page})`];
  for (const hit of parsedHtml.results) {
    const meta = [hit.born, hit.domicile, hit.event_date, hit.role, hit.source_title]
      .filter(Boolean)
      .join(' | ');
    lines.push(`- ${hit.name}${meta ? ` | ${meta}` : ''}`);
    lines.push(`  ${hit.url}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export const runNoArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderNoArchivesRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'nb':
        return await runNoNb(rest, ctx);
      case 'persons':
        return await runNoPersons(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom no-archives --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
