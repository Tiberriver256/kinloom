import {
  buildReadingDocumentPath,
  parseReadingDocumentQuery,
  READING_HIGHLIGHT_QUERY_PARAM,
  READING_PAGE_QUERY_PARAM,
  READING_SOURCE_QUERY_PARAM,
  type SourceReaderRequest,
  sanitizeReadingHighlightQuery,
  sanitizeReadingPage,
  sanitizeReadingSourceId,
} from '@kinloom/core';

export const SOURCE_READER_PARAM = READING_SOURCE_QUERY_PARAM;
export const SOURCE_READER_PAGE_PARAM = READING_PAGE_QUERY_PARAM;
export const SOURCE_READER_QUERY_PARAM = READING_HIGHLIGHT_QUERY_PARAM;

export interface SourceReaderUrlState {
  readonly sourceId: string;
  readonly page?: number | undefined;
  readonly highlightQuery?: string | undefined;
}

/**
 * Parses `/evidence` (or current route) query parameters for `SourceReaderDrawer`.
 * Strictly reads `read`, `page`, and `q` — never repurposes `source` (which filters citations).
 */
export function parseSourceReaderUrlParams(search: string | URLSearchParams): SourceReaderRequest | null {
  const parsed = parseReadingDocumentQuery(search);
  if (!parsed) {
    return null;
  }
  return {
    sourceId: parsed.sourceId,
    ...(parsed.page !== undefined ? { page: parsed.page } : {}),
    ...(parsed.highlightQuery !== undefined ? { highlightQuery: parsed.highlightQuery } : {}),
  };
}

/**
 * Builds the canonical shareable deep-link path (`/evidence/<encodedSourceId>`) for a
 * reading document page, delegating to the shared `@kinloom/core` contract.
 */
export function buildSourceReaderCanonicalPath(state: SourceReaderUrlState): string {
  return buildReadingDocumentPath(state);
}

/**
 * Returns an updated query string (including leading `?` when non-empty) for path-based
 * `/evidence/<sourceId>` routes: always removes legacy `read`, applies or clears `page`
 * and `q`, and preserves all unrelated parameters (such as `tab` and `source`).
 */
export function applySourceReaderPathSearch(
  currentSearch: string,
  state: SourceReaderUrlState | null
): string {
  const params = new URLSearchParams(currentSearch);
  params.delete(SOURCE_READER_PARAM);
  if (!state || !sanitizeReadingSourceId(state.sourceId)) {
    params.delete(SOURCE_READER_PAGE_PARAM);
    params.delete(SOURCE_READER_QUERY_PARAM);
  } else {
    const safePage = sanitizeReadingPage(state.page);
    if (safePage !== undefined) {
      params.set(SOURCE_READER_PAGE_PARAM, String(safePage));
    } else {
      params.delete(SOURCE_READER_PAGE_PARAM);
    }
    const safeQuery = sanitizeReadingHighlightQuery(state.highlightQuery);
    if (safeQuery) {
      params.set(SOURCE_READER_QUERY_PARAM, safeQuery);
    } else {
      params.delete(SOURCE_READER_QUERY_PARAM);
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Returns an updated query string (including leading `?` when non-empty) with `read`, `page`,
 * and `q` applied or removed while preserving all unrelated parameters (such as `tab` and `source`).
 */
export function applySourceReaderParams(currentSearch: string, state: SourceReaderUrlState | null): string {
  const params = new URLSearchParams(currentSearch);
  const safeSourceId = state ? sanitizeReadingSourceId(state.sourceId) : undefined;
  if (!state || !safeSourceId) {
    params.delete(SOURCE_READER_PARAM);
    params.delete(SOURCE_READER_PAGE_PARAM);
    params.delete(SOURCE_READER_QUERY_PARAM);
  } else {
    params.set(SOURCE_READER_PARAM, safeSourceId);
    const safePage = sanitizeReadingPage(state.page);
    if (safePage !== undefined) {
      params.set(SOURCE_READER_PAGE_PARAM, String(safePage));
    } else {
      params.delete(SOURCE_READER_PAGE_PARAM);
    }
    const safeQuery = sanitizeReadingHighlightQuery(state.highlightQuery);
    if (safeQuery) {
      params.set(SOURCE_READER_QUERY_PARAM, safeQuery);
    } else {
      params.delete(SOURCE_READER_QUERY_PARAM);
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function areSourceReaderRequestsEqual(
  a: SourceReaderRequest | null,
  b: SourceReaderRequest | null
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.sourceId === b.sourceId &&
    a.page === b.page &&
    a.eventId === b.eventId &&
    (a.highlightQuery?.trim() ?? '') === (b.highlightQuery?.trim() ?? '')
  );
}
