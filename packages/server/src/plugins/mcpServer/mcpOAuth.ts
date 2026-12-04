/**
 * Stateless OAuth 2.1 + PKCE (S256) + CIMD + RFC 9728 / 8414 / 8707 / 9207 implementation
 * for `kinloom-mcp-server`. Runs on Cloudflare Workers isolates with zero D1 tables or Durable Objects.
 */

export const OAUTH_ACCESS_TOKEN_PREFIX = 'klm_oauth_';
const OAUTH_CODE_PREFIX = 'klm_code_';
const OAUTH_DCR_CLIENT_PREFIX = 'klm_client_';
const OAUTH_CSRF_PREFIX = 'klm_csrf_';

const OAUTH_CODE_TTL_SECONDS = 120;
const OAUTH_CSRF_TTL_SECONDS = 600;
const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signPayload(prefix: string, payload: unknown, secret: string): Promise<string> {
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${prefix}${encoded}`));
  const sig = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${prefix}${encoded}.${sig}`;
}

async function verifySignedPayload<T>(token: string, prefix: string, secret: string): Promise<T | null> {
  if (!token.startsWith(prefix)) {
    return null;
  }
  const rest = token.slice(prefix.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) {
    return null;
  }
  const encoded = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const sigBytes = base64UrlToBytes(sig);
  if (!sigBytes) {
    return null;
  }
  const key = await importHmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    new TextEncoder().encode(`${prefix}${encoded}`)
  );
  if (!valid) {
    return null;
  }
  const rawBytes = base64UrlToBytes(encoded);
  if (!rawBytes) {
    return null;
  }
  try {
    return JSON.parse(new TextDecoder().decode(rawBytes)) as T;
  } catch {
    return null;
  }
}

export async function computePkceS256Challenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

