import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
} from '../../runtime/args.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  inspectBridgeStatus,
  readBridgeMetadata,
  resolveBridgeIdleTimeoutMs,
  startFamilySearchBridgeServer,
  stopRunningBridge,
} from './bridge.js';
import { runBrowserLogin } from './browserTransport.js';
import { formatStoredCdpTarget, parseCdpTarget, resolveCdpEndpoint } from './cdpDiscovery.js';
import {
  BRIDGE_OPTIONS,
  BRIDGE_SPEC,
  DISCONNECT_OPTIONS,
  DISCONNECT_SPEC,
  LOGIN_OPTIONS,
  LOGIN_SPEC,
  LOGOUT_OPTIONS,
  LOGOUT_SPEC,
  parseFamilySearchArgs,
  STATUS_OPTIONS,
  STATUS_SPEC,
} from './commandArgs.js';
import { resolveAuthenticatedTransport } from './commandRuntime.js';
import { runOAuthLogin } from './oauth.js';
import { defaultHeadedBrowserFactory } from './playwrightLifecycle.js';
import {
  assertInteractiveHuman,
  clearSession,
  isOAuthSessionExpired,
  loadSession,
  resolveFamilySearchEnv,
  resolveSessionPath,
} from './session.js';
import type {
  FamilySearchAuthMode,
  FamilySearchOverrides,
  FamilySearchResolveMode,
  FsBridgeStatus,
} from './types.js';

