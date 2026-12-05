import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliValidationError } from '../../../../errors.js';
import { expandHomePath } from '../../runtime/cache.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchUserSummary,
  type StoredBrowserSession,
  type StoredFamilySearchSession,
  type StoredOAuthSession,
} from './types.js';

const VALID_ENVS: ReadonlySet<string> = new Set(['production', 'beta', 'integration']);

export const INTERACTIVE_LOGIN_ACTION =
  'Do not retry automatically. Ask the human user to run `kinloom familysearch login` in an interactive terminal with a visible browser.';

export function resolveFamilySearchEnv(cliEnv: string | undefined, env: NodeJS.ProcessEnv): FamilySearchEnv {
  const candidate = (cliEnv?.trim() || env['KINLOOM_FAMILYSEARCH_ENV']?.trim() || 'production').toLowerCase();
  if (!VALID_ENVS.has(candidate)) {
    throw new CliValidationError(
      `Invalid FamilySearch environment '${candidate}'. Expected one of: production, beta, integration.`
    );
  }
  return candidate as FamilySearchEnv;
}

export function resolveConfigDir(env: NodeJS.ProcessEnv): string {
  const override = env['KINLOOM_FAMILYSEARCH_CONFIG_DIR']?.trim();
  if (override) {
    return path.resolve(expandHomePath(override, env));
  }
  const xdg = env['XDG_CONFIG_HOME']?.trim();
  if (xdg) {
    return path.join(path.resolve(expandHomePath(xdg, env)), 'kinloom', 'familysearch');
  }
  const home = env['HOME']?.trim() || os.homedir();
  return path.join(path.resolve(home), '.config', 'kinloom', 'familysearch');
}

export function resolveSessionPath(env: NodeJS.ProcessEnv): string {
  return path.join(resolveConfigDir(env), 'session.json');
}

export function resolveBrowserProfileDir(env: NodeJS.ProcessEnv): string {
  return path.join(resolveConfigDir(env), 'chromium-profile');
}

export function isInteractiveTerminal(
  env: NodeJS.ProcessEnv,
  override?: (env: NodeJS.ProcessEnv) => boolean
): boolean {
  if (override) {
    return override(env);
  }
  const ci = (env['CI'] ?? '').trim().toLowerCase();
  if (ci === 'true' || ci === '1') {
    return false;
  }
  const nonInteractive = (env['KINLOOM_NON_INTERACTIVE'] ?? '').trim().toLowerCase();
  if (nonInteractive === 'true' || nonInteractive === '1') {
    return false;
  }
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function assertInteractiveHuman(
  env: NodeJS.ProcessEnv,
  reason: string,
  override?: (env: NodeJS.ProcessEnv) => boolean
): void {
  if (!isInteractiveTerminal(env, override)) {
    throw new FamilySearchError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      `${reason} FamilySearch authentication requires a live human in an interactive terminal and visible browser.`,
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }
}

function parseUserSummary(raw: unknown): FamilySearchUserSummary | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const id = typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim() : undefined;
  const contactName =
    typeof raw['contact_name'] === 'string' && raw['contact_name'].trim()
      ? raw['contact_name'].trim()
      : undefined;
  const personId =
    typeof raw['person_id'] === 'string' && raw['person_id'].trim() ? raw['person_id'].trim() : undefined;
  if (!id && !contactName && !personId) {
    return undefined;
  }
  return { id, contact_name: contactName, person_id: personId };
}

