import type { AgentTokenScope } from '@kinloom/core';

export type AdminConfirmState =
  | { readonly kind: 'demote'; readonly email: string }
  | { readonly kind: 'revoke_invite'; readonly token: string }
  | { readonly kind: 'revoke_token'; readonly tokenId: string };

export function formatTokenScopeLabel(scope: AgentTokenScope): string {
  return scope === 'read_backup' ? 'Read-only backup' : 'Research updates';
}

export function buildInviteUrl(token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/invite/${token}`;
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
