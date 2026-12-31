/**
 * Domain-bound, purpose-bound, rotation-safe WebCrypto AES-256-GCM encrypted feed tokens.
 *
 * Uses authenticated encryption (AES-256-GCM) with a SHA-256 domain-separated key derived from
 * the server session secret so long-lived `?token=` query URLs never expose plaintext email PII
 * in browser history, proxies, or external feed client logs.
 */

import { base64UrlDecodeBytesStrict, base64UrlEncodeBytes } from '../crypto.js';

export const FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS = 5 * 60;

const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const MAX_CACHED_FEED_AES_KEYS = 32;

const TEXT_ENCODER = new TextEncoder();
const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const feedAesKeyCache = new Map<string, CryptoKey>();

async function getCachedFeedAesKey(derivationMaterial: string): Promise<CryptoKey> {
  const existing = feedAesKeyCache.get(derivationMaterial);
  if (existing !== undefined) {
    feedAesKeyCache.delete(derivationMaterial);
    feedAesKeyCache.set(derivationMaterial, existing);
    return existing;
  }
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(derivationMaterial));
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
  if (feedAesKeyCache.size >= MAX_CACHED_FEED_AES_KEYS && !feedAesKeyCache.has(derivationMaterial)) {
    const oldestKey = feedAesKeyCache.keys().next().value;
    if (oldestKey !== undefined) {
      feedAesKeyCache.delete(oldestKey);
    }
  }
  feedAesKeyCache.set(derivationMaterial, key);
  return key;
}

export interface FeedTokenClaims<TPurpose extends string = string> {
  readonly purpose: TPurpose;
  readonly canonicalOrigin: string;
  readonly email: string;
  readonly nonce: number;
  readonly issuedAtUnix: number;
}

export interface VerifyFeedTokenParams {
  readonly token: string;
  readonly expectedOrigin: string;
  readonly primarySecret: string;
  readonly previousSecret?: string | undefined;
  readonly nowUnixSeconds: number;
}

export type VerifyFeedTokenResult<TPurpose extends string = string> =
  | { readonly ok: true; readonly claims: FeedTokenClaims<TPurpose> }
  | {
      readonly ok: false;
      readonly code:
        | 'MALFORMED_TOKEN'
        | 'INVALID_SIGNATURE'
        | 'WRONG_PURPOSE'
        | 'WRONG_ORIGIN'
        | 'FUTURE_SKEW';
    };

export interface FeedTokenCodecConfig<TPurpose extends string> {
  readonly purpose: TPurpose;
  readonly version: string;
  readonly aad: string;
  readonly keyDerivationPrefix: string;
  readonly maxFutureSkewSeconds?: number | undefined;
}