export function isAllowedOAuthRedirectUri(rawUri: string): boolean {
  try {
    const u = new URL(rawUri);
    if (u.hash) {
      return false;
    }
    if (u.protocol === 'https:') {
      return Boolean(u.hostname);
    }
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        u.hostname === '[::1]' ||
        u.hostname === '::1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface RegisteredDcrClientPayload {
  readonly name: string;
  readonly redirect_uris: readonly string[];
  readonly iat: number;
}

export async function createStatelessDcrClient(
  params: {
    readonly clientName: string;
    readonly redirectUris: readonly string[];
  },
  secret: string
): Promise<{
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uris: readonly string[];
  readonly grant_types: readonly string[];
  readonly response_types: readonly string[];
  readonly token_endpoint_auth_method: 'none';
}> {
  const payload: RegisteredDcrClientPayload = {
    name: params.clientName.slice(0, 80),
    redirect_uris: params.redirectUris.slice(0, 8),
    iat: Math.floor(Date.now() / 1000),
  };
  const clientId = await signPayload(OAUTH_DCR_CLIENT_PREFIX, payload, secret);
  return {
    client_id: clientId,
    client_name: payload.name,
    redirect_uris: payload.redirect_uris,
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export async function resolveOAuthClientDisplay(
  clientId: string,
  redirectUri: string,
  secret: string
): Promise<{ readonly valid: boolean; readonly displayName: string; readonly error?: string }> {
  const trimmed = clientId.trim();
  if (!trimmed) {
    return { valid: false, displayName: 'AI Assistant', error: 'Missing client_id.' };
  }
  if (trimmed.startsWith(OAUTH_DCR_CLIENT_PREFIX)) {
    const parsed = await verifySignedPayload<RegisteredDcrClientPayload>(
      trimmed,
      OAUTH_DCR_CLIENT_PREFIX,
      secret
    );
    if (!parsed) {
      return { valid: false, displayName: 'AI Assistant', error: 'Invalid registered client_id.' };
    }
    if (!parsed.redirect_uris.includes(redirectUri)) {
      return {
        valid: false,
        displayName: parsed.name,
        error: 'redirect_uri does not match registered client.',
      };
    }
    return { valid: true, displayName: parsed.name || 'AI Assistant' };
  }
  // CIMD (HTTPS URL client_id) or pre-registered identifier
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:' && url.hostname) {
      return { valid: true, displayName: url.hostname };
    }
  } catch {
    // Non-URL client_id; still require a valid redirect_uri
  }
  return { valid: true, displayName: trimmed.slice(0, 64) };
}

export interface OAuthAuthorizationCodePayload {
  readonly jti: string;
  readonly iss: string;
  readonly sub: string;
  readonly name: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code_challenge: string;
  readonly aud: string;
  readonly scope: 'archive:read';
  readonly exp: number;
}

export interface OAuthAccessTokenPayload {
  readonly iss: string;
  readonly sub: string;
  readonly name: string;
  readonly aud: string;
  readonly scope: 'archive:read';
  readonly iat: number;
  readonly exp: number;
}

interface OAuthConsentCsrfPayload {
  readonly sub: string;
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly code_challenge: string;
  readonly state: string;
  readonly exp: number;
}

export async function signConsentCsrfToken(
  payload: Omit<OAuthConsentCsrfPayload, 'exp'>,
  secret: string
): Promise<string> {
  return signPayload(
    OAUTH_CSRF_PREFIX,
    { ...payload, exp: Math.floor(Date.now() / 1000) + OAUTH_CSRF_TTL_SECONDS },
    secret
  );
}

export async function verifyConsentCsrfToken(
  token: string,
  expectedSub: string,
  secret: string
): Promise<OAuthConsentCsrfPayload | null> {
  const payload = await verifySignedPayload<OAuthConsentCsrfPayload>(token, OAUTH_CSRF_PREFIX, secret);
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  if (payload.sub !== expectedSub) return null;
  return payload;
}

export async function issueAuthorizationCode(
  params: Omit<OAuthAuthorizationCodePayload, 'jti' | 'exp' | 'scope'>,
  secret: string
): Promise<string> {
  const payload: OAuthAuthorizationCodePayload = {
    ...params,
    jti: crypto.randomUUID(),
    scope: 'archive:read',
    exp: Math.floor(Date.now() / 1000) + OAUTH_CODE_TTL_SECONDS,
  };
  return signPayload(OAUTH_CODE_PREFIX, payload, secret);
}

export async function verifyAuthorizationCode(
  code: string,
  secret: string
): Promise<OAuthAuthorizationCodePayload | null> {
  const payload = await verifySignedPayload<OAuthAuthorizationCodePayload>(code, OAUTH_CODE_PREFIX, secret);
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export async function issueOAuthAccessToken(
  params: {
    readonly iss: string;
    readonly sub: string;
    readonly name: string;
    readonly aud: string;
  },
  secret: string
): Promise<{ readonly accessToken: string; readonly expiresIn: number }> {
  const now = Math.floor(Date.now() / 1000);
  const payload: OAuthAccessTokenPayload = {
    iss: params.iss,
    sub: params.sub,
    name: params.name,
    aud: params.aud,
    scope: 'archive:read',
    iat: now,
    exp: now + OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  };
  const accessToken = await signPayload(OAUTH_ACCESS_TOKEN_PREFIX, payload, secret);
  return { accessToken, expiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS };
}

export async function verifyOAuthAccessToken(
  token: string,
  expectedOrigin: string,
  expectedAudience: string,
  secret: string
): Promise<OAuthAccessTokenPayload | null> {
  const payload = await verifySignedPayload<OAuthAccessTokenPayload>(
    token,
    OAUTH_ACCESS_TOKEN_PREFIX,
    secret
  );
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  if (payload.iss !== expectedOrigin) return null;
  if (payload.aud !== expectedAudience) return null;
  if (payload.scope !== 'archive:read') return null;
  return payload;
}

export function renderOAuthSignInRequiredHtml(params: {
  readonly archiveTitle: string;
  readonly clientName: string;
  readonly authorizeReturnPath: string;
  readonly hasGoogleAuth: boolean;
}): string {
  const title = escapeHtml(params.archiveTitle);
  const client = escapeHtml(params.clientName);
  const nextEncoded = encodeURIComponent(params.authorizeReturnPath);
  const googleUrl = `/api/auth/google/start?next=${nextEncoded}`;
  const homeSignInUrl = `/?next=${nextEncoded}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sign in to connect ${client} — ${title}</title>
<style>
  body { margin:0; font-family: Georgia, serif; background:#F5EFE2; color:#23272E; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:1.5rem; }
  .card { max-width:28rem; width:100%; background:#FCF9F2; border:1px solid #D5CBB8; border-radius:0.75rem; padding:1.75rem; box-shadow:0 8px 24px rgba(27,42,65,0.08); }
  h1 { margin:0 0 0.6rem; font-size:1.35rem; color:#1B2A41; }
  p { margin:0 0 1.1rem; font-family: system-ui, -apple-system, sans-serif; font-size:0.95rem; line-height:1.55; color:#4E4A42; }
  .btn { display:block; width:100%; box-sizing:border-box; text-align:center; padding:0.7rem 1rem; border-radius:0.45rem; font-family: system-ui, -apple-system, sans-serif; font-size:0.95rem; font-weight:600; text-decoration:none; margin-bottom:0.65rem; }
  .btn-primary { background:#1B2A41; color:#FCF9F2; }
  .btn-secondary { background:#EAE1CE; color:#23272E; border:1px solid #C8BDA8; }
</style>
</head>
<body>
  <main class="card">
    <h1>Sign in to ${title}</h1>
    <p><strong>${client}</strong> is requesting read-only access to deceased historical records in this family archive. Sign in with your archive account to continue.</p>
    ${params.hasGoogleAuth ? `<a class="btn btn-primary" href="${escapeHtml(googleUrl)}">Continue with Google</a>` : ''}
    <a class="btn ${params.hasGoogleAuth ? 'btn-secondary' : 'btn-primary'}" href="${escapeHtml(homeSignInUrl)}">Sign in with Email Link</a>
  </main>
</body>
</html>`;
}

export function renderOAuthConsentHtml(params: {
  readonly archiveTitle: string;
  readonly clientName: string;
  readonly userName: string;
  readonly userEmail: string;
  readonly csrfToken: string;
}): string {
  const title = escapeHtml(params.archiveTitle);
  const client = escapeHtml(params.clientName);
  const userName = escapeHtml(params.userName);
  const userEmail = escapeHtml(params.userEmail);
  const csrf = escapeHtml(params.csrfToken);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Connect ${client} — ${title}</title>
<style>
  body { margin:0; font-family: Georgia, serif; background:#F5EFE2; color:#23272E; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:1.5rem; }
  .card { max-width:30rem; width:100%; background:#FCF9F2; border:1px solid #D5CBB8; border-radius:0.75rem; padding:1.75rem; box-shadow:0 8px 24px rgba(27,42,65,0.08); }
  h1 { margin:0 0 0.5rem; font-size:1.35rem; color:#1B2A41; }
  p, li { font-family: system-ui, -apple-system, sans-serif; font-size:0.94rem; line-height:1.55; color:#4E4A42; }
  .who { background:#EAE1CE; border-radius:0.45rem; padding:0.55rem 0.8rem; margin:0.75rem 0 1rem; color:#23272E; font-size:0.875rem; }
  .privacy { border-left:4px solid #244A3C; background:#F5EFE2; padding:0.7rem 0.9rem; border-radius:0.35rem; margin:0 0 1.25rem; }
  .actions { display:flex; gap:0.65rem; flex-wrap:wrap; }
  button { flex:1 1 10rem; padding:0.7rem 1rem; border-radius:0.45rem; font-family: system-ui, -apple-system, sans-serif; font-size:0.95rem; font-weight:600; cursor:pointer; border:none; }
  .allow { background:#1B2A41; color:#FCF9F2; }
  .deny { background:#EAE1CE; color:#23272E; border:1px solid #C8BDA8; }
</style>
</head>
<body>
  <main class="card">
    <h1>Connect ${client} to ${title}?</h1>
    <p class="who">Signed in as <strong>${userName}</strong> (${userEmail})</p>
    <div class="privacy">
      <p style="margin:0;"><strong>Read-only historical access:</strong> ${client} will be able to search and read deceased family records, places, events, and sources. Living family members stay private, and it cannot edit or delete anything.</p>
    </div>
    <form method="POST" action="/oauth/authorize" class="actions">
      <input type="hidden" name="csrf_token" value="${csrf}" />
      <button type="submit" name="decision" value="approve" class="allow">Allow Read-Only Access</button>
      <button type="submit" name="decision" value="deny" class="deny">Cancel</button>
    </form>
  </main>
</body>
</html>`;
}
