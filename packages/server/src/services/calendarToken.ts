/**
 * Domain-bound, purpose-bound, rotation-safe WebCrypto AES-256-GCM encrypted calendar feed tokens.
 *
 * Uses authenticated encryption (AES-256-GCM) with a SHA-256 domain-separated key derived from
 * the server session secret so long-lived `?token=` query URLs never expose plaintext email PII
 * in browser history, proxies, or external calendar server logs.
 */

export const CALENDAR_TOKEN_PURPOSE = 'calendar_feed' as const;
export const CALENDAR_TOKEN_MAX_FUTURE_SKEW_SECONDS = 5 * 60;

const TOKEN_VERSION = 'v2' as const;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const AAD_BYTES = new TextEncoder().encode('kinloom:calendar-feed:v2');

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

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

function buildCanonicalPayload(claims: CalendarTokenClaims): string {
  return [
    TOKEN_VERSION,
    claims.purpose,
    normalizeOrigin(claims.canonicalOrigin),
    claims.email.trim().toLowerCase(),
    String(Math.trunc(claims.nonce)),
    String(Math.trunc(claims.issuedAtUnix)),
  ].join('\n');
}

async function deriveCalendarAesKey(secret: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`kinloom:calendar-feed-enc:${TOKEN_VERSION}:${secret}`)
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [usage]);
}

async function tryDecryptPayload(
  secret: string,
  iv: Uint8Array,
  ciphertext: Uint8Array
): Promise<Uint8Array | null> {
  try {
    const key = await deriveCalendarAesKey(secret, 'decrypt');
    const ivBuf = new Uint8Array(iv);
    const ctBuf = new Uint8Array(ciphertext);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBuf, additionalData: AAD_BYTES },
      key,
      ctBuf
    );
    return new Uint8Array(decrypted);
  } catch {
    return null;
  }
}

/**
 * Encrypts and authenticates a domain-bound, per-user nonce-bound calendar subscription token
 * using WebCrypto AES-256-GCM. Zero plaintext email PII appears in the resulting token string.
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
  const payloadBytes = new TextEncoder().encode(buildCanonicalPayload(normalized));
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const key = await deriveCalendarAesKey(secret, 'encrypt');
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD_BYTES }, key, payloadBytes)
  );
  const combined = new Uint8Array(iv.length + encrypted.length);
  combined.set(iv, 0);
  combined.set(encrypted, iv.length);
  return `${TOKEN_VERSION}.${toBase64Url(combined)}`;
}

/**
 * Pure WebCrypto verification (zero DB I/O). Decrypts and authenticates the AES-256-GCM token
 * across primary and optional previous rotation secrets before validating purpose, origin, and future skew.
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
  const version = raw.slice(0, dotIdx);
  if (version !== TOKEN_VERSION) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const bodyB64 = raw.slice(dotIdx + 1);
  const combined = fromBase64Url(bodyB64);
  if (!combined || combined.length <= AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const iv = combined.subarray(0, AES_GCM_IV_BYTES);
  const ciphertext = combined.subarray(AES_GCM_IV_BYTES);

  let decryptedBytes = await tryDecryptPayload(params.primarySecret, iv, ciphertext);
  if (!decryptedBytes && params.previousSecret && params.previousSecret.length > 0) {
    decryptedBytes = await tryDecryptPayload(params.previousSecret, iv, ciphertext);
  }
  if (!decryptedBytes) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  let payloadText: string;
  try {
    payloadText = new TextDecoder('utf-8', { fatal: true }).decode(decryptedBytes);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const parts = payloadText.split('\n');
  if (parts.length !== 6 || parts[0] !== TOKEN_VERSION) {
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
