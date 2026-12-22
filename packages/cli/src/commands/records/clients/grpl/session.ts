import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHomePath, resolveCacheDir } from '../../runtime/cache.js';
import { ensurePrivateDir, isInteractiveTerminal, writePrivateJsonFile } from '../../runtime/cdp.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  GRPL_DEFAULT_CACHE_SUBDIR,
  GRPL_INTERACTIVE_AUTH_ACTION,
  GrplError,
  type StoredGrplSession,
} from './types.js';

export function resolveGrplConfigDir(env: NodeJS.ProcessEnv): string {
  const override = env['KINLOOM_GRPL_CONFIG_DIR']?.trim();
  if (override) {
    return path.resolve(expandHomePath(override, env));
  }
  const xdg = env['XDG_CONFIG_HOME']?.trim();
  if (xdg) {
    return path.join(path.resolve(expandHomePath(xdg, env)), 'kinloom', 'grpl');
  }
  const home = env['HOME']?.trim() || os.homedir();
  return path.join(path.resolve(home), '.config', 'kinloom', 'grpl');
}

export function resolveGrplCacheDir(env: NodeJS.ProcessEnv, flagValue?: string): string {
  return resolveCacheDir({
    flagValue,
    env,
    envVars: ['KINLOOM_GRPL_CACHE_DIR'],
    defaultSubdir: GRPL_DEFAULT_CACHE_SUBDIR,
    useXdgCacheHome: false,
  });
}

export function resolveGrplSessionPath(env: NodeJS.ProcessEnv): string {
  return path.join(resolveGrplConfigDir(env), 'session.json');
}

export function resolveGrplProfileDir(env: NodeJS.ProcessEnv): string {
  return path.join(resolveGrplConfigDir(env), 'chromium-profile');
}

export function normalizeGrplCookieHeader(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new GrplError('INVALID_ARGUMENT', 'Cookie value cannot be empty.', {
      exitCode: 2,
      requiresInteractiveHuman: false,
    });
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new GrplError('INVALID_ARGUMENT', 'Cookie header must not contain newline characters.', {
      exitCode: 2,
      requiresInteractiveHuman: false,
    });
  }
  return trimmed.includes('=') ? trimmed : `collectiveaccess=${trimmed}`;
}

export function loadGrplSession(env: NodeJS.ProcessEnv): StoredGrplSession | null {
  const sessionPath = resolveGrplSessionPath(env);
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
  const authenticatedAt =
    typeof parsed['authenticated_at'] === 'string' ? parsed['authenticated_at'].trim() : '';
  if (!authenticatedAt) {
    return null;
  }
  const cdpUrl =
    typeof parsed['cdp_url'] === 'string' && parsed['cdp_url'].trim() ? parsed['cdp_url'].trim() : undefined;
  const profileDir =
    typeof parsed['profile_dir'] === 'string' && parsed['profile_dir'].trim()
      ? parsed['profile_dir'].trim()
      : undefined;
  const cookie =
    typeof parsed['cookie'] === 'string' && parsed['cookie'].trim() ? parsed['cookie'].trim() : undefined;
  return {
    schema: 1,
    cdp_url: cdpUrl,
    profile_dir: profileDir,
    cookie,
    authenticated_at: authenticatedAt,
  };
}

export function saveGrplSession(env: NodeJS.ProcessEnv, session: StoredGrplSession): string {
  ensurePrivateDir(resolveGrplConfigDir(env));
  return writePrivateJsonFile(resolveGrplSessionPath(env), session);
}

export function assertGrplInteractiveHuman(
  env: NodeJS.ProcessEnv,
  reason: string,
  override?: (env: NodeJS.ProcessEnv) => boolean
): void {
  if (!isInteractiveTerminal(env, override)) {
    throw new GrplError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      `${reason} GRPL authentication requires a live human operator in an interactive terminal and visible browser.`,
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: GRPL_INTERACTIVE_AUTH_ACTION,
      }
    );
  }
}

export function redactGrplSecrets(text: string, extraSecrets: readonly (string | undefined)[] = []): string {
  let out = text;
  out = out.replace(/((?:collectiveaccess|cf_clearance|auth_token)=)[^&\s"',;<>]+/gi, '$1[REDACTED]');
  out = out.replace(/(cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]');
  for (const secret of extraSecrets) {
    const trimmed = secret?.trim() ?? '';
    if (trimmed.length > 0) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  return out;
}
