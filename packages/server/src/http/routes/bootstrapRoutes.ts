import type { KinloomSiteConfig } from '@kinloom/core';
import type { AuthService } from '../../services/authService.js';
import type { PronunciationService } from '../../services/pronunciationService.js';
import { type HttpRouteHandler, jsonResponse } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';
import type { AuthRouteHandlerDeps } from './authRoutes.js';
import { buildUnauthenticatedPrivateShellConfig } from './wikiRoutes.js';

export interface BootstrapRouteHandlerDeps {
  readonly authService: AuthService;
  readonly pronunciationService: PronunciationService;
  readonly siteConfig: KinloomSiteConfig;
  readonly enabledServerPluginIds?: readonly string[];
  readonly mode?: 'private' | 'public';
  readonly resolveMcpCapability?: AuthRouteHandlerDeps['resolveMcpCapability'];
}

export function createBootstrapRouteHandler(deps: BootstrapRouteHandlerDeps): HttpRouteHandler {
  const {
    authService,
    pronunciationService,
    siteConfig,
    enabledServerPluginIds = [],
    mode = 'private',
    resolveMcpCapability,
  } = deps;

  return async (ctx) => {
    const { url, pathname, method, auth, telemetry } = ctx;

    if (method !== 'GET' || pathname !== '/api/bootstrap') {
      return null;
    }

    const isAuthenticated = auth.principal.kind !== 'anonymous';
    const sessionInfo = authService.getSessionInfo(auth.principal);

    if (mode !== 'public' && !isAuthenticated) {
      return jsonResponse(
        {
          siteConfig: buildUnauthenticatedPrivateShellConfig(siteConfig),
          mode,
          authenticated: false,
          enabledServerPlugins: [...enabledServerPluginIds],
          session: sessionInfo.session,
          capabilities: sessionInfo.capabilities,
          authProviders: sessionInfo.authProviders,
        },
        200,
        {
          'cache-control': 'private, no-store',
          vary: 'Cookie, Authorization',
        }
      );
    }

    const [mcpCapResult, pronunciationsResult, onboardingResult] = await Promise.allSettled([
      resolveMcpCapability && sessionInfo.capabilities.hasMcp === undefined
        ? Promise.resolve().then(() => resolveMcpCapability(url.origin))
        : Promise.resolve(undefined),
      timeSpan(telemetry, 'd1', () => pronunciationService.loadMergedPronunciations()),
      auth.principal.kind === 'user'
        ? Promise.resolve().then(() => authService.getOnboardingSession(auth.principal))
        : Promise.resolve(undefined),
    ]);

    const mcpCap = mcpCapResult.status === 'fulfilled' ? mcpCapResult.value : undefined;
    const pronunciations =
      pronunciationsResult.status === 'fulfilled' ? pronunciationsResult.value : undefined;
    const onboarding = onboardingResult.status === 'fulfilled' ? onboardingResult.value : undefined;

    if (mcpCap !== undefined) {
      sessionInfo.capabilities.hasMcp = mcpCap.hasMcp;
      if (mcpCap.hasMcp && mcpCap.mcpEndpointUrl) {
        sessionInfo.capabilities.mcpEndpointUrl = mcpCap.mcpEndpointUrl;
      }
      if (mcpCap.hasMcp && mcpCap.mcpAuthMode) {
        sessionInfo.capabilities.mcpAuthMode = mcpCap.mcpAuthMode;
      }
    }

    const cacheControl = mode === 'public' && !isAuthenticated ? 'no-store' : 'private, no-store';

    return jsonResponse(
      {
        siteConfig,
        mode,
        authenticated: isAuthenticated,
        enabledServerPlugins: [...enabledServerPluginIds],
        session: sessionInfo.session,
        capabilities: sessionInfo.capabilities,
        authProviders: sessionInfo.authProviders,
        ...(pronunciations !== undefined ? { pronunciations } : {}),
        ...(onboarding !== undefined ? { onboarding } : {}),
      },
      200,
      {
        'cache-control': cacheControl,
        vary: 'Cookie, Authorization',
      }
    );
  };
}
