import type { CallerPrincipal } from '@kinloom/core';
import { sha256Hex } from './crypto.js';

/**
 * Derives a deterministic, non-reversible `usr_<24hex>` key from a member's email
 * so raw member emails never appear in public discussion or plugin API payloads.
 */
export async function deriveUserActorKey(email: string): Promise<string> {
  const digest = await sha256Hex(email.trim().toLowerCase());
  return `usr_${digest.slice(0, 24)}`;
}

/**
 * Derives a deterministic, non-reversible actor key from a resolved caller principal
 * (`usr_<24hex>` for signed-in users, `inv_<24hex>` for invite viewers, `null` otherwise).
 */
export async function deriveActorKey(principal: CallerPrincipal): Promise<string | null> {
  if (principal.kind === 'user') {
    return deriveUserActorKey(principal.email);
  }
  if (principal.kind === 'invite_viewer') {
    const digest = await sha256Hex(principal.invite_token);
    return `inv_${digest.slice(0, 24)}`;
  }
  return null;
}
