import { CliValidationError } from '../../../../errors.js';
import {
  type CommandParseSpec,
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type OptionSpec,
  parseCommandArgs,
} from '../../runtime/args.js';
import {
  AntiBotChallengeError,
  DEFAULT_USER_AGENT,
  HttpStatusError,
  httpRequest,
  looksLikeHtmlErrorPage,
  type UrlSecurityPolicy,
} from '../../runtime/http.js';
import { parseXml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';

export const DELPHER_SRU_BASE = 'https://jsru.kb.nl/sru/sru';
export const DELPHER_RESOLVER_BASE = 'https://resolver.kb.nl/resolve';
export const GEMEENTE_BASE = 'https://www.gemeentegeschiedenis.nl/gemeentenaam';

export const DELPHER_COLLECTIONS = ['articles', 'books', 'periodicals'] as const;
export type DelpherCollection = (typeof DELPHER_COLLECTIONS)[number];

export interface DelpherCollectionSpec {
  readonly sruCollection: string;
  readonly viewPath: string;
  readonly viewColl: string;
  readonly label: string;
}

export const DELPHER_COLLECTION_SPECS: Readonly<Record<DelpherCollection, DelpherCollectionSpec>> = {
  articles: {
    sruCollection: 'DDD_artikel',
    viewPath: 'kranten',
    viewColl: 'ddd',
    label: 'articles',
  },
  books: {
    sruCollection: 'BOEKEN_pagina',
    viewPath: 'boeken',
    viewColl: 'boeken',
    label: 'book pages',
  },
  periodicals: {
    sruCollection: 'DTS_pagina',
    viewPath: 'tijdschriften',
    viewColl: 'dts',
    label: 'periodical pages',
  },
};

const DELPHER_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['jsru.kb.nl'],
  blockPrivateIps: true,
};

const DELPHER_RESOLVER_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['resolver.kb.nl'],
  blockPrivateIps: true,
};

const GEMEENTE_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['www.gemeentegeschiedenis.nl', 'gemeentegeschiedenis.nl'],
  blockPrivateIps: true,
};

const DELPHER_URN_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{1,200}$/;

export interface DelpherArticleHit {
  readonly title: string;
  readonly date: string | null;
  readonly publisher: string | null;
  readonly article_type: string | null;
  readonly source: string | null;
  readonly identifier: string | null;
  readonly delpher_url: string | null;
  readonly ocr_text?: string | null;
  readonly ocr_error?: string;
}

export interface DelpherOcrDocument {
  readonly title: string | null;
  readonly paragraphs: readonly string[];
  readonly text: string;
}

export interface GemeenteHistory {
  readonly name: string;
  readonly uri: string;
  readonly province: string | null;
  readonly cbs_code: string | null;
  readonly amsterdam_code: string | null;
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly absorbed: readonly string[];
  readonly absorbed_by: readonly string[];
  readonly departement: string | null;
}