export async function runLoginSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, LOGIN_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch login [--mode oauth|browser] [--env production|beta|integration] [--client-id ID] [--redirect-uri URL] [--port N] [--cdp-url URL|auto] [--timeout-ms N] [--json]',
          summary: 'Sign in interactively with a live human in a visible browser.',
          options: LOGIN_OPTIONS,
        })
      ),
    };
  }

  const explicitMode = getStringOption(parsed, 'mode') as FamilySearchAuthMode | undefined;
  const clientId = getStringOption(parsed, 'clientId');
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const redirectUri = getStringOption(parsed, 'redirectUri');
  const port = getNumberOption(parsed, 'port');
  const timeoutMs = getNumberOption(parsed, 'timeoutMs') as number;
  const asJson = getBooleanOption(parsed, 'asJson');
  const env = resolveFamilySearchEnv(getStringOption(parsed, 'env'), ctx.env);

  const hasClientId = Boolean(clientId?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CLIENT_ID']?.trim());
  const hasCdpUrl = Boolean(cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim());
  const mode: FamilySearchAuthMode =
    explicitMode ?? (hasClientId && !hasCdpUrl ? 'oauth' : hasCdpUrl ? 'browser' : 'oauth');

  if (!(mode === 'oauth' && overrides?.oauthCallbackHook)) {
    assertInteractiveHuman(
      ctx.env,
      'Cannot run `kinloom familysearch login` in a non-interactive environment.',
      overrides?.isInteractive
    );
  }

  if (mode === 'oauth') {
    const { session, sessionPath } = await runOAuthLogin({
      env,
      clientId,
      redirectUri,
      port,
      timeoutMs,
      ctx,
      overrides,
      trackSecret,
    });
    const payload = {
      ok: true,
      mode: 'oauth',
      env: session.env,
      obtained_at: session.obtained_at,
      expires_at: session.expires_at ?? null,
      user: session.user ?? null,
      session_path: sessionPath,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch OAuth login succeeded (${session.env}). Session saved to ${sessionPath} (mode 0600).`
      ),
    };
  }

  const { session, sessionPath } = await runBrowserLogin({
    env,
    cdpUrl,
    timeoutMs,
    ctx,
    overrides,
  });
  const payload = {
    ok: true,
    mode: 'browser',
    env: session.env,
    authenticated_at: session.authenticated_at,
    cdp_url: session.cdp_url ?? null,
    user: session.user ?? null,
    session_path: sessionPath,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      `FamilySearch browser login succeeded (${session.env}). Session saved to ${sessionPath} (mode 0600).`
    ),
  };
}

export async function runStatusSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, STATUS_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch status [--mode auto|oauth|browser] [--cdp-url URL|auto] [--verify] [--json]',
          summary: 'Inspect saved FamilySearch session metadata without printing tokens or secrets.',
          options: STATUS_OPTIONS,
        })
      ),
    };
  }

  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const verify = getBooleanOption(parsed, 'verify');
  const asJson = getBooleanOption(parsed, 'asJson');
  const sessionPath = resolveSessionPath(ctx.env);
  const envToken = ctx.env['KINLOOM_FAMILYSEARCH_ACCESS_TOKEN']?.trim();
  const effectiveCdpUrl = cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const stored = loadSession(ctx.env);

  if (envToken) {
    trackSecret(envToken);
  }
  if (stored?.mode === 'oauth') {
    trackSecret(stored.access_token);
    trackSecret(stored.refresh_token);
    trackSecret(stored.client_id);
  }

  const formatBridgeSuffix = (bridge: FsBridgeStatus): string =>
    bridge.active
      ? `\nCDP bridge: active (pid ${bridge.pid}, target: ${bridge.cdp_target}, expires: ${bridge.expires_at})`
      : '';

  if (verify) {
    const preBridge = await inspectBridgeStatus(ctx.env);
    const verifyCdpUrl =
      cdpUrl?.trim() ||
      (!effectiveCdpUrl &&
      preBridge.active &&
      ((mode === 'browser' && stored?.mode !== 'browser') || (mode === 'auto' && !stored && !envToken))
        ? preBridge.cdp_target
        : undefined);
    const transport = resolveAuthenticatedTransport({
      requestedMode: mode,
      cdpUrl: verifyCdpUrl ?? cdpUrl,
      ctx,
      overrides,
      trackSecret,
    });
    const verified = await transport.verifyStatus();
    const bridge = await inspectBridgeStatus(ctx.env);
    const payload = {
      ok: true,
      authenticated: verified.authenticated,
      verified: verified.verified,
      mode: transport.mode,
      env: transport.env,
      user: verified.user ?? null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    const userLabel = verified.user?.contact_name ?? verified.user?.id ?? 'authenticated user';
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch session verified (${transport.mode}, ${transport.env}): ${userLabel}${formatBridgeSuffix(bridge)}`
      ),
    };
  }

  const bridge = await inspectBridgeStatus(ctx.env);
  const bridgeEnv = readBridgeMetadata(ctx.env)?.env ?? resolveFamilySearchEnv(undefined, ctx.env);

  const emitUnverifiedCdpStatus = (
    rawCdp: string,
    resolvedEnv: ReturnType<typeof resolveFamilySearchEnv>
  ) => {
    const normalizedCdp = formatStoredCdpTarget(parseCdpTarget(rawCdp));
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'cdp',
      mode: 'browser',
      env: resolvedEnv,
      cdp_url: normalizedCdp,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via Chrome CDP (browser, ${resolvedEnv}, cdp: ${normalizedCdp}). Run with --verify to confirm sign-in.${formatBridgeSuffix(bridge)}`
      ),
    };
  };

  const emitUnverifiedBridgeStatus = (activeBridge: Extract<FsBridgeStatus, { readonly active: true }>) => {
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'browser_bridge',
      mode: 'browser',
      env: bridgeEnv,
      cdp_url: activeBridge.cdp_target,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge: activeBridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via warm CDP bridge (browser, ${bridgeEnv}, cdp: ${activeBridge.cdp_target}). Run with --verify to confirm sign-in.${formatBridgeSuffix(activeBridge)}`
      ),
    };
  };

  const emitNotSignedInStatus = () => {
    const payload = {
      ok: true,
      authenticated: false,
      verified: false,
      source: 'none',
      mode: null,
      env: resolveFamilySearchEnv(undefined, ctx.env),
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: not signed in. Run \`kinloom familysearch login\` in an interactive terminal.${formatBridgeSuffix(bridge)}`
      ),
    };
  };

  if (cdpUrl?.trim() && (mode === 'auto' || mode === 'browser')) {
    return emitUnverifiedCdpStatus(cdpUrl, stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env));
  }

  if (envToken && (mode === 'auto' || mode === 'oauth')) {
    const env = resolveFamilySearchEnv(undefined, ctx.env);
    const payload = {
      ok: true,
      authenticated: true,
      verified: false,
      source: 'env',
      mode: 'oauth',
      env,
      expired: false,
      user: null,
      session_path: sessionPath,
      bridge,
    };
    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
    }
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch status: active via environment token (oauth, ${env})${formatBridgeSuffix(bridge)}`
      ),
    };
  }

  if (mode === 'browser' && stored?.mode !== 'browser') {
    if (effectiveCdpUrl) {
      return emitUnverifiedCdpStatus(
        effectiveCdpUrl,
        stored?.env ?? resolveFamilySearchEnv(undefined, ctx.env)
      );
    }
    if (bridge.active) {
      return emitUnverifiedBridgeStatus(bridge);
    }
    return emitNotSignedInStatus();
  }

  if (mode === 'oauth' && stored?.mode !== 'oauth') {
    return emitNotSignedInStatus();
  }

  if (!stored) {
    if (effectiveCdpUrl) {
      return emitUnverifiedCdpStatus(effectiveCdpUrl, resolveFamilySearchEnv(undefined, ctx.env));
    }
    if (bridge.active) {
      return emitUnverifiedBridgeStatus(bridge);
    }
    return emitNotSignedInStatus();
  }

  const expired = stored.mode === 'oauth' ? isOAuthSessionExpired(stored, ctx.nowMs()) : false;
  const payload = {
    ok: true,
    authenticated: !expired,
    verified: false,
    source: 'session_file',
    mode: stored.mode,
    env: stored.env,
    expired,
    expires_at: stored.mode === 'oauth' ? (stored.expires_at ?? null) : null,
    user: stored.user ?? null,
    session_path: sessionPath,
    bridge,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  const stateLabel = expired ? 'expired' : 'active';
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      `FamilySearch status: ${stateLabel} (${stored.mode}, ${stored.env}, file: ${sessionPath})${formatBridgeSuffix(bridge)}`
    ),
  };
}

export async function runLogoutSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, LOGOUT_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch logout [--all] [--json]',
          summary: 'Clear stored FamilySearch session data.',
          options: LOGOUT_OPTIONS,
        })
      ),
    };
  }

  const removeProfile = getBooleanOption(parsed, 'all');
  const asJson = getBooleanOption(parsed, 'asJson');
  const bridgeStop = await stopRunningBridge(ctx.env);
  const cleared = clearSession(ctx.env, { removeProfile });
  const payload = {
    ok: true,
    removed_session: cleared.removedSession,
    removed_profile: cleared.removedProfile,
    disconnected_bridge: bridgeStop.stopped,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  const bridgeNote = bridgeStop.stopped ? ' Stopped active CDP bridge.' : '';
  return {
    exitCode: 0,
    bytesOut: emitStdout(
      ctx.io,
      cleared.removedSession || cleared.removedProfile || bridgeStop.stopped
        ? `FamilySearch local session cleared (session=${cleared.removedSession}, profile=${cleared.removedProfile}).${bridgeNote}`
        : 'No local FamilySearch session was present.'
    ),
  };
}

export async function runDisconnectSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DISCONNECT_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch disconnect [--json]',
          summary: 'Stop the local FamilySearch CDP bridge daemon without removing session.json.',
          options: DISCONNECT_OPTIONS,
        })
      ),
    };
  }

  const asJson = getBooleanOption(parsed, 'asJson');
  const result = await stopRunningBridge(ctx.env);
  const payload = {
    ok: true,
    disconnected: result.stopped,
    had_active_bridge: result.hadActiveBridge,
    cleaned_stale: result.cleanedStale,
    pid: result.pid,
  };
  if (asJson) {
    return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, payload) };
  }
  if (result.stopped) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `FamilySearch CDP bridge disconnected (pid ${String(result.pid ?? 'unknown')}). Local session.json was preserved.`
      ),
    };
  }
  if (result.cleanedStale) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        'Removed stale FamilySearch CDP bridge files. Local session.json was preserved.'
      ),
    };
  }
  return {
    exitCode: 0,
    bytesOut: emitStdout(ctx.io, 'No active FamilySearch CDP bridge was running.'),
  };
}

export async function runBridgeSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, BRIDGE_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage: 'kinloom familysearch _bridge --cdp-url URL|auto [--env ENV] [--idle-ms MS]',
          summary: 'Internal foreground CDP bridge daemon for FamilySearch CLI calls.',
          options: BRIDGE_OPTIONS,
        })
      ),
    };
  }

  const env = resolveFamilySearchEnv(getStringOption(parsed, 'env'), ctx.env);
  const rawCdpUrl =
    getStringOption(parsed, 'cdpUrl')?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim();
  if (!rawCdpUrl) {
    throw new CliValidationError('Missing required --cdp-url for FamilySearch CDP bridge daemon.');
  }
  const cdpTarget = formatStoredCdpTarget(parseCdpTarget(rawCdpUrl));
  const resolvedCdpUrl = resolveCdpEndpoint(cdpTarget, { env: ctx.env });
  const explicitIdleMs = getNumberOption(parsed, 'idleMs');
  const idleTimeoutMs = resolveBridgeIdleTimeoutMs(ctx.env, explicitIdleMs);

  const server = await startFamilySearchBridgeServer({
    env: ctx.env,
    familySearchEnv: env,
    cdpTarget,
    resolvedCdpUrl,
    browserFactory: overrides?.browserFactory ?? defaultHeadedBrowserFactory,
    idleTimeoutMs,
    registerSignalHandlers: true,
    nowMs: ctx.nowMs,
  });

  await server.closed;
  return { exitCode: 0, bytesOut: 0 };
}
