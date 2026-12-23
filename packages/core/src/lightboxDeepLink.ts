import type { MediaCallout } from './schemas/entities.js';

export const LIGHTBOX_ITEM_QUERY_PARAM = 'item' as const;
export const LIGHTBOX_CALLOUT_QUERY_PARAM = 'callout' as const;

const MAX_LIGHTBOX_QUERY_PARAM_LENGTH = 128;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from lightbox query params
const LIGHTBOX_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const NON_NEGATIVE_INT_RE = /^\d+$/;

export interface ResolvedMediaCalloutMatch {
  readonly index: number;
  readonly callout: MediaCallout;
  readonly canonicalKey: string;
}

/**
 * Sanitizes an incoming `?item=` or `?callout=` query value by removing ASCII control
 * characters, trimming whitespace, and enforcing a bounded length.
 */
export function sanitizeLightboxQueryParam(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(LIGHTBOX_CONTROL_CHAR_RE, '').trim();
  if (!cleaned || cleaned.length > MAX_LIGHTBOX_QUERY_PARAM_LENGTH) {
    return undefined;
  }
  return cleaned;
}

/**
 * Returns the canonical URL identifier for a media callout: its trimmed `id` when present,
 * otherwise its zero-based array index as a string.
 */
export function resolveMediaCalloutKey(callout: Pick<MediaCallout, 'id'>, index: number): string {
  const id = callout.id?.trim();
  return id || String(index);
}

/**
 * Resolves a `?callout=<idOrIndex>` query value against a media item's callouts list.
 * Matches by exact trimmed `callout.id` first, then by non-negative zero-based index.
 */
export function findMediaCalloutByKey(
  callouts: readonly MediaCallout[] | undefined,
  rawKey: string | null | undefined
): ResolvedMediaCalloutMatch | null {
  if (!callouts || callouts.length === 0) {
    return null;
  }
  const key = sanitizeLightboxQueryParam(rawKey);
  if (!key) {
    return null;
  }

  for (let i = 0; i < callouts.length; i += 1) {
    const callout = callouts[i];
    if (callout && callout.id?.trim() === key) {
      return {
        index: i,
        callout,
        canonicalKey: resolveMediaCalloutKey(callout, i),
      };
    }
  }

  if (NON_NEGATIVE_INT_RE.test(key)) {
    const parsedIndex = Number.parseInt(key, 10);
    if (Number.isSafeInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < callouts.length) {
      const callout = callouts[parsedIndex];
      if (callout) {
        return {
          index: parsedIndex,
          callout,
          canonicalKey: resolveMediaCalloutKey(callout, parsedIndex),
        };
      }
    }
  }

  return null;
}

/**
 * Builds a relative deep-link path preserving existing host-page query parameters
 * (such as `?tab=`, `?kind=`, and `?media=` on `/evidence`) while updating `item` and
 * `callout` and stripping any transient `og` preview key.
 */
export function buildLightboxDeepLinkPath(
  pathname: string,
  currentSearch: string,
  itemId: string | null | undefined,
  calloutKey?: string | null | undefined
): string {
  const params = new URLSearchParams(currentSearch);
  params.delete('og');

  const safeItem = sanitizeLightboxQueryParam(itemId);
  const safeCallout = safeItem ? sanitizeLightboxQueryParam(calloutKey) : undefined;

  if (safeItem) {
    params.set(LIGHTBOX_ITEM_QUERY_PARAM, safeItem);
  } else {
    params.delete(LIGHTBOX_ITEM_QUERY_PARAM);
  }

  if (safeCallout) {
    params.set(LIGHTBOX_CALLOUT_QUERY_PARAM, safeCallout);
  } else {
    params.delete(LIGHTBOX_CALLOUT_QUERY_PARAM);
  }

  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}