const DELPHER_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'queryOpt',
    kind: 'string',
    flags: ['--query', '-q'],
    metavar: 'QUERY',
    help: 'Search query string.',
  },
  {
    key: 'collection',
    kind: 'string',
    flags: ['--collection', '-c'],
    choices: DELPHER_COLLECTIONS,
    default: 'articles',
    metavar: 'COLLECTION',
    help: 'KB Delpher SRU collection: articles, books, or periodicals (default: articles).',
  },
  {
    key: 'from',
    kind: 'string',
    flags: ['--from'],
    metavar: 'DATE',
    help: 'Start year or date (YYYY or YYYY-MM-DD).',
  },
  {
    key: 'to',
    kind: 'string',
    flags: ['--to'],
    metavar: 'DATE',
    help: 'End year or date (YYYY or YYYY-MM-DD).',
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
  {
    key: 'start',
    kind: 'integer',
    flags: ['--start'],
    min: 1,
    default: 1,
    metavar: 'N',
    help: '1-based startRecord offset (default: 1).',
  },
  {
    key: 'ocr',
    kind: 'boolean',
    flags: ['--ocr'],
    help: 'Fetch full normalized OCR text from resolver.kb.nl for each hit with a URN.',
  },
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const DELPHER_PARSE_SPEC: CommandParseSpec = {
  options: DELPHER_OPTIONS,
  allowPositionals: true,
};

const DELPHER_OCR_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const DELPHER_OCR_PARSE_SPEC: CommandParseSpec = {
  options: DELPHER_OCR_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'urn',
};

const GEMEENTE_OPTIONS: readonly OptionSpec[] = [
  { key: 'asJson', kind: 'boolean', flags: ['--json'], help: 'Emit structured JSON output.' },
];

export const GEMEENTE_PARSE_SPEC: CommandParseSpec = {
  options: GEMEENTE_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  positionalLabel: 'name',
};

export function renderDelpherHelp(): string {
  return formatCommandUsage({
    usage:
      'kinloom openarchieven delpher [QUERY...] [--query Q] [--collection articles|books|periodicals] [--from YYYY] [--to YYYY] [--limit N] [--ocr] [--json]',
    summary:
      'Search Dutch historical newspapers, books, and periodicals via Koninklijke Bibliotheek open Delpher SRU API.',
    options: DELPHER_OPTIONS,
  });
}

export function renderDelpherOcrHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom openarchieven delpher-ocr <URN|URL> [--json]',
    summary: 'Fetch and normalize full OCR XML from KB resolver.kb.nl for a Delpher URN or resolver URL.',
    options: DELPHER_OCR_OPTIONS,
  });
}

export function renderGemeenteHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom openarchieven gemeente <NAME> [--json]',
    summary: 'Look up Dutch municipal boundary and amalgamation history via gemeentegeschiedenis.nl.',
    options: GEMEENTE_OPTIONS,
  });
}

