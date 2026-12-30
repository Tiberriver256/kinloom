import { type AgentTokenScope, joinPwaBasePath, type UserRole } from '@kinloom/core';

export type AdminConfirmState =
  | { readonly kind: 'demote'; readonly email: string; readonly targetRole?: UserRole | undefined }
  | { readonly kind: 'promote'; readonly email: string }
  | { readonly kind: 'revoke_invite'; readonly token: string }
  | { readonly kind: 'revoke_token'; readonly tokenId: string };

export function formatTokenScopeLabel(scope: AgentTokenScope): string {
  return scope === 'read_backup' ? 'Read-only backup' : 'Read & batch write';
}

export function buildInviteUrl(token: string, baseUrl?: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const path = joinPwaBasePath(baseUrl ?? '/', `/invite/${encodeURIComponent(token)}`);
  return `${origin}${path}`;
}

/**
 * Middle-truncates long opaque identifiers, commit SHAs, or URLs using a single
 * Unicode horizontal ellipsis (U+2026) while leaving short identifiers intact.
 */
export function middleTruncateIdentifier(value: string, headChars = 12, tailChars = 6): string {
  if (value.length <= headChars + tailChars + 1) {
    return value;
  }
  return `${value.slice(0, headChars)}\u2026${value.slice(-tailChars)}`;
}

/**
 * Formats an ISO-8601 timestamp into a zero-padded, fixed-width UTC string (`YYYY-MM-DD`
 * or `YYYY-MM-DD · HH:MM UTC`) so tabular numeric date columns align vertically across rows.
 */
export function formatTabularIsoDate(iso: string, includeTime = false): string {
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && !includeTime) {
    return trimmed;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  if (!includeTime) {
    return `${yyyy}-${mm}-${dd}`;
  }
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} · ${hh}:${min}\u00A0UTC`;
}
