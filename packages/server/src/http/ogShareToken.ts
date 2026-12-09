import type { Clock } from '@kinloom/core';
import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  sha256Hex,
} from '../crypto.js';

const OG_SHARE_TOKEN_DOMAIN = 'og-share-v1';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Default lifetime (5 minutes) for signed `/og/share/:token.png` capability tokens. */
export const DEFAULT_OG_SHARE_TOKEN_TTL_SECONDS = 300;

export interface OgShareTokenPayload {
  readonly v: 1;
  /** Hex-encoded SHA-256 hash of the invite token (raw invite secret is never embedded). */
  readonly invHash: string;
  readonly pid: string;
  readonly rev: number;
  /** Unix epoch seconds at which this OG share capability token expires. */
  readonly exp: number;
}

function isValidPayload(raw: unknown): raw is OgShareTokenPayload {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const rec = raw as Record<string, unknown>;
  return (
    rec['v'] === 1 &&
    typeof rec['invHash'] === 'string' &&
    SHA256_HEX_RE.test(rec['invHash']) &&
    typeof rec['pid'] === 'string' &&
    rec['pid'].length > 0 &&
    typeof rec['rev'] === 'number' &&
    Number.isInteger(rec['rev']) &&
    rec['rev'] >= 0 &&
    typeof rec['exp'] === 'number' &&
    Number.isInteger(rec['exp']) &&
    rec['exp'] > 0
  );
}

/**
 * Mints a short-lived HMAC-SHA256 signed capability token binding `sha256(inviteToken)`,
 * deceased person ID, entity revision ID, and an expiration timestamp (default 5 minutes)
 * for `/og/share/:token.png`. The raw invite token is never embedded in the URL payload.
 */
export async function signOgShareToken(params: {
  readonly secret: string;
  readonly inviteToken: string;
  readonly personId: string;
  readonly revisionId: number;
  readonly clock: Clock;
  readonly ttlSeconds?: number | undefined;
}): Promise<string> {
  const ttlSeconds = params.ttlSeconds ?? DEFAULT_OG_SHARE_TOKEN_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError('OG share token ttlSeconds must be a positive integer.');
  }
  const invHash = await sha256Hex(params.inviteToken);
  const nowSec = Math.floor(params.clock.now().getTime() / 1000);
  const payload: OgShareTokenPayload = {
    v: 1,
    invHash,
    pid: params.personId,
    rev: params.revisionId,
    exp: nowSec + ttlSeconds,
  };
  const encodedPayload = base64UrlEncodeString(JSON.stringify(payload));
  const signature = await hmacSignBase64Url(params.secret, `${OG_SHARE_TOKEN_DOMAIN}:${encodedPayload}`);
  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed OG share capability token and enforces its expiration timestamp.
 * Returns null if the token is malformed, fails signature verification, or is expired.
 */
export async function verifyOgShareToken(
  secret: string,
  token: string,
  clock: Clock
): Promise<OgShareTokenPayload | null> {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1 || token.indexOf('.', dotIdx + 1) !== -1) {
    return null;
  }
  const encodedPayload = token.slice(0, dotIdx);
  const signature = token.slice(dotIdx + 1);
  const valid = await hmacVerifyBase64Url(secret, `${OG_SHARE_TOKEN_DOMAIN}:${encodedPayload}`, signature);
  if (!valid) {
    return null;
  }
  const decodedJson = base64UrlDecodeString(encodedPayload);
  if (!decodedJson) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(decodedJson);
    if (!isValidPayload(parsed)) {
      return null;
    }
    const nowSec = Math.floor(clock.now().getTime() / 1000);
    if (parsed.exp <= nowSec) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