function normalizeTextNfc(value: string): string {
  let out = '';
  const nfc = value.normalize('NFC');
  for (let i = 0; i < nfc.length; i += 1) {
    const code = nfc.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      out += nfc[i];
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeDateBound(raw: string, edge: 'start' | 'end', flag: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return edge === 'start' ? `${trimmed}-01-01` : `${trimmed}-12-31`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  throw new CliValidationError(`Invalid ${flag} value '${raw}' (expected YYYY or YYYY-MM-DD).`);
}

export function buildDelpherCql(
  rawQuery: string,
  options: { readonly from?: string | undefined; readonly to?: string | undefined }
): string {
  const query = rawQuery.normalize('NFC').trim();
  if (!query) {
    throw new CliValidationError(
      'Missing Delpher search query. Example: kinloom openarchieven delpher --query "Rotterdam"'
    );
  }
  if (!options.from && !options.to) {
    return query;
  }
  const fromDate = options.from ? normalizeDateBound(options.from, 'start', '--from') : '1600-01-01';
  const toDate = options.to ? normalizeDateBound(options.to, 'end', '--to') : '1995-12-31';
  if (fromDate > toDate) {
    throw new CliValidationError(`Invalid date range: --from (${fromDate}) is after --to (${toDate}).`);
  }
  return `(${query}) and date within "${fromDate} ${toDate}"`;
}

export function extractDelpherUrn(rawInput: string | null | undefined): string | null {
  if (!rawInput) {
    return null;
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  let candidate: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      candidate = parsed.searchParams.get('urn') ?? parsed.searchParams.get('identifier');
    } catch {
      return null;
    }
  } else {
    candidate = trimmed;
  }

  if (!candidate) {
    return null;
  }
  const cleaned = candidate.trim().replace(/:ocr$/i, '');
  if (!cleaned.includes(':') || !DELPHER_URN_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function buildDelpherOcrUrl(rawUrnOrUrl: string): { readonly urn: string; readonly url: string } {
  const urn = extractDelpherUrn(rawUrnOrUrl);
  if (!urn) {
    throw new CliValidationError(
      `Invalid Delpher URN or resolver URL '${rawUrnOrUrl}'. Example: ddd:010990335:mpeg21:a0080`
    );
  }
  return {
    urn,
    url: `${DELPHER_RESOLVER_BASE}?urn=${urn}:ocr`,
  };
}

function readXmlString(value: unknown): string | null {
  if (typeof value === 'string') {
    const normalized = normalizeTextNfc(value);
    return normalized || null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = readXmlString(item);
      if (found) return found;
    }
  }
  if (isPlainRecord(value) && typeof value['#text'] === 'string') {
    const normalized = normalizeTextNfc(value['#text']);
    return normalized || null;
  }
  return null;
}

function collectXmlText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return normalizeTextNfc(String(node));
  }
  if (Array.isArray(node)) {
    return node
      .map((item) => collectXmlText(item))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  if (isPlainRecord(node)) {
    const parts: string[] = [];
    for (const [key, val] of Object.entries(node)) {
      if (key.startsWith('@_')) {
        continue;
      }
      const chunk = collectXmlText(val);
      if (chunk) {
        parts.push(chunk);
      }
    }
    return normalizeTextNfc(parts.join(' '));
  }
  return '';
}

function delpherUrlFromIdentifier(
  identifier: string | null,
  collection: DelpherCollection = 'articles'
): string | null {
  if (!identifier) {
    return null;
  }
  const urn = extractDelpherUrn(identifier);
  if (urn) {
    const spec = DELPHER_COLLECTION_SPECS[collection];
    return `https://www.delpher.nl/nl/${spec.viewPath}/view?coll=${spec.viewColl}&identifier=${encodeURIComponent(urn)}`;
  }
  return identifier;
}

export function parseDelpherSruXml(
  xml: string,
  collection: DelpherCollection = 'articles'
): {
  readonly total: number;
  readonly results: readonly DelpherArticleHit[];
} {
  const trimmed = xml.trim();
  if (!trimmed) {
    throw new RecordRuntimeError('Unexpected KB Delpher SRU XML response (empty body).');
  }
  if (looksLikeHtmlErrorPage(Buffer.from(trimmed, 'utf8'))) {
    throw new RecordRuntimeError('Unexpected KB Delpher SRU XML response (received HTML).');
  }
  if (!/<\/srw:searchRetrieveResponse\s*>/i.test(trimmed)) {
    throw new RecordRuntimeError('Unexpected KB Delpher SRU XML response.');
  }

  let parsed: unknown;
  try {
    parsed = parseXml(trimmed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid KB Delpher SRU XML response: ${message}`);
  }
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed['srw:searchRetrieveResponse'])) {
    throw new RecordRuntimeError('Unexpected KB Delpher SRU XML response.');
  }
  const root = parsed['srw:searchRetrieveResponse'];
  const diagnostics = root['srw:diagnostics'];
  if (isPlainRecord(diagnostics)) {
    const rawDiag = diagnostics['diag:diagnostic'];
    const firstDiag = Array.isArray(rawDiag) ? rawDiag[0] : rawDiag;
    if (isPlainRecord(firstDiag)) {
      const detail = readXmlString(firstDiag['diag:details']) ?? readXmlString(firstDiag['diag:message']);
      if (detail) {
        throw new RecordRuntimeError(`KB Delpher SRU diagnostic: ${detail}`);
      }
    }
  }

  const totalRaw = readXmlString(root['srw:numberOfRecords']);
  const total = totalRaw ? Number.parseInt(totalRaw, 10) || 0 : 0;
  const recordsWrapper = isPlainRecord(root['srw:records']) ? root['srw:records'] : {};
  const rawRecords = recordsWrapper['srw:record'];
  const list = Array.isArray(rawRecords) ? rawRecords : rawRecords ? [rawRecords] : [];

  const results: DelpherArticleHit[] = [];
  for (const rawRec of list) {
    if (!isPlainRecord(rawRec) || !isPlainRecord(rawRec['srw:recordData'])) {
      continue;
    }
    const data = rawRec['srw:recordData'];
    const identifier = readXmlString(data['dc:identifier']) ?? readXmlString(data['dcx:pageOcrUrl']);
    const rawDate = readXmlString(data['dc:date']);
    const date = rawDate ? rawDate.slice(0, 10).replace(/\//g, '-') : null;
    const recordId = readXmlString(data['dcx:recordIdentifier']);
    const pageNum = readXmlString(data['dcx:sequentialPageNumber']);
    const fallbackTitle = recordId
      ? pageNum
        ? `Record ${recordId} (p. ${pageNum})`
        : `Record ${recordId}`
      : '(untitled)';
    results.push({
      title: readXmlString(data['dc:title']) ?? fallbackTitle,
      date,
      publisher: readXmlString(data['dc:publisher']),
      article_type: readXmlString(data['dc:type']),
      source: readXmlString(data['dc:source']),
      identifier,
      delpher_url: delpherUrlFromIdentifier(identifier, collection),
    });
  }
  return { total, results };
}

export function parseDelpherOcrXml(xml: string): DelpherOcrDocument {
  const trimmed = xml.trim();
  if (!trimmed) {
    throw new RecordRuntimeError('KB resolver returned an empty OCR XML response.');
  }
  if (looksLikeHtmlErrorPage(Buffer.from(trimmed, 'utf8'))) {
    throw new RecordRuntimeError('KB resolver returned HTML instead of OCR XML.');
  }
  const hasClosingText = /<\/text\s*>/i.test(trimmed) || /<text\b[^>]*\/\s*>/i.test(trimmed);
  if (!hasClosingText) {
    throw new RecordRuntimeError('KB resolver returned truncated or malformed OCR XML.');
  }

  let parsed: unknown;
  try {
    parsed = parseXml(trimmed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RecordRuntimeError(`Invalid KB resolver OCR XML: ${message}`);
  }
  if (!isPlainRecord(parsed) || !('text' in parsed)) {
    throw new RecordRuntimeError('Unexpected KB resolver OCR XML structure (missing <text> root).');
  }

  const textRoot = parsed['text'];
  if (typeof textRoot === 'string' || typeof textRoot === 'number') {
    const normalized = normalizeTextNfc(String(textRoot));
    const paragraphs = normalized ? [normalized] : [];
    return { title: null, paragraphs, text: normalized };
  }
  if (!isPlainRecord(textRoot)) {
    return { title: null, paragraphs: [], text: '' };
  }

  const titleRaw = 'title' in textRoot ? collectXmlText(textRoot['title']) : '';
  const title = titleRaw || null;
  const paragraphs: string[] = [];
  const rawParagraphs = textRoot['p'];
  const pList = Array.isArray(rawParagraphs)
    ? rawParagraphs
    : rawParagraphs !== undefined
      ? [rawParagraphs]
      : [];
  for (const item of pList) {
    const text = collectXmlText(item);
    if (text) {
      paragraphs.push(text);
    }
  }
  if (paragraphs.length === 0) {
    const fallbackChunks: string[] = [];
    for (const [key, val] of Object.entries(textRoot)) {
      if (key === 'title' || key === 'p' || key.startsWith('@_')) {
        continue;
      }
      const chunk = collectXmlText(val);
      if (chunk) {
        fallbackChunks.push(chunk);
      }
    }
    const merged = normalizeTextNfc(fallbackChunks.join(' '));
    if (merged) {
      paragraphs.push(merged);
    }
  }

  const textParts = title ? [title, ...paragraphs] : paragraphs;
  return {
    title,
    paragraphs,
    text: textParts.join('\n\n'),
  };
}

export async function fetchDelpherOcr(
  ctx: RecordCommandContext,
  rawUrnOrUrl: string
): Promise<{ readonly urn: string; readonly ocrUrl: string; readonly document: DelpherOcrDocument }> {
  const { urn, url } = buildDelpherOcrUrl(rawUrnOrUrl);
  const resp = await httpRequest(url, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/xml, text/xml' },
    urlPolicy: DELPHER_RESOLVER_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });
  const document = parseDelpherOcrXml(resp.bytes.toString('utf8'));
  return { urn, ocrUrl: url, document };
}

function normalizeUriList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return items.map((entry) => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
}

export function parseGemeenteJson(payload: unknown, fallbackName: string): GemeenteHistory {
  if (!isPlainRecord(payload) || typeof payload['name'] !== 'string') {
    throw new RecordRuntimeError(`Unexpected gemeentegeschiedenis.nl response for '${fallbackName}'.`);
  }
  const cleanDate = (val: unknown): string | null =>
    typeof val === 'string' && val.trim() ? val.trim().slice(0, 10) : null;
  const dept = isPlainRecord(payload['inDepartement'])
    ? typeof payload['inDepartement']['nl'] === 'string'
      ? payload['inDepartement']['nl'].trim()
      : null
    : typeof payload['inDepartement'] === 'string'
      ? payload['inDepartement'].trim()
      : null;

  return {
    name: payload['name'].trim(),
    uri:
      typeof payload['uri'] === 'string'
        ? payload['uri'].trim()
        : `${GEMEENTE_BASE}/${encodeURIComponent(fallbackName)}`,
    province:
      typeof payload['inProvince'] === 'string' && payload['inProvince'].trim()
        ? payload['inProvince'].trim()
        : null,
    cbs_code:
      typeof payload['cbscode'] === 'string' && payload['cbscode'].trim() ? payload['cbscode'].trim() : null,
    amsterdam_code:
      typeof payload['amsterdamCode'] === 'string' && payload['amsterdamCode'].trim()
        ? payload['amsterdamCode'].trim()
        : null,
    start_date: cleanDate(payload['startDate']),
    end_date: cleanDate(payload['endDate']),
    absorbed: normalizeUriList(payload['absorbed']),
    absorbed_by: normalizeUriList(payload['absorbedBy']),
    departement: dept || null,
  };
}

export async function runDelpher(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DELPHER_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDelpherHelp()) };
  }
  const queryParts = parsed.positionals.map((p) => p.trim()).filter(Boolean);
  const queryOpt = getStringOption(parsed, 'queryOpt')?.trim();
  if (queryOpt) {
    queryParts.unshift(queryOpt);
  }
  const rawQuery = queryParts.join(' ').trim();
  const collection = (getStringOption(parsed, 'collection') ?? 'articles') as DelpherCollection;
  const spec = DELPHER_COLLECTION_SPECS[collection];
  const from = getStringOption(parsed, 'from');
  const to = getStringOption(parsed, 'to');
  const limit = getNumberOption(parsed, 'limit') ?? 10;
  const start = getNumberOption(parsed, 'start') ?? 1;
  const includeOcr = getBooleanOption(parsed, 'ocr');
  const asJson = getBooleanOption(parsed, 'asJson');

  const cql = buildDelpherCql(rawQuery, { from, to });
  const params = new URLSearchParams({
    version: '1.2',
    operation: 'searchRetrieve',
    'x-collection': spec.sruCollection,
    query: cql,
    maximumRecords: String(limit),
    startRecord: String(start),
  });
  const url = `${DELPHER_SRU_BASE}?${params.toString()}`;
  const resp = await httpRequest(url, {
    userAgent: DEFAULT_USER_AGENT,
    headers: { Accept: 'application/xml' },
    urlPolicy: DELPHER_URL_POLICY,
    fetchImpl: ctx.fetchImpl,
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    rejectAntiBotChallenge: true,
  });
  const { total, results: baseResults } = parseDelpherSruXml(resp.bytes.toString('utf8'), collection);

  const results: DelpherArticleHit[] = [];
  for (const item of baseResults) {
    if (!includeOcr) {
      results.push(item);
      continue;
    }
    const urn = extractDelpherUrn(item.identifier);
    if (!urn) {
      results.push({ ...item, ocr_text: null });
      continue;
    }
    try {
      const { document } = await fetchDelpherOcr(ctx, urn);
      results.push({ ...item, ocr_text: document.text });
    } catch (err: unknown) {
      if (err instanceof AntiBotChallengeError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      results.push({ ...item, ocr_text: null, ocr_error: message });
    }
  }

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        query: rawQuery,
        collection,
        sru_collection: spec.sruCollection,
        cql,
        total,
        start,
        results,
      }),
    };
  }

  const lines: string[] = [
    `KB Delpher SRU (${spec.sruCollection}): ${total} ${spec.label} found (showing ${results.length} from ${start})`,
  ];
  for (const item of results) {
    const meta = [item.date, item.publisher, item.article_type].filter(Boolean).join(' | ');
    lines.push(`- ${item.title}${meta ? ` | ${meta}` : ''}`);
    if (item.delpher_url) {
      lines.push(`  ${item.delpher_url}`);
    }
    if (includeOcr) {
      if (item.ocr_text) {
        lines.push(`  OCR: ${item.ocr_text.replace(/\n+/g, ' ').slice(0, 300)}`);
      } else if (item.ocr_error) {
        lines.push(`  OCR error: ${item.ocr_error}`);
      }
    }
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runDelpherOcr(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, DELPHER_OCR_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderDelpherOcrHelp()) };
  }
  const rawUrn = parsed.positionals[0] ?? '';
  const asJson = getBooleanOption(parsed, 'asJson');
  const { urn, ocrUrl, document } = await fetchDelpherOcr(ctx, rawUrn);

  if (asJson) {
    return {
      exitCode: 0,
      bytesOut: emitJsonStdout(ctx.io, {
        urn,
        ocr_url: ocrUrl,
        title: document.title,
        paragraphs: document.paragraphs,
        text: document.text,
      }),
    };
  }

  const output = document.text || '(empty OCR text)';
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, output) };
}

export async function runGemeente(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseCommandArgs(argv, GEMEENTE_PARSE_SPEC);
  if (parsed.helpRequested) {
    return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderGemeenteHelp()) };
  }
  const name = parsed.positionals.join(' ').trim();
  if (!name) {
    throw new CliValidationError(
      'Missing Dutch municipality name. Example: kinloom openarchieven gemeente Zundert'
    );
  }
  const asJson = getBooleanOption(parsed, 'asJson');
  const url = `${GEMEENTE_BASE}/${encodeURIComponent(name)}`;

  let respBytes: Buffer;
  try {
    const resp = await httpRequest(url, {
      userAgent: DEFAULT_USER_AGENT,
      headers: { Accept: 'application/json' },
      urlPolicy: GEMEENTE_URL_POLICY,
      fetchImpl: ctx.fetchImpl,
      sleepFn: ctx.sleepFn,
      nowMs: ctx.nowMs,
      rejectAntiBotChallenge: true,
    });
    respBytes = resp.bytes;
  } catch (err: unknown) {
    if (err instanceof HttpStatusError && err.status === 404) {
      throw new RecordRuntimeError(`Dutch municipality '${name}' was not found on gemeentegeschiedenis.nl.`);
    }
    throw err;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(respBytes.toString('utf8')) as unknown;
  } catch {
    throw new RecordRuntimeError(`gemeentegeschiedenis.nl returned non-JSON for '${name}'.`);
  }
  const history = parseGemeenteJson(payload, name);

  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, history) };
  }

  const lines: string[] = [
    `${history.name}${history.province ? ` (${history.province})` : ''}`,
    `URI: ${history.uri}`,
  ];
  if (history.cbs_code || history.amsterdam_code) {
    lines.push(`Codes: CBS ${history.cbs_code ?? '-'} | Amsterdam ${history.amsterdam_code ?? '-'}`);
  }
  if (history.start_date || history.end_date) {
    lines.push(`Span: ${history.start_date ?? '1812'} .. ${history.end_date ?? 'present'}`);
  }
  if (history.absorbed.length > 0) {
    lines.push(`Absorbed: ${history.absorbed.join(', ')}`);
  }
  if (history.absorbed_by.length > 0) {
    lines.push(`Absorbed by: ${history.absorbed_by.join(', ')}`);
  }
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}