export function loadSession(env: NodeJS.ProcessEnv): StoredFamilySearchSession | null {
  const sessionPath = resolveSessionPath(env);
  let rawText: string;
  try {
    rawText = fs.readFileSync(sessionPath, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || parsed['schema'] !== 1) {
    return null;
  }
  const envName = typeof parsed['env'] === 'string' ? parsed['env'] : '';
  if (!VALID_ENVS.has(envName)) {
    return null;
  }
  const resolvedEnv = envName as FamilySearchEnv;
  const user = parseUserSummary(parsed['user']);

  if (parsed['mode'] === 'oauth') {
    const accessToken = typeof parsed['access_token'] === 'string' ? parsed['access_token'].trim() : '';
    const clientId = typeof parsed['client_id'] === 'string' ? parsed['client_id'].trim() : '';
    const obtainedAt = typeof parsed['obtained_at'] === 'string' ? parsed['obtained_at'].trim() : '';
    if (!accessToken || !clientId || !obtainedAt) {
      return null;
    }
    const tokenType =
      typeof parsed['token_type'] === 'string' && parsed['token_type'].trim()
        ? parsed['token_type'].trim()
        : 'Bearer';
    const refreshToken =
      typeof parsed['refresh_token'] === 'string' && parsed['refresh_token'].trim()
        ? parsed['refresh_token'].trim()
        : undefined;
    const expiresAt =
      typeof parsed['expires_at'] === 'string' && parsed['expires_at'].trim()
        ? parsed['expires_at'].trim()
        : undefined;
    const session: StoredOAuthSession = {
      schema: 1,
      mode: 'oauth',
      env: resolvedEnv,
      client_id: clientId,
      access_token: accessToken,
      token_type: tokenType,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      obtained_at: obtainedAt,
      user,
    };
    return session;
  }

  if (parsed['mode'] === 'browser') {
    const authenticatedAt =
      typeof parsed['authenticated_at'] === 'string' ? parsed['authenticated_at'].trim() : '';
    if (!authenticatedAt) {
      return null;
    }
    const profileDir =
      typeof parsed['profile_dir'] === 'string' && parsed['profile_dir'].trim()
        ? parsed['profile_dir'].trim()
        : undefined;
    const rawCdpUrl =
      typeof parsed['cdp_url'] === 'string' && parsed['cdp_url'].trim()
        ? parsed['cdp_url'].trim()
        : undefined;
    const cdpUrl = rawCdpUrl?.toLowerCase() === 'auto' ? 'auto' : rawCdpUrl;
    const session: StoredBrowserSession = {
      schema: 1,
      mode: 'browser',
      env: resolvedEnv,
      profile_dir: profileDir,
      cdp_url: cdpUrl,
      authenticated_at: authenticatedAt,
      user,
    };
    return session;
  }

  return null;
}

export function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Platforms without POSIX chmod semantics ignore permission updates.
  }
}

export function saveSession(env: NodeJS.ProcessEnv, session: StoredFamilySearchSession): string {
  const dir = resolveConfigDir(env);
  ensurePrivateDir(dir);
  const sessionPath = path.join(dir, 'session.json');
  const tmpPath = path.join(dir, `.session.${process.pid}.${process.hrtime.bigint()}.tmp`);
  const payload = `${JSON.stringify(session, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
    fs.renameSync(tmpPath, sessionPath);
    try {
      fs.chmodSync(sessionPath, 0o600);
    } catch {
      // Ignore chmod failure on non-POSIX filesystems.
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw err;
  }
  return sessionPath;
}

export function clearSession(
  env: NodeJS.ProcessEnv,
  options: { readonly removeProfile?: boolean } = {}
): { readonly removedSession: boolean; readonly removedProfile: boolean } {
  const sessionPath = resolveSessionPath(env);
  let removedSession = false;
  if (fs.existsSync(sessionPath)) {
    fs.rmSync(sessionPath, { force: true });
    removedSession = true;
  }

  let removedProfile = false;
  if (options.removeProfile) {
    const profileDir = resolveBrowserProfileDir(env);
    if (fs.existsSync(profileDir)) {
      fs.rmSync(profileDir, { recursive: true, force: true });
      removedProfile = true;
    }
  }

  return { removedSession, removedProfile };
}

export function isOAuthSessionExpired(session: StoredOAuthSession, nowMs: number): boolean {
  if (!session.expires_at) {
    return false;
  }
  const expiresMs = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresMs)) {
    return false;
  }
  return nowMs >= expiresMs;
}

export function collectSecretsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const keys = [
    'KINLOOM_FAMILYSEARCH_ACCESS_TOKEN',
    'KINLOOM_FAMILYSEARCH_CLIENT_ID',
    'KINLOOM_TOKEN',
    'KINLOOM_API_KEY',
  ];
  const out: string[] = [];
  for (const key of keys) {
    const val = env[key]?.trim();
    if (val) {
      out.push(val);
    }
  }
  return out;
}

export function redactFamilySearchSecrets(
  text: string,
  extraSecrets: readonly (string | undefined)[] = []
): string {
  let out = text;
  out = out.replace(/(Bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]');
  out = out.replace(
    /((?:access_token|refresh_token|code_verifier|client_secret|id_token|auth_token|session_id|fssessionid)=)[^&\s"'<>]+/gi,
    '$1[REDACTED]'
  );
  out = out.replace(
    /("(?:access_token|refresh_token|code_verifier|client_secret|id_token|auth_token)"\s*:\s*")[^"]+(")/gi,
    '$1[REDACTED]$2'
  );
  out = out.replace(/(cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]');

  for (const secret of extraSecrets) {
    const trimmed = secret?.trim() ?? '';
    if (trimmed.length === 0) {
      continue;
    }
    out = out.split(trimmed).join('[REDACTED]');
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out;
}
