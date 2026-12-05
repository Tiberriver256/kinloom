/**
 * Purpose-bound, domain-bound, rotation-safe, replay-proof WebCrypto HMAC-SHA256
 * unsubscribe/resubscribe tokens, bare email validation, error scrubbing, and
 * invalid-token-only sliding-window rate limiting for `kinloom-weekly-digest`.
 */

export type DigestTokenPurpose = 'unsub' | 'resub';

export const UNSUB_TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60; // 180 days
export const RESUB_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const MAX_FUTURE_SKEW_SECONDS = 5 * 60; // 5 minutes

const BARE_ADDR_SPEC_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit control character rejection for header/email safety.
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export function isValidBareEmailAddress(raw: string): boolean {
  if (!raw || raw.length > 254 || CONTROL_CHAR_RE.test(raw)) {
    return false;
  }
  if (raw.includes('<') || raw.includes('>') || raw.includes('"') || /\s/.test(raw)) {
    return false;
  }
  return BARE_ADDR_SPEC_RE.test(raw);
}

/**
 * Scrub secrets, bearer tokens, API keys, and email addresses from error summaries
 * and truncate cleanly to `<= 200` characters.
 */
export function sanitizeDigestError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw ?? 'Unknown error');
  const scrubbed = msg
    .replace(/\r?\n/g, ' ')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[REDACTED_AUTH]')
    .replace(/\b(?:re|whsec|klm)_[A-Za-z0-9._-]{6,}\b/g, '[REDACTED_SECRET]')
    .replace(/[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim();
  if (scrubbed.length === 0) {
    return 'Unknown delivery error';
  }
  return scrubbed.length > 200 ? `${scrubbed.slice(0, 197)}...` : scrubbed;
}

export interface DigestTokenClaims {
  readonly purpose: DigestTokenPurpose;
  readonly canonicalOrigin: string;
  readonly email: string;
  readonly subscriptionNonce: number;
  readonly issuedAtUnix: number;
}

export type VerifyDigestTokenResult =
  | { readonly ok: true; readonly claims: DigestTokenClaims }
  | {
      readonly ok: false;
      readonly code:
        | 'MALFORMED_TOKEN'
        | 'INVALID_SIGNATURE'
        | 'WRONG_PURPOSE'
        | 'WRONG_ORIGIN'
        | 'EXPIRED'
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

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function buildCanonicalPayload(claims: DigestTokenClaims): string {
  return [
    'v1',
    claims.purpose,
    claims.canonicalOrigin.replace(/\/+$/, ''),
    claims.email.trim().toLowerCase(),
    String(claims.subscriptionNonce),
    String(claims.issuedAtUnix),
  ].join('\n');
}

async function computeHmacSha256(secret: string, payload: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return new Uint8Array(sig);
}

export async function signDigestToken(claims: DigestTokenClaims, secret: string): Promise<string> {
  const normalized: DigestTokenClaims = {
    purpose: claims.purpose,
    canonicalOrigin: claims.canonicalOrigin.replace(/\/+$/, ''),
    email: claims.email.trim().toLowerCase(),
    subscriptionNonce: Math.trunc(claims.subscriptionNonce),
    issuedAtUnix: Math.trunc(claims.issuedAtUnix),
  };
  const payload = buildCanonicalPayload(normalized);
  const payloadBytes = new TextEncoder().encode(payload);
  const mac = await computeHmacSha256(secret, payload);
  return `${toBase64Url(payloadBytes)}.${toBase64Url(mac)}`;
}

/**
 * Pure WebCrypto verification (zero D1 I/O). Checks HMAC signature across primary and optional
 * previous rotation secret before validating purpose, origin, expiry, and future skew.
 */
export async function verifyDigestToken(params: {
  readonly token: string;
  readonly expectedPurpose: DigestTokenPurpose;
  readonly expectedOrigin: string;
  readonly primarySecret: string;
  readonly previousSecret?: string | null;
  readonly nowUnixSeconds: number;
}): Promise<VerifyDigestTokenResult> {
  const parts = params.token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const payloadBytes = fromBase64Url(parts[0]);
  const sigBytes = fromBase64Url(parts[1]);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 32) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  let payloadStr: string;
  try {
    payloadStr = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  // Constant-time HMAC check BEFORE parsing claims or touching any database
  const secrets = [params.primarySecret];
  if (params.previousSecret && params.previousSecret.length > 0) {
    secrets.push(params.previousSecret);
  }
  let sigValid = false;
  for (const secret of secrets) {
    const expectedMac = await computeHmacSha256(secret, payloadStr);
    if (constantTimeEqualBytes(sigBytes, expectedMac)) {
      sigValid = true;
      break;
    }
  }
  if (!sigValid) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  const lines = payloadStr.split('\n');
  if (lines.length !== 6 || lines[0] !== 'v1') {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const purpose = lines[1];
  const canonicalOrigin = lines[2] ?? '';
  const email = (lines[3] ?? '').trim().toLowerCase();
  const nonceNum = Number(lines[4]);
  const issuedNum = Number(lines[5]);

  if (
    (purpose !== 'unsub' && purpose !== 'resub') ||
    !Number.isInteger(nonceNum) ||
    nonceNum < 1 ||
    !Number.isInteger(issuedNum) ||
    issuedNum <= 0 ||
    !isValidBareEmailAddress(email)
  ) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  if (purpose !== params.expectedPurpose) {
    return { ok: false, code: 'WRONG_PURPOSE' };
  }

  const normalizedExpectedOrigin = params.expectedOrigin.replace(/\/+$/, '');
  if (canonicalOrigin !== normalizedExpectedOrigin) {
    return { ok: false, code: 'WRONG_ORIGIN' };
  }

  if (issuedNum > params.nowUnixSeconds + MAX_FUTURE_SKEW_SECONDS) {
    return { ok: false, code: 'FUTURE_SKEW' };
  }

  const ttl = purpose === 'unsub' ? UNSUB_TOKEN_TTL_SECONDS : RESUB_TOKEN_TTL_SECONDS;
  if (params.nowUnixSeconds - issuedNum > ttl) {
    return { ok: false, code: 'EXPIRED' };
  }

  return {
    ok: true,
    claims: {
      purpose,
      canonicalOrigin,
      email,
      subscriptionNonce: nonceNum,
      issuedAtUnix: issuedNum,
    },
  };
}

/**
 * Isolate-local sliding-window rate limiter applied strictly to invalid/expired token failures
 * so valid RFC 8058 proxy bursts from Gmail/Yahoo/Apple Mail are never throttled.
 */
export class InvalidTokenRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxFailures: number;
  private readonly windowMs: number;

  constructor(options?: { readonly maxFailures?: number; readonly windowMs?: number }) {
    this.maxFailures = options?.maxFailures ?? 20;
    this.windowMs = options?.windowMs ?? 60_000;
  }

  private prune(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const list = this.buckets.get(key) ?? [];
    const active = list.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, active);
    }
    return active;
  }

  isBlocked(key: string, nowMs: number): boolean {
    return this.prune(key, nowMs).length >= this.maxFailures;
  }

  recordFailure(key: string, nowMs: number): boolean {
    const active = this.prune(key, nowMs);
    active.push(nowMs);
    this.buckets.set(key, active);
    return active.length > this.maxFailures;
  }
}