export interface FeedTokenCodec<TPurpose extends string> {
  readonly sign: (claims: Omit<FeedTokenClaims<TPurpose>, 'purpose'>, secret: string) => Promise<string>;
  readonly verify: (params: VerifyFeedTokenParams) => Promise<VerifyFeedTokenResult<TPurpose>>;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

/**
 * Creates a domain-bound, purpose-bound, rotation-safe WebCrypto AES-256-GCM feed token codec
 * with zero database I/O.
 */
export function createFeedTokenCodec<const TPurpose extends string>(
  config: FeedTokenCodecConfig<TPurpose>
): FeedTokenCodec<TPurpose> {
  const { purpose: expectedPurpose, version: tokenVersion, aad, keyDerivationPrefix } = config;
  const maxFutureSkewSeconds = config.maxFutureSkewSeconds ?? FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS;

  if (!expectedPurpose || hasControlChars(expectedPurpose)) {
    throw new Error('Feed token codec purpose must be a non-empty string without control characters.');
  }
  if (!tokenVersion || tokenVersion.includes('.') || hasControlChars(tokenVersion)) {
    throw new Error('Feed token codec version must be non-empty without "." or control characters.');
  }
  if (!aad || !keyDerivationPrefix) {
    throw new Error('Feed token codec aad and keyDerivationPrefix must be non-empty strings.');
  }
  if (!Number.isFinite(maxFutureSkewSeconds) || maxFutureSkewSeconds < 0) {
    throw new Error('Feed token codec maxFutureSkewSeconds must be a finite non-negative number.');
  }

  const aadBytes = TEXT_ENCODER.encode(aad);

  function buildCanonicalPayload(claims: FeedTokenClaims<TPurpose>): string {
    return [
      tokenVersion,
      claims.purpose,
      normalizeOrigin(claims.canonicalOrigin),
      claims.email.trim().toLowerCase(),
      String(Math.trunc(claims.nonce)),
      String(Math.trunc(claims.issuedAtUnix)),
    ].join('\n');
  }

  function deriveAesKey(secret: string): Promise<CryptoKey> {
    return getCachedFeedAesKey(`${keyDerivationPrefix}${tokenVersion}:${secret}`);
  }

  async function tryDecryptPayload(
    secret: string,
    iv: Uint8Array,
    ciphertext: Uint8Array
  ): Promise<Uint8Array | null> {
    try {
      const key = await deriveAesKey(secret);
      const ivBuf = new Uint8Array(iv);
      const ctBuf = new Uint8Array(ciphertext);
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBuf, additionalData: aadBytes },
        key,
        ctBuf
      );
      return new Uint8Array(decrypted);
    } catch {
      return null;
    }
  }

  async function sign(claims: Omit<FeedTokenClaims<TPurpose>, 'purpose'>, secret: string): Promise<string> {
    if (secret.length === 0) {
      throw new Error('Feed token signing secret must not be empty.');
    }
    const canonicalOrigin = normalizeOrigin(claims.canonicalOrigin);
    const email = claims.email.trim().toLowerCase();
    const nonce = Math.trunc(claims.nonce);
    const issuedAtUnix = Math.trunc(claims.issuedAtUnix);
    if (!canonicalOrigin || hasControlChars(canonicalOrigin) || !email || hasControlChars(email)) {
      throw new Error(
        'Feed token claims must include valid canonicalOrigin and email without control characters.'
      );
    }
    if (
      !Number.isSafeInteger(nonce) ||
      nonce < 1 ||
      !Number.isSafeInteger(issuedAtUnix) ||
      issuedAtUnix < 0
    ) {
      throw new Error(
        'Feed token claims must include a positive safe-integer nonce and non-negative issuedAtUnix.'
      );
    }

    const normalized: FeedTokenClaims<TPurpose> = {
      purpose: expectedPurpose,
      canonicalOrigin,
      email,
      nonce,
      issuedAtUnix,
    };
    const payloadBytes = TEXT_ENCODER.encode(buildCanonicalPayload(normalized));
    const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
    const key = await deriveAesKey(secret);
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadBytes }, key, payloadBytes)
    );
    const combined = new Uint8Array(iv.length + encrypted.length);
    combined.set(iv, 0);
    combined.set(encrypted, iv.length);
    return `${tokenVersion}.${base64UrlEncodeBytes(combined)}`;
  }

  async function verify(params: VerifyFeedTokenParams): Promise<VerifyFeedTokenResult<TPurpose>> {
    if (hasControlChars(params.token)) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    const raw = params.token.trim();
    if (!raw || raw.length > 1024) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0 || dotIdx !== raw.lastIndexOf('.')) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    const version = raw.slice(0, dotIdx);
    if (version !== tokenVersion) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    const bodyB64 = raw.slice(dotIdx + 1);
    const combined = base64UrlDecodeBytesStrict(bodyB64);
    if (!combined || combined.length <= AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    if (params.primarySecret.length === 0) {
      return { ok: false, code: 'INVALID_SIGNATURE' };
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
      payloadText = FATAL_UTF8_DECODER.decode(decryptedBytes);
    } catch {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }

    const parts = payloadText.split('\n');
    if (parts.length !== 6 || parts[0] !== tokenVersion) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    const [, purpose, canonicalOrigin, email, nonceStr, issuedAtStr] = parts;
    if (
      !purpose ||
      !canonicalOrigin ||
      !email ||
      !nonceStr ||
      !issuedAtStr ||
      hasControlChars(canonicalOrigin) ||
      hasControlChars(email)
    ) {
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

    if (purpose !== expectedPurpose) {
      return { ok: false, code: 'WRONG_PURPOSE' };
    }

    if (normalizeOrigin(canonicalOrigin) !== normalizeOrigin(params.expectedOrigin)) {
      return { ok: false, code: 'WRONG_ORIGIN' };
    }

    if (issuedAtUnix - params.nowUnixSeconds > maxFutureSkewSeconds) {
      return { ok: false, code: 'FUTURE_SKEW' };
    }

    return {
      ok: true,
      claims: {
        purpose: expectedPurpose,
        canonicalOrigin: normalizeOrigin(canonicalOrigin),
        email: email.trim().toLowerCase(),
        nonce,
        issuedAtUnix,
      },
    };
  }

  return { sign, verify };
}
