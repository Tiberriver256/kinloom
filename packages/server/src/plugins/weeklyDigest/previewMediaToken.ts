/**
 * Purpose-bound, origin-bound, rotation-safe, 60-day time-bounded WebCrypto HMAC-SHA256
 * capability tokens for inline weekly digest photo thumbnails.
 *
 * Modeled on `unsubscribeToken.ts` and `ogPreviewKey.ts` so private-archive email clients
 * can fetch deceased-only thumbnails without user session cookies while live privacy checks
 * remain fail-closed on every request.
 */

import { normalizeMediaReferencePath } from '@kinloom/core';
import { base64UrlDecodeBytesStrict, base64UrlEncodeBytes } from '../../crypto.js';
import { isSafeRelativeMediaKey } from '../../services/mediaService.js';
import { constantTimeEqualBytes, MAX_FUTURE_SKEW_SECONDS } from './unsubscribeToken.js';

export const DIGEST_PREVIEW_MEDIA_TOKEN_PURPOSE = 'digest_media_preview_v1' as const;
export const DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS = 60 * 24 * 60 * 60; // 60 days
export const DIGEST_PREVIEW_MEDIA_ROUTE_PATH = '/api/plugins/weekly-digest/media-preview' as const;
export const DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE = 'kinloom-weekly-digest-media-preview-v1' as const;

export interface DigestPreviewMediaClaims {
  readonly canonicalOrigin: string;
  readonly mediaPath: string;
  readonly issuedAtUnix: number;
}

export type VerifyDigestPreviewMediaTokenResult =
  | { readonly ok: true; readonly claims: DigestPreviewMediaClaims }
  | {
      readonly ok: false;
      readonly code:
        | 'MALFORMED_TOKEN'
        | 'INVALID_SIGNATURE'
        | 'WRONG_PURPOSE'
        | 'WRONG_ORIGIN'
        | 'INVALID_MEDIA_PATH'
        | 'EXPIRED'
        | 'FUTURE_SKEW';
    };

function normalizeOrigin(rawOrigin: string): string {
  return rawOrigin.trim().replace(/\/+$/, '');
}

export function parseSafeDigestPreviewMediaPath(
  rawPath: string
): { readonly canonicalPath: string; readonly prefix: 'media' | 'sources'; readonly key: string } | null {
  const canonical = normalizeMediaReferencePath(rawPath);
  if (!canonical) {
    return null;
  }
  if (canonical.startsWith('/media/')) {
    const key = canonical.slice('/media/'.length);
    if (!isSafeRelativeMediaKey(key)) {
      return null;
    }
    return { canonicalPath: canonical, prefix: 'media', key };
  }
  if (canonical.startsWith('/sources/')) {
    const key = canonical.slice('/sources/'.length);
    if (!isSafeRelativeMediaKey(key)) {
      return null;
    }
    return { canonicalPath: canonical, prefix: 'sources', key };
  }
  return null;
}

function buildCanonicalPayload(claims: DigestPreviewMediaClaims): string {
  return [
    'v1',
    DIGEST_PREVIEW_MEDIA_TOKEN_PURPOSE,
    normalizeOrigin(claims.canonicalOrigin),
    claims.mediaPath,
    String(Math.trunc(claims.issuedAtUnix)),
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

/**
 * Signs a domain-separated, purpose-bound, 60-day capability token for a canonical
 * `/media/...` or `/sources/...` thumbnail path.
 */
export async function signDigestPreviewMediaToken(
  claims: DigestPreviewMediaClaims,
  secret: string
): Promise<string> {
  const parsedPath = parseSafeDigestPreviewMediaPath(claims.mediaPath);
  if (!parsedPath) {
    throw new Error(`Invalid digest preview media path: ${claims.mediaPath}`);
  }
  const normalized: DigestPreviewMediaClaims = {
    canonicalOrigin: normalizeOrigin(claims.canonicalOrigin),
    mediaPath: parsedPath.canonicalPath,
    issuedAtUnix: Math.trunc(claims.issuedAtUnix),
  };
  const payload = buildCanonicalPayload(normalized);
  const payloadBytes = new TextEncoder().encode(payload);
  const mac = await computeHmacSha256(secret, payload);
  return `${base64UrlEncodeBytes(payloadBytes)}.${base64UrlEncodeBytes(mac)}`;
}

/**
 * Pure WebCrypto verification (zero D1/R2 I/O). Checks constant-time HMAC-SHA256 across
 * primary and optional previous rotation secrets before validating purpose, origin, path,
 * expiry (60 days), and future clock skew.
 */
export async function verifyDigestPreviewMediaToken(params: {
  readonly token: string;
  readonly expectedOrigin: string;
  readonly primarySecret: string;
  readonly previousSecret?: string | null | undefined;
  readonly nowUnixSeconds: number;
}): Promise<VerifyDigestPreviewMediaTokenResult> {
  const parts = params.token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const payloadBytes = base64UrlDecodeBytesStrict(parts[0]);
  const sigBytes = base64UrlDecodeBytesStrict(parts[1]);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 32) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  let payloadStr: string;
  try {
    payloadStr = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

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
  if (lines.length !== 5 || lines[0] !== 'v1') {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const purpose = lines[1] ?? '';
  const canonicalOrigin = lines[2] ?? '';
  const mediaPath = lines[3] ?? '';
  const issuedNum = Number(lines[4]);

  if (purpose !== DIGEST_PREVIEW_MEDIA_TOKEN_PURPOSE) {
    return { ok: false, code: 'WRONG_PURPOSE' };
  }

  if (!Number.isInteger(issuedNum) || issuedNum <= 0) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const normalizedExpectedOrigin = normalizeOrigin(params.expectedOrigin);
  if (canonicalOrigin !== normalizedExpectedOrigin) {
    return { ok: false, code: 'WRONG_ORIGIN' };
  }

  const parsedPath = parseSafeDigestPreviewMediaPath(mediaPath);
  if (!parsedPath || parsedPath.canonicalPath !== mediaPath) {
    return { ok: false, code: 'INVALID_MEDIA_PATH' };
  }

  if (issuedNum > params.nowUnixSeconds + MAX_FUTURE_SKEW_SECONDS) {
    return { ok: false, code: 'FUTURE_SKEW' };
  }

  if (params.nowUnixSeconds - issuedNum > DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS) {
    return { ok: false, code: 'EXPIRED' };
  }

  return {
    ok: true,
    claims: {
      canonicalOrigin,
      mediaPath: parsedPath.canonicalPath,
      issuedAtUnix: issuedNum,
    },
  };
}

/**
 * Builds a signed HTTPS preview endpoint URL for an eligible digest thumbnail path.
 */
export async function buildSignedDigestPreviewMediaUrl(params: {
  readonly siteOrigin: string;
  readonly mediaPath: string;
  readonly secret: string;
  readonly issuedAtUnix: number;
}): Promise<string> {
  const normalizedOrigin = normalizeOrigin(params.siteOrigin);
  const token = await signDigestPreviewMediaToken(
    {
      canonicalOrigin: normalizedOrigin,
      mediaPath: params.mediaPath,
      issuedAtUnix: params.issuedAtUnix,
    },
    params.secret
  );
  return `${normalizedOrigin}${DIGEST_PREVIEW_MEDIA_ROUTE_PATH}?token=${encodeURIComponent(token)}`;
}
