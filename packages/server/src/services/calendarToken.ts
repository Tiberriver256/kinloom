/**
 * Domain-bound, purpose-bound, rotation-safe WebCrypto HMAC-SHA256 calendar feed tokens.
 *
 * Follows the same cryptographic construction as `packages/server/src/plugins/weeklyDigest/unsubscribeToken.ts`
 * with domain separation (`calendar_feed`), canonical origin binding, per-user nonce binding,
 * and constant-time MAC verification.
 */

export const CALENDAR_TOKEN_PURPOSE = 'calendar_feed' as const;
export const CALENDAR_TOKEN_MAX_FUTURE_SKEW_SECONDS = 5 * 60;

export interface CalendarTokenClaims {
  readonly purpose: typeof CALENDAR_TOKEN_PURPOSE;
  readonly canonicalOrigin: string;
  readonly email: string;
  readonly nonce: number;
  readonly issuedAtUnix: number;
}

export type VerifyCalendarTokenResult =
  | { readonly ok: true; readonly claims: CalendarTokenClaims }
  | {
      readonly ok: false;
      readonly code:
        | 'MALFORMED_TOKEN'
        | 'INVALID_SIGNATURE'
        | 'WRONG_PURPOSE'
        | 'WRONG_ORIGIN'
        | 'FUTURE_SKEW';
    };

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    return null;
  }
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    if (toBase64Url(out) !== str) {
      return null;
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

function buildCanonicalPayload(claims: CalendarTokenClaims): string {
  return [
    'v1',
    claims.purpose,
    normalizeOrigin(claims.canonicalOrigin),
    claims.email.trim().toLowerCase(),
    String(Math.trunc(claims.nonce)),
    String(Math.trunc(claims.issuedAtUnix)),
  ].join('\n');
}

async function computeCalendarHmac(secret: string, payload: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const domainSecret = `kinloom:calendar-feed:v1:${secret}`;
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(domainSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return new Uint8Array(sig);
}

/**
 * Signs a domain-bound, per-user nonce-bound calendar subscription token using WebCrypto HMAC-SHA256.
 */
export async function signCalendarToken(
  claims: Omit<CalendarTokenClaims, 'purpose'>,
  secret: string
): Promise<string> {
  const normalized: CalendarTokenClaims = {
    purpose: CALENDAR_TOKEN_PURPOSE,
    canonicalOrigin: normalizeOrigin(claims.canonicalOrigin),
    email: claims.email.trim().toLowerCase(),
    nonce: Math.trunc(claims.nonce),
    issuedAtUnix: Math.trunc(claims.issuedAtUnix),
  };
  const payload = buildCanonicalPayload(normalized);
  const payloadBytes = new TextEncoder().encode(payload);
  const mac = await computeCalendarHmac(secret, payload);
  return `${toBase64Url(payloadBytes)}.${toBase64Url(mac)}`;
}

/**
 * Pure WebCrypto verification (zero DB I/O). Checks HMAC-SHA256 signature across primary
 * and optional previous rotation secret before validating purpose, origin, and future skew.
 */
export async function verifyCalendarToken(params: {
  readonly token: string;
  readonly expectedOrigin: string;
  readonly primarySecret: string;
  readonly previousSecret?: string | undefined;
  readonly nowUnixSeconds: number;
}): Promise<VerifyCalendarTokenResult> {
  const raw = params.token.trim();
  if (!raw || raw.length > 1024) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== raw.lastIndexOf('.')) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const payloadB64 = raw.slice(0, dotIdx);
  const sigB64 = raw.slice(dotIdx + 1);
  const payloadBytes = fromBase64Url(payloadB64);
  const sigBytes = fromBase64Url(sigB64);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 32) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  let payloadText: string;
  try {
    payloadText = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const parts = payloadText.split('\n');
  if (parts.length !== 6 || parts[0] !== 'v1') {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const [, purpose, canonicalOrigin, email, nonceStr, issuedAtStr] = parts;
  if (!purpose || !canonicalOrigin || !email || !nonceStr || !issuedAtStr) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  if (!/^\d+$/.test(nonceStr) || !/^\d+$/.test(issuedAtStr)) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const nonce = Number(nonceStr);
  const issuedAtUnix = Number(issuedAtStr);
  if (!Number.isSafeInteger(nonce) || nonce < 1 || !Number.isSafeInteger(issuedAtUnix)) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const expectedPrimary = await computeCalendarHmac(params.primarySecret, payloadText);
  let sigValid = constantTimeEqualBytes(sigBytes, expectedPrimary);
  if (!sigValid && params.previousSecret && params.previousSecret.length > 0) {
    const expectedPrev = await computeCalendarHmac(params.previousSecret, payloadText);
    sigValid = constantTimeEqualBytes(sigBytes, expectedPrev);
  }
  if (!sigValid) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  if (purpose !== CALENDAR_TOKEN_PURPOSE) {
    return { ok: false, code: 'WRONG_PURPOSE' };
  }

  if (normalizeOrigin(canonicalOrigin) !== normalizeOrigin(params.expectedOrigin)) {
    return { ok: false, code: 'WRONG_ORIGIN' };
  }

  if (issuedAtUnix - params.nowUnixSeconds > CALENDAR_TOKEN_MAX_FUTURE_SKEW_SECONDS) {
    return { ok: false, code: 'FUTURE_SKEW' };
  }

  return {
    ok: true,
    claims: {
      purpose: CALENDAR_TOKEN_PURPOSE,
      canonicalOrigin: normalizeOrigin(canonicalOrigin),
      email: email.trim().toLowerCase(),
      nonce,
      issuedAtUnix,
    },
  };
}
