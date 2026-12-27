import { CliValidationError } from '../../../../errors.js';
import {
  getBooleanOption,
  getStringListOption,
  getStringOption,
  type ParsedCommandArgs,
} from '../../runtime/args.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import { createBrowserTransport } from './browserTransport.js';
import { validatePid } from './identifiers.js';
import { createOAuthTransport } from './oauthTransport.js';
import { parseYearOrRange } from './searchQuery.js';
import {
  INTERACTIVE_LOGIN_ACTION,
  isOAuthSessionExpired,
  loadSession,
  redactFamilySearchSecrets,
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

export interface FamilySearchRuntimeOptions {
  readonly mode: FamilySearchResolveMode;
  readonly cdpUrl: string | undefined;
  readonly asJson: boolean;
}

export function readFamilySearchRuntimeOptions(parsed: ParsedCommandArgs): FamilySearchRuntimeOptions {
  return {
    mode: (getStringOption(parsed, 'mode') ?? 'auto') as FamilySearchResolveMode,
    cdpUrl: getStringOption(parsed, 'cdpUrl'),
    asJson: getBooleanOption(parsed, 'asJson'),
  };
}

export interface ResolveAuthenticatedTransportFromArgsOptions {
  readonly parsed: ParsedCommandArgs;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
  readonly trackSecret: (secret: string | undefined) => void;
  readonly cdpUrlOverride?: string | undefined;
}

export interface ResolvedFamilySearchTransport extends FamilySearchRuntimeOptions {
  readonly transport: FamilySearchTransport;
}

export function resolveAuthenticatedTransportFromArgs(
  options: ResolveAuthenticatedTransportFromArgsOptions
): ResolvedFamilySearchTransport {
  const runtimeOptions = readFamilySearchRuntimeOptions(options.parsed);
  const transport = resolveAuthenticatedTransport({
    requestedMode: runtimeOptions.mode,
    cdpUrl: options.cdpUrlOverride ?? runtimeOptions.cdpUrl,
    ctx: options.ctx,
    overrides: options.overrides,
    trackSecret: options.trackSecret,
  });
  return {
    ...runtimeOptions,
    transport,
  };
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

export type FamilySearchBatchErrorCode = FamilySearchErrorCode | 'UNKNOWN_ERROR';

export interface FamilySearchBatchFailure {
  readonly errorCode: FamilySearchBatchErrorCode;
  readonly message: string;
}

export interface FamilySearchBatchEnvelope<TItem> {
  readonly ok: boolean;
  readonly batch: true;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly TItem[];
}

export interface RunFamilySearchBatchOptions<
  TTarget,
  TResult,
  TSuccessItem extends { readonly target: string; readonly ok: true; readonly result: TResult },
  TFailureItem extends {
    readonly target: string;
    readonly ok: false;
    readonly error_code: FamilySearchBatchErrorCode;
    readonly message: string;
  },
> {
  readonly transport: FamilySearchTransport;
  readonly ctx: RecordCommandContext;
  readonly targets: readonly TTarget[];
  readonly continueOnError: boolean;
  readonly asJson: boolean;
  readonly batchLabel: string;
  readonly getPreparsedFailure?: ((target: TTarget) => FamilySearchBatchFailure | undefined) | undefined;
  readonly fetchItem: (target: TTarget) => Promise<TResult>;
  readonly buildSuccessItem: (target: TTarget, result: TResult) => TSuccessItem;
  readonly buildFailureItem: (target: TTarget, failure: FamilySearchBatchFailure) => TFailureItem;
  readonly formatSuccessLines: (result: TResult) => readonly string[];
  readonly formatFailureLine: (item: TFailureItem) => string;
}

export async function runFamilySearchBatch<
  TTarget,
  TResult,
  TSuccessItem extends { readonly target: string; readonly ok: true; readonly result: TResult },
  TFailureItem extends {
    readonly target: string;
    readonly ok: false;
    readonly error_code: FamilySearchBatchErrorCode;
    readonly message: string;
  },
>(
  options: RunFamilySearchBatchOptions<TTarget, TResult, TSuccessItem, TFailureItem>
): Promise<RecordCommandOutcome> {
  const {
    transport,
    ctx,
    targets,
    continueOnError,
    asJson,
    batchLabel,
    getPreparsedFailure,
    fetchItem,
    buildSuccessItem,
    buildFailureItem,
    formatSuccessLines,
    formatFailureLine,
  } = options;

  const batchItems: (TSuccessItem | TFailureItem)[] = [];
  let succeeded = 0;
  let failed = 0;

  await withTransportSession(transport, async () => {
    for (const target of targets) {
      const preparsedFailure = getPreparsedFailure?.(target);
      if (preparsedFailure) {
        batchItems.push(buildFailureItem(target, preparsedFailure));
        failed += 1;
        continue;
      }
      try {
        const result = await fetchItem(target);
        batchItems.push(buildSuccessItem(target, result));
        succeeded += 1;
      } catch (err: unknown) {
        if (!continueOnError || isFatalBatchError(err)) {
          throw err;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        batchItems.push(
          buildFailureItem(target, {
            errorCode: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
            message: redactFamilySearchSecrets(rawMessage),
          })
        );
        failed += 1;
      }
    }
  });

  const batchResult: FamilySearchBatchEnvelope<TSuccessItem | TFailureItem> = {
    ok: succeeded > 0,
    batch: true,
    requested: targets.length,
    succeeded,
    failed,
    results: batchItems,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `${batchLabel}: ${succeeded}/${batchResult.requested} succeeded (${failed} failed)`,
  ];
  for (const item of batchItems) {
    if (item.ok) {
      lines.push('', ...formatSuccessLines(item.result));
    } else {
      lines.push('', formatFailureLine(item));
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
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
