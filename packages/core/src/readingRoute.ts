export const READING_ROUTE_PREFIX = '/evidence' as const;
export const READING_SOURCE_QUERY_PARAM = 'read' as const;
export const READING_PAGE_QUERY_PARAM = 'page' as const;
export const READING_HIGHLIGHT_QUERY_PARAM = 'q' as const;

export const MAX_READING_SOURCE_ID_LENGTH = 128;
export const MAX_READING_PAGE = 9999;
export const MAX_READING_HIGHLIGHT_QUERY_LENGTH = 200;

export const SAFE_READING_SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_READING_PAGE_PATTERN = /^[1-9]\d{0,3}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from reading route parameters
const READING_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;

export interface ReadingRouteState {
  readonly sourceId: string;
  readonly page?: number | undefined;
  readonly highlightQuery?: string | undefined;
}

export interface ParsedReadingRoute extends ReadingRouteState {
  readonly source: 'path' | 'query';
}

function safeDecodeReadingSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes a reading-document source ID.
 * Strips ASCII control characters, trims whitespace, and enforces a safe identifier
 * pattern with no path separators, whitespace, or leading dots/dashes.
 */
export function sanitizeReadingSourceId(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(READING_CONTROL_CHAR_RE, '').trim();
  if (
    !cleaned ||
    cleaned.length > MAX_READING_SOURCE_ID_LENGTH ||
    !SAFE_READING_SOURCE_ID_PATTERN.test(cleaned)
  ) {
    return undefined;
  }
  return cleaned;
}

/**
 * Validates and normalizes a 1-based reading-document page number (1..9999).
 */
export function sanitizeReadingPage(raw: string | number | null | undefined): number | undefined {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= MAX_READING_PAGE ? raw : undefined;
  }
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(READING_CONTROL_CHAR_RE, '').trim();
  if (!cleaned || !SAFE_READING_PAGE_PATTERN.test(cleaned)) {
    return undefined;
  }
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_READING_PAGE ? parsed : undefined;
}

/**
 * Normalizes an optional in-document search highlight query (`?q=`), capping length.
 */
export function sanitizeReadingHighlightQuery(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(READING_CONTROL_CHAR_RE, '').trim();
  if (!cleaned) {
    return undefined;
  }
  return cleaned.slice(0, MAX_READING_HIGHLIGHT_QUERY_LENGTH);
}

/**
 * Builds the canonical path-based URL for a reading document (`/evidence/<encodedSourceId>`)
 * with optional `page` and `q` query parameters.
 * Returns `/evidence` when `sourceId` is missing or invalid.
 */
export function buildReadingDocumentPath(state: ReadingRouteState): string {
  const safeSourceId = sanitizeReadingSourceId(state.sourceId);
  if (!safeSourceId) {
    return READING_ROUTE_PREFIX;
  }
  const pathname = `${READING_ROUTE_PREFIX}/${encodeURIComponent(safeSourceId)}`;
  const params = new URLSearchParams();
  const safePage = sanitizeReadingPage(state.page);
  if (safePage !== undefined) {
    params.set(READING_PAGE_QUERY_PARAM, String(safePage));
  }
  const safeQuery = sanitizeReadingHighlightQuery(state.highlightQuery);
  if (safeQuery) {
    params.set(READING_HIGHLIGHT_QUERY_PARAM, safeQuery);
  }
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/**
 * Extracts and validates the `<sourceId>` segment from a path-based reading route
 * (`/evidence/<sourceId>`). Returns `null` for `/evidence`, unrelated paths, malformed
 * percent-encoding, or unsafe source IDs.
 */
export function parseReadingDocumentPathSegment(pathname: string): string | null {
  const trimmed = pathname.trim();
  if (!trimmed.startsWith('/') || trimmed.includes('//') || trimmed.includes('\\')) {
    return null;
  }
  const clean = trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  const segments = clean.slice(1).split('/');
  if (segments.length !== 2 || segments[0] !== 'evidence' || !segments[1]) {
    return null;
  }
  const decoded = safeDecodeReadingSegment(segments[1]);
  if (!decoded) {
    return null;
  }
  return sanitizeReadingSourceId(decoded) ?? null;
}

/**
 * Parses query-based reading-document parameters (`read`, `page`, `q`).
 * Strictly ignores unrelated parameters such as `source` (which filters citations).
 */
export function parseReadingDocumentQuery(search: string | URLSearchParams): ReadingRouteState | null {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const sourceId = sanitizeReadingSourceId(params.get(READING_SOURCE_QUERY_PARAM));
  if (!sourceId) {
    return null;
  }
  const page = sanitizeReadingPage(params.get(READING_PAGE_QUERY_PARAM));
  const highlightQuery = sanitizeReadingHighlightQuery(params.get(READING_HIGHLIGHT_QUERY_PARAM));
  return {
    sourceId,
    ...(page !== undefined ? { page } : {}),
    ...(highlightQuery !== undefined ? { highlightQuery } : {}),
  };
}

/**
 * Parses either a canonical path-based reading route (`/evidence/<sourceId>` with optional
 * `?page=` and `?q=`) or a legacy/overlay query-based reading URL (`?read=<sourceId>&page=&q=`).
 * When the pathname matches `/evidence/<sourceId>`, the path segment takes precedence over `?read=`.
 */
export function parseReadingDocumentRoute(
  pathname: string,
  search?: string | URLSearchParams | null
): ParsedReadingRoute | null {
  const params =
    search instanceof URLSearchParams
      ? search
      : new URLSearchParams(typeof search === 'string' ? search : '');

  const pathSourceId = parseReadingDocumentPathSegment(pathname);
  if (pathSourceId) {
    const page = sanitizeReadingPage(params.get(READING_PAGE_QUERY_PARAM));
    const highlightQuery = sanitizeReadingHighlightQuery(params.get(READING_HIGHLIGHT_QUERY_PARAM));
    return {
      sourceId: pathSourceId,
      ...(page !== undefined ? { page } : {}),
      ...(highlightQuery !== undefined ? { highlightQuery } : {}),
      source: 'path',
    };
  }

  const queryParsed = parseReadingDocumentQuery(params);
  if (queryParsed) {
    return {
      ...queryParsed,
      source: 'query',
    };
  }

  return null;
}
