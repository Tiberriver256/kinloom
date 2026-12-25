import type { SourceReaderRequest } from '@kinloom/core';

export const SOURCE_READER_PARAM = 'read';
export const SOURCE_READER_PAGE_PARAM = 'page';
export const SOURCE_READER_QUERY_PARAM = 'q';

const MAX_READER_PARAM_LENGTH = 128;
const MAX_READER_QUERY_LENGTH = 200;
const SAFE_READING_SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface SourceReaderUrlState {
  readonly sourceId: string;
  readonly page?: number | undefined;
  readonly highlightQuery?: string | undefined;
}

function parsePositivePageParam(raw: string | null): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,3}$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

/**
 * Parses `/evidence` (or current route) query parameters for `SourceReaderDrawer`.
 * Strictly reads `read`, `page`, and `q` — never repurposes `source` (which filters citations).
 */
export function parseSourceReaderUrlParams(search: string | URLSearchParams): SourceReaderRequest | null {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const rawRead = params.get(SOURCE_READER_PARAM)?.trim() ?? '';
  if (!rawRead || rawRead.length > MAX_READER_PARAM_LENGTH || !SAFE_READING_SOURCE_ID_PATTERN.test(rawRead)) {
    return null;
  }
  const page = parsePositivePageParam(params.get(SOURCE_READER_PAGE_PARAM));
  const rawQuery = params.get(SOURCE_READER_QUERY_PARAM)?.trim() ?? '';
  const highlightQuery = rawQuery.length > 0 ? rawQuery.slice(0, MAX_READER_QUERY_LENGTH) : undefined;

  return {
    sourceId: rawRead,
    ...(page !== undefined ? { page } : {}),
    ...(highlightQuery !== undefined ? { highlightQuery } : {}),
  };
}

/**
 * Builds the canonical shareable deep-link path on `/evidence` for a reading document page.
 */
export function buildSourceReaderCanonicalPath(state: SourceReaderUrlState): string {
  const params = new URLSearchParams();
  const sourceId = state.sourceId.trim();
  if (!sourceId) {
    return '/evidence';
  }
  params.set(SOURCE_READER_PARAM, sourceId);
  if (state.page !== undefined && Number.isInteger(state.page) && state.page >= 1) {
    params.set(SOURCE_READER_PAGE_PARAM, String(state.page));
  }
  const query = state.highlightQuery?.trim();
  if (query) {
    params.set(SOURCE_READER_QUERY_PARAM, query.slice(0, MAX_READER_QUERY_LENGTH));
  }
  return `/evidence?${params.toString()}`;
}

/**
 * Returns an updated query string (including leading `?` when non-empty) with `read`, `page`,
 * and `q` applied or removed while preserving all unrelated parameters (such as `tab` and `source`).
 */
export function applySourceReaderParams(currentSearch: string, state: SourceReaderUrlState | null): string {
  const params = new URLSearchParams(currentSearch);
  if (!state || !state.sourceId.trim()) {
    params.delete(SOURCE_READER_PARAM);
    params.delete(SOURCE_READER_PAGE_PARAM);
    params.delete(SOURCE_READER_QUERY_PARAM);
  } else {
    params.set(SOURCE_READER_PARAM, state.sourceId.trim());
    if (state.page !== undefined && Number.isInteger(state.page) && state.page >= 1) {
      params.set(SOURCE_READER_PAGE_PARAM, String(state.page));
    } else {
      params.delete(SOURCE_READER_PAGE_PARAM);
    }
    const query = state.highlightQuery?.trim();
    if (query) {
      params.set(SOURCE_READER_QUERY_PARAM, query.slice(0, MAX_READER_QUERY_LENGTH));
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
