import { CliValidationError } from '../../../../errors.js';
import { getStringListOption, type ParsedCommandArgs } from '../../runtime/args.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { createBrowserTransport } from './browserTransport.js';
import { validatePid } from './identifiers.js';
import { createOAuthTransport } from './oauthTransport.js';
import { parseYearOrRange } from './searchQuery.js';
import {
  INTERACTIVE_LOGIN_ACTION,
  isOAuthSessionExpired,
  loadSession,
  resolveFamilySearchEnv,
} from './session.js';
import {
  FamilySearchError,
  type FamilySearchErrorCode,
  type FamilySearchOverrides,
  type FamilySearchResolveMode,
  type FamilySearchTransport,
} from './types.js';

export function parseOptionalYear(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const parsed = parseYearOrRange(trimmed);
  if (!parsed) {
    throw new CliValidationError(
      `Invalid ${flag} value '${raw}' (expected 4-digit YYYY or range YYYY-YYYY).`
    );
  }
  return parsed.from === parsed.to ? parsed.from : `${parsed.from}-${parsed.to}`;
}

export function resolveAuthenticatedTransport(options: {
  readonly requestedMode: FamilySearchResolveMode;
  readonly cdpUrl?: string | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
  readonly trackSecret: (secret: string | undefined) => void;
}): FamilySearchTransport {
  const { requestedMode, ctx, overrides, trackSecret } = options;
  const cliCdpUrl = options.cdpUrl?.trim() || undefined;
  const envCdpUrl = ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const effectiveCdpUrl = cliCdpUrl ?? envCdpUrl;
  const stored = loadSession(ctx.env);

  if (cliCdpUrl && (requestedMode === 'auto' || requestedMode === 'browser')) {
    return createBrowserTransport({
      env: stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env),
      cdpUrl: cliCdpUrl,
      ctx,
      overrides,
    });
  }

  const envToken = ctx.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN']?.trim();
  if (envToken && (requestedMode === 'auto' || requestedMode === 'oauth')) {
    trackSecret(envToken);
    const env = resolveFamilySearchEnv(undefined, ctx.env);
    return createOAuthTransport({ env, accessToken: envToken, ctx, random: overrides?.random });
  }

  if (!stored) {
    if (effectiveCdpUrl && (requestedMode === 'auto' || requestedMode === 'browser')) {
      return createBrowserTransport({
        env: resolveFamilySearchEnv(undefined, ctx.env),
        cdpUrl: effectiveCdpUrl,
        ctx,
        overrides,
      });
    }
    throw new FamilySearchError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      'No FamilySearch session is active. Interactive human login is required before reading FamilySearch records.',
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }

  if (stored.mode === 'oauth') {
    trackSecret(stored.access_token);
    trackSecret(stored.refresh_token);
    trackSecret(stored.client_id);
    if (requestedMode === 'browser') {
      if (effectiveCdpUrl) {
        return createBrowserTransport({
          env: stored.env,
          cdpUrl: effectiveCdpUrl,
          ctx,
          overrides,
        });
      }
      throw new FamilySearchError(
        'INTERACTIVE_HUMAN_AUTH_REQUIRED',
        'No FamilySearch browser session is stored (only an OAuth session exists). Run `kinloom familysearch login --mode browser` interactively.',
        {
          exitCode: 2,
          requiresInteractiveHuman: true,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    if (isOAuthSessionExpired(stored, ctx.nowMs())) {
      throw new FamilySearchError(
        'SESSION_EXPIRED',
        'Stored FamilySearch OAuth session has expired. Re-authenticate interactively with `kinloom familysearch login --mode oauth`.',
        {
          exitCode: 1,
          requiresInteractiveHuman: true,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    return createOAuthTransport({
      env: stored.env,
      accessToken: stored.access_token,
      ctx,
      random: overrides?.random,
    });
  }

  if (requestedMode === 'oauth') {
    throw new FamilySearchError(
      'INTERACTIVE_HUMAN_AUTH_REQUIRED',
      'No FamilySearch OAuth session is stored (only a browser session exists). Run `kinloom familysearch login --mode oauth` interactively.',
      {
        exitCode: 2,
        requiresInteractiveHuman: true,
        actionRequired: INTERACTIVE_LOGIN_ACTION,
      }
    );
  }

  return createBrowserTransport({
    env: stored.env,
    profileDir: stored.profile_dir,
    cdpUrl: effectiveCdpUrl ?? stored.cdp_url,
    ctx,
    overrides,
  });
}

const FATAL_DOSSIER_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

const FATAL_BATCH_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

const FATAL_DOWNLOAD_BATCH_ERROR_CODES: ReadonlySet<FamilySearchErrorCode> = new Set<FamilySearchErrorCode>([
  'INTERACTIVE_HUMAN_AUTH_REQUIRED',
  'SESSION_EXPIRED',
  'ANTI_BOT_CHALLENGE',
  'BROWSER_UNAVAILABLE',
  'UNSUPPORTED_HOST',
  'INVALID_IDENTIFIER',
  'INVALID_ARGUMENT',
]);

export function isFatalBatchError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_BATCH_ERROR_CODES.has(err.errorCode);
}

export function isFatalDownloadBatchError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_DOWNLOAD_BATCH_ERROR_CODES.has(err.errorCode);
}

export async function withTransportSession<T>(
  transport: FamilySearchTransport,
  fn: () => Promise<T>
): Promise<T> {
  return transport.withSession ? await transport.withSession(fn) : await fn();
}

export function isFatalDossierError(err: unknown): boolean {
  return err instanceof FamilySearchError && FATAL_DOSSIER_ERROR_CODES.has(err.errorCode);
}

export function resolvePidTargets(
  parsed: ParsedCommandArgs,
  maxTargets: number
): readonly [string, ...string[]] {
  const flagPids = getStringListOption(parsed, 'pid');
  for (const rawFlagPid of flagPids) {
    if (rawFlagPid.trim().length === 0) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Invalid '--pid' value '${rawFlagPid}'. Expected a FamilySearch PID (for example, KWC1-234) or Tree person URL.`,
        { exitCode: 2 }
      );
    }
  }

  const rawTargets = [...parsed.positionals, ...flagPids];
  const [firstRaw, ...restRaw] = rawTargets;
  if (firstRaw === undefined) {
    throw new CliValidationError(
      'Missing required FamilySearch PID (expected at least 1 positional <PID> or --pid <PID>, got 0).'
    );
  }
  if (rawTargets.length > maxTargets) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      maxTargets === 1
        ? `Too many FamilySearch PIDs (${rawTargets.length}). Pass a single positional <PID> or one '--pid <PID>'.`
        : `Too many PIDs (${rawTargets.length}). Maximum batch size is ${maxTargets}.`,
      { exitCode: 2 }
    );
  }

  return [validatePid(firstRaw), ...restRaw.map((raw) => validatePid(raw))];
}
