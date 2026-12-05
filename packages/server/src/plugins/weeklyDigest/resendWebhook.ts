/**
 * Svix webhook signature verifier and bounce/complaint parser for Resend webhooks.
 * Enforces 64 KB raw body cap, <= 300s timestamp skew, and constant-time v1 HMAC-SHA256.
 */

import { constantTimeEqualBytes, isValidBareEmailAddress } from './unsubscribeToken.js';

export const MAX_RESEND_WEBHOOK_BODY_BYTES = 64 * 1024;
export const MAX_SVIX_TIMESTAMP_SKEW_SECONDS = 300;

export interface ParsedResendSuppressionEvent {
  readonly eventType: 'email.bounced' | 'email.complained';
  readonly reason: 'hard_bounce' | 'complaint';
  readonly emails: readonly string[];
}

export type VerifyResendWebhookResult =
  | { readonly ok: true; readonly suppression: ParsedResendSuppressionEvent | null }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 404 | 413;
      readonly code:
        | 'WEBHOOK_NOT_CONFIGURED'
        | 'PAYLOAD_TOO_LARGE'
        | 'MISSING_HEADERS'
        | 'EXPIRED_TIMESTAMP'
        | 'INVALID_SIGNATURE'
        | 'INVALID_JSON';
    };

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function decodeSvixSecretBytes(rawSecret: string): Uint8Array | null {
  const trimmed = rawSecret.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('whsec_')) {
    return decodeBase64(trimmed.slice('whsec_'.length));
  }
  return new TextEncoder().encode(trimmed);
}

export async function verifyResendWebhook(params: {
  readonly secret: string | null | undefined;
  readonly rawBody: string;
  readonly svixId: string | null;
  readonly svixTimestamp: string | null;
  readonly svixSignature: string | null;
  readonly nowUnixSeconds: number;
}): Promise<VerifyResendWebhookResult> {
  if (!params.secret || params.secret.trim().length === 0) {
    return { ok: false, status: 404, code: 'WEBHOOK_NOT_CONFIGURED' };
  }

  const bodyBytes = new TextEncoder().encode(params.rawBody);
  if (bodyBytes.byteLength > MAX_RESEND_WEBHOOK_BODY_BYTES) {
    return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE' };
  }

  if (!params.svixId || !params.svixTimestamp || !params.svixSignature) {
    return { ok: false, status: 401, code: 'MISSING_HEADERS' };
  }

  const tsNum = Number(params.svixTimestamp);
  if (!Number.isInteger(tsNum) || Math.abs(params.nowUnixSeconds - tsNum) > MAX_SVIX_TIMESTAMP_SKEW_SECONDS) {
    return { ok: false, status: 401, code: 'EXPIRED_TIMESTAMP' };
  }

  const secretBytes = decodeSvixSecretBytes(params.secret);
  if (!secretBytes || secretBytes.length === 0) {
    return { ok: false, status: 401, code: 'INVALID_SIGNATURE' };
  }

  const signedContent = `${params.svixId}.${params.svixTimestamp}.${params.rawBody}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(secretBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const expectedMac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedContent))
  );

  const candidates = params.svixSignature
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith('v1,'));

  let matched = false;
  for (const candidate of candidates) {
    const provided = decodeBase64(candidate.slice(3));
    if (provided && constantTimeEqualBytes(provided, expectedMac)) {
      matched = true;
      break;
    }
  }

  if (!matched) {
    return { ok: false, status: 401, code: 'INVALID_SIGNATURE' };
  }

  let parsed: { type?: unknown; data?: { to?: unknown; email?: unknown } };
  try {
    parsed = JSON.parse(params.rawBody) as { type?: unknown; data?: { to?: unknown; email?: unknown } };
  } catch {
    return { ok: false, status: 400, code: 'INVALID_JSON' };
  }

  const eventType = parsed.type;
  if (eventType !== 'email.bounced' && eventType !== 'email.complained') {
    return { ok: true, suppression: null };
  }

  const rawRecipients: string[] = [];
  if (Array.isArray(parsed.data?.to)) {
    for (const entry of parsed.data.to) {
      if (typeof entry === 'string') {
        rawRecipients.push(entry);
      }
    }
  } else if (typeof parsed.data?.to === 'string') {
    rawRecipients.push(parsed.data.to);
  }
  if (typeof parsed.data?.email === 'string') {
    rawRecipients.push(parsed.data.email);
  }

  const emails = [
    ...new Set(rawRecipients.map((e) => e.trim().toLowerCase()).filter((e) => isValidBareEmailAddress(e))),
  ];

  return {
    ok: true,
    suppression: {
      eventType,
      reason: eventType === 'email.bounced' ? 'hard_bounce' : 'complaint',
      emails,
    },
  };
}
