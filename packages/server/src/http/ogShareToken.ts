import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
} from '../crypto.js';

const OG_SHARE_TOKEN_DOMAIN = 'og-share-v1';

export interface OgShareTokenPayload {
  readonly v: 1;
  readonly inv: string;
  readonly pid: string;
  readonly rev: number;
}

function isValidPayload(raw: unknown): raw is OgShareTokenPayload {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const rec = raw as Record<string, unknown>;
  return (
    rec['v'] === 1 &&
    typeof rec['inv'] === 'string' &&
    rec['inv'].length > 0 &&
    typeof rec['pid'] === 'string' &&
    rec['pid'].length > 0 &&
    typeof rec['rev'] === 'number' &&
    Number.isInteger(rec['rev']) &&
    rec['rev'] >= 0
  );
}

/**
 * Mints an HMAC-SHA256 signed capability token binding an active invite token,
 * deceased person ID, and entity revision ID for `/og/share/:token.png`.
 */
export async function signOgShareToken(params: {
  readonly secret: string;
  readonly inviteToken: string;
  readonly personId: string;
  readonly revisionId: number;
}): Promise<string> {
  const payload: OgShareTokenPayload = {
    v: 1,
    inv: params.inviteToken,
    pid: params.personId,
    rev: params.revisionId,
  };
  const encodedPayload = base64UrlEncodeString(JSON.stringify(payload));
  const signature = await hmacSignBase64Url(params.secret, `${OG_SHARE_TOKEN_DOMAIN}:${encodedPayload}`);
  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed OG share capability token.
 * Returns null if the token is malformed or fails signature verification.
 */
export async function verifyOgShareToken(secret: string, token: string): Promise<OgShareTokenPayload | null> {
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
    return isValidPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
