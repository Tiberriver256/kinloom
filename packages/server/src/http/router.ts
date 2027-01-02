import type { CallerPrincipal, KinloomSiteConfig } from '@kinloom/core';
import { InMemoryDiscussionStore } from '../adapters/inMemory/discussionStore.js';
import { KinloomHttpError } from '../errors.js';
import { AdminDocsService } from '../services/adminDocsService.js';
import { AdminService } from '../services/adminService.js';
import { AuthService } from '../services/authService.js';
import { BundleReadService } from '../services/bundleReadService.js';
import { CalendarService } from '../services/calendarService.js';
import { ChangelogService } from '../services/changelogService.js';
import { DiscussionService } from '../services/discussionService.js';
import { MediaService } from '../services/mediaService.js';
import { PluginSettingsService } from '../services/pluginSettingsService.js';
import { PodcastService } from '../services/podcastService.js';
import { PronunciationService } from '../services/pronunciationService.js';
import { SiteUpdateService } from '../services/siteUpdateService.js';
import {
  type KinloomServerDiagnosticsConfig,
  SystemDiagnosticsService,
} from '../services/systemDiagnosticsService.js';
import { TalkService } from '../services/talkService.js';
import { WikiWriteService } from '../services/wikiWriteService.js';
import { KINLOOM_SERVER_VERSION } from '../version.js';
import { requireMinRole, resolveCallerPrincipal } from './authMiddleware.js';
import { compilePluginDocumentContributions } from './documentContributions.js';
import type { HttpRequestContext, HttpRouteHandler } from './httpPrimitives.js';
import { resolveInvitePreviewDestination } from './invitePreviewDestination.js';
import type { PublicPodcastSeoEpisodeCacheStore } from './ogHeadRewrite.js';
import {
  type KinloomServerPlugin,
  type KinloomServerPorts,
  type ServerRequestTelemetryTracker,
  timeSpan,
} from './pluginLifecycle.js';
import {
  type CompiledPluginRoute,
  createMcpCapabilityResolver,
  createPluginRouteDispatcher,
  validateAndCompilePluginRoutes,
} from './pluginRouting.js';
import { RecentErrorRingBuffer } from './recentErrorBuffer.js';
import { createServerFetchHandler, type KinloomServerFetchOptions } from './requestLifecycle.js';
import { createAdminRouteHandler } from './routes/adminRoutes.js';
import { createAuthRouteHandler } from './routes/authRoutes.js';
import { createBootstrapRouteHandler } from './routes/bootstrapRoutes.js';
import { createCalendarRouteHandler } from './routes/calendarRoutes.js';
import { createDiscussionRouteHandler } from './routes/discussionRoutes.js';
import { createInviteRouteHandler } from './routes/inviteRoutes.js';
import { createMediaAndTalkRouteHandler } from './routes/mediaAndTalkRoutes.js';
import {
  createDynamicOgRouteHandler,
  createOgPreviewKeyRouteHandler,
  createOgPreviewRouteHandler,
  createPublicSiteOgRouteHandler,
} from './routes/ogRoutes.js';
import { createPodcastRouteHandler } from './routes/podcastRoutes.js';
import { createPrivacyRouteHandler } from './routes/privacyRoutes.js';
import { createPronunciationRouteHandler } from './routes/pronunciationRoutes.js';
import { createPublicPwaRouteHandler } from './routes/pwaRoutes.js';
import { createPublicSeoRouteHandler } from './routes/seoRoutes.js';
import { createWikiRouteHandler } from './routes/wikiRoutes.js';
import { isSecureRequestUrl } from './session.js';

export {
  type AuthBrowserProvider,
  buildAuthErrorRedirectUrl,
  isBrowserNavigation,
  mapAuthErrorToBrowserCode,
} from './httpPrimitives.js';
export {
  type CompiledPluginRoute,
  RESERVED_SERVER_ROUTE_PREFIXES,
  validateAndCompilePluginRoutes,
} from './pluginRouting.js';
export type { KinloomServerFetchOptions } from './requestLifecycle.js';

export interface KinloomServerConfig {
  siteConfig: KinloomSiteConfig;
  ports: KinloomServerPorts;
  sessionSecret: string;
  previousSessionSecret?: string | undefined;
  mode?: 'private' | 'public';
  hasReadings?: boolean;
  hasMediaChecklist?: boolean;
  hasMcp?: boolean;
  mcpEndpointUrl?: string;
  bootstrapAdminEmail?: string;
  sessionTtlSeconds?: number;
  oauthCookieTtlSeconds?: number;
  magicLinkTtlMinutes?: number;
  onPluginError?: (pluginId: string, error: unknown) => void;
  compiledPluginRoutes?: readonly CompiledPluginRoute[];
  diagnostics?: KinloomServerDiagnosticsConfig;
  podcastSeoEpisodeCacheStore?: PublicPodcastSeoEpisodeCacheStore | undefined;
}

export interface KinloomServer {
  fetch(request: Request, options?: KinloomServerFetchOptions): Promise<Response>;
}

const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_OAUTH_COOKIE_TTL_SECONDS = 10 * 60;

const compiledPluginDocumentContributionsCache = new WeakMap<
  readonly KinloomServerPlugin[],
  ReturnType<typeof compilePluginDocumentContributions>
>();

/**
 * Portable Web-Standard Fetch server implementing all Kinloom HTTP API endpoints,
 * session/CSRF/RBAC middleware, plugin routes, and optional static SPA asset fallback.
 */
export function createKinloomServer(config: KinloomServerConfig): KinloomServer {
  if (!config.sessionSecret || config.sessionSecret.length < 16) {
    throw new RangeError('sessionSecret must be at least 16 characters.');
  }

  const mode = config.mode ?? 'private';
  const sessionTtlSeconds = config.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const oauthCookieTtlSeconds = config.oauthCookieTtlSeconds ?? DEFAULT_OAUTH_COOKIE_TTL_SECONDS;
  const plugins = config.ports.plugins ?? [];
  const pluginRoutes = config.compiledPluginRoutes ?? validateAndCompilePluginRoutes(plugins);
  let documentContributions = compiledPluginDocumentContributionsCache.get(plugins);
  if (documentContributions === undefined) {
    documentContributions = compilePluginDocumentContributions(plugins);
    compiledPluginDocumentContributionsCache.set(plugins, documentContributions);
  }
  const enabledServerPluginIds = plugins.map((plugin) => plugin.id);

  const authService = new AuthService({
    repository: config.ports.repository,
    emailSender: config.ports.emailSender,
    authProvider: config.ports.authProvider,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    mode,
    hasReadings: config.hasReadings,
    hasMediaChecklist: config.hasMediaChecklist,
    hasMcp: config.hasMcp,
    mcpEndpointUrl: config.mcpEndpointUrl,
    bootstrapAdminEmail: config.bootstrapAdminEmail,
    magicLinkTtlMinutes: config.magicLinkTtlMinutes,
    userOnboardingStore: config.ports.userOnboardingStore,
  });

  const wikiWriteService = new WikiWriteService({
    repository: config.ports.repository,
    bundleCache: config.ports.bundleCache,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    mediaStore: config.ports.mediaStore,
    pronunciationGenerator: config.ports.pronunciationGenerator,
    pronunciationEnv: config.ports.pronunciationEnv,
    pluginSettingsStore: config.ports.pluginSettingsStore,
    plugins,
    onPluginError: config.onPluginError,
  });

  const bundleReadService = new BundleReadService({
    repository: config.ports.repository,
    bundleCache: config.ports.bundleCache,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    mode,
  });

  const calendarService = new CalendarService({
    repository: config.ports.repository,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    sessionSecret: config.sessionSecret,
    previousSessionSecret: config.previousSessionSecret,
    mode,
  });

  const mediaService = new MediaService({
    repository: config.ports.repository,
    mediaStore: config.ports.mediaStore,
    wikiWriteService,
    siteConfig: config.siteConfig,
    mode,
  });

  const podcastService = new PodcastService({
    repository: config.ports.repository,
    mediaService,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    sessionSecret: config.sessionSecret,
    previousSessionSecret: config.previousSessionSecret,
    mode,
    assetHandler: config.ports.assetHandler,
    ogImageRasterizer: config.ports.ogImageRasterizer,
    ogImageCache: config.ports.ogImageCache,
  });

  const talkService = new TalkService({
    repository: config.ports.repository,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
  });

  const discussionService = new DiscussionService({
    repository: config.ports.repository,
    discussionStore: config.ports.discussionStore ?? new InMemoryDiscussionStore(),
    emailSender: config.ports.emailSender,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    sessionSecret: config.sessionSecret,
    previousSessionSecret: config.previousSessionSecret,
    mode,
  });

  const resolveInviteDestination = (nextPath: string, origin?: string) =>
    resolveInvitePreviewDestination({
      nextPath,
      origin,
      repository: config.ports.repository,
      clock: config.ports.clock,
      siteConfig: config.siteConfig,
      plugins,
      ports: config.ports,
      assetHandler: config.ports.assetHandler,
    });

  const adminService = new AdminService({
    repository: config.ports.repository,
    clock: config.ports.clock,
    emailSender: config.ports.emailSender,
    siteConfig: config.siteConfig,
    mode,
    sessionSecret: config.sessionSecret,
    resolveInviteDestination,
    plugins,
    pluginDatabaseFactory: config.ports.pluginDatabaseFactory,
    onPluginError: config.onPluginError,
  });

  const recentErrors =
    config.diagnostics?.recentErrorBuffer ??
    new RecentErrorRingBuffer(config.diagnostics?.recentErrorsCapacity);

  const systemDiagnosticsService = new SystemDiagnosticsService({
    siteConfig: config.siteConfig,
    mode,
    ports: config.ports,
    plugins,
    recentErrors,
    diagnosticsConfig: config.diagnostics,
    onPluginError: config.onPluginError,
  });

  const pluginSettingsService = new PluginSettingsService({
    siteConfig: config.siteConfig,
    mode,
    ports: config.ports,
    plugins,
    store: config.ports.pluginSettingsStore,
    onPluginError: config.onPluginError,
  });

  const pronunciationService = new PronunciationService({
    repository: config.ports.repository,
    mediaStore: config.ports.mediaStore,
    clock: config.ports.clock,
    siteConfig: config.siteConfig,
    pronunciationGenerator: config.ports.pronunciationGenerator,
    pronunciationEnv: config.ports.pronunciationEnv,
    pronunciationLexiconStore: config.ports.pronunciationLexiconStore,
    pluginSettingsStore: config.ports.pluginSettingsStore,
  });

  const handlePublicSeo = createPublicSeoRouteHandler({
    siteConfig: config.siteConfig,
    ports: config.ports,
    mode,
    plugins,
    enabledServerPluginIds,
    onPluginError: config.onPluginError,
  });

  const handlePublicPrivacy = createPrivacyRouteHandler({
    siteConfig: config.siteConfig,
    mode,
    privacyDisclosures: documentContributions?.privacyDisclosures,
  });

  const ogBaseDeps = {
    siteConfig: config.siteConfig,
    entityStore: config.ports.repository,
    clock: config.ports.clock,
    mode,
    mediaStore: config.ports.mediaStore,
    assetHandler: config.ports.assetHandler,
    ogImageRasterizer: config.ports.ogImageRasterizer,
    ogImageCache: config.ports.ogImageCache,
  };

  const handlePublicSiteOg = createPublicSiteOgRouteHandler(ogBaseDeps);

  const handlePublicPwaAsset = createPublicPwaRouteHandler({
    siteConfig: config.siteConfig,
    assetHandler: config.ports.assetHandler,
    ogImageRasterizer: config.ports.ogImageRasterizer,
    ogImageCache: config.ports.ogImageCache,
  });

  const resolveMcpCapability = createMcpCapabilityResolver({
    plugins,
    siteConfig: config.siteConfig,
    ports: config.ports,
    mode,
  });

  const handlePluginRoute = createPluginRouteDispatcher({
    pluginRoutes,
    siteConfig: config.siteConfig,
    ports: config.ports,
    mode,
    sessionSecret: config.sessionSecret,
  });

  const routeHandlers: readonly HttpRouteHandler[] = [
    createDynamicOgRouteHandler({
      ...ogBaseDeps,
      plugins,
      ports: config.ports,
      sessionSecret: config.sessionSecret,
      previousSessionSecret: config.previousSessionSecret,
    }),
    createOgPreviewKeyRouteHandler({
      ...ogBaseDeps,
      sessionSecret: config.sessionSecret,
      plugins,
      ports: config.ports,
    }),
    createOgPreviewRouteHandler({
      ...ogBaseDeps,
      sessionSecret: config.sessionSecret,
      previousSessionSecret: config.previousSessionSecret,
      plugins,
      ports: config.ports,
    }),
    createBootstrapRouteHandler({
      authService,
      pronunciationService,
      siteConfig: config.siteConfig,
      enabledServerPluginIds,
      mode,
      resolveMcpCapability,
    }),
    createAuthRouteHandler({
      authService,
      clock: config.ports.clock,
      sessionSecret: config.sessionSecret,
      sessionTtlSeconds,
      oauthCookieTtlSeconds,
      magicLinkTtlMinutes: config.magicLinkTtlMinutes,
      siteTitle: config.siteConfig.site.title,
      resolveInviteDestination,
      resolveMcpCapability,
      assetHandler: config.ports.assetHandler,
    }),
    createInviteRouteHandler({ adminService }),
    createCalendarRouteHandler({ calendarService }),
    createPodcastRouteHandler({ podcastService }),
    createWikiRouteHandler({
      bundleReadService,
      wikiWriteService,
      siteConfig: config.siteConfig,
      enabledServerPluginIds,
      serverVersion: config.diagnostics?.workerVersion ?? KINLOOM_SERVER_VERSION,
      mode,
    }),
    createPronunciationRouteHandler({ pronunciationService, mode }),
    createDiscussionRouteHandler({ discussionService, mode }),
    createMediaAndTalkRouteHandler({ mediaService, talkService, mode }),
    createAdminRouteHandler(
      adminService,
      systemDiagnosticsService,
      pluginSettingsService,
      new ChangelogService({ plugins, workerVersion: config.diagnostics?.workerVersion }),
      new AdminDocsService({ plugins }),
      config.ports.siteUpdatePort
        ? new SiteUpdateService(config.ports.siteUpdatePort, config.ports.clock, {
            onUpdateSucceeded: async ({ previousVersion, newVersion }) => {
              for (const plugin of plugins) {
                if (typeof plugin.onPluginVersionUpdated === 'function') {
                  try {
                    await plugin.onPluginVersionUpdated({
                      previousVersion,
                      targetVersion: newVersion,
                      ports: config.ports,
                      siteConfig: config.siteConfig,
                      mode,
                    });
                  } catch {
                    // Best-effort plugin deployment sync.
                  }
                }
              }
            },
          })
        : undefined
    ),
  ];

  async function handleRequest(
    request: Request,
    telemetry?: ServerRequestTelemetryTracker,
    onPrincipalResolved?: (principal: CallerPrincipal) => void,
    waitUntil?: (promise: Promise<unknown>) => void
  ): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const isSecure = isSecureRequestUrl(url);

    const publicSeoResponse = await handlePublicSeo({ request, url, pathname, method });
    if (publicSeoResponse !== null) {
      return publicSeoResponse;
    }

    const publicPrivacyResponse = handlePublicPrivacy({ pathname, method });
    if (publicPrivacyResponse !== null) {
      return publicPrivacyResponse;
    }

    const publicSiteOgResponse = await handlePublicSiteOg({
      pathname,
      origin: url.origin,
      method,
      isSecure,
      waitUntil,
    });
    if (publicSiteOgResponse !== null) {
      return publicSiteOgResponse;
    }

    const publicPwaResponse = await handlePublicPwaAsset({ request, pathname, method, waitUntil });
    if (publicPwaResponse !== null) {
      return publicPwaResponse;
    }

    if (
      config.ports.assetHandler &&
      (method === 'GET' || method === 'HEAD') &&
      (pathname.startsWith('/assets/') ||
        pathname === '/favicon.ico' ||
        pathname === '/favicon.svg' ||
        pathname === '/apple-touch-icon.png')
    ) {
      return config.ports.assetHandler.fetch(request);
    }

    const segments = pathname.split('/').filter(Boolean);

    const skipAuthLookup =
      mode === 'public' &&
      (method === 'GET' || method === 'HEAD') &&
      segments.length >= 2 &&
      (segments[0] === 'media' || segments[0] === 'sources');

    const auth = skipAuthLookup
      ? { principal: { kind: 'anonymous' as const }, authMethod: 'none' as const, inviteToken: null }
      : await resolveCallerPrincipal({
          request,
          url,
          sessionSecret: config.sessionSecret,
          repository: config.ports.repository,
          clock: config.ports.clock,
          telemetry,
        });
    onPrincipalResolved?.(auth.principal);

    const ctx: HttpRequestContext = {
      request,
      url,
      pathname,
      method,
      isSecure,
      segments,
      auth,
      telemetry,
      ...(waitUntil ? { waitUntil } : {}),
    };

    for (const handle of routeHandlers) {
      const response = await handle(ctx);
      if (response !== null) {
        return response;
      }
    }

    const pluginResponse = await handlePluginRoute(ctx);
    if (pluginResponse !== null) {
      return pluginResponse;
    }

    if (
      config.ports.assetHandler &&
      (method === 'GET' || method === 'HEAD') &&
      !pathname.startsWith('/api/') &&
      !pathname.startsWith('/media/') &&
      !pathname.startsWith('/sources/')
    ) {
      if (pathname.startsWith('/data/')) {
        requireMinRole(auth.principal, 'viewer', {
          allowAgentScopes: ['write_batch', 'read_backup'],
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const assetHandler = config.ports.assetHandler;
        const dataResponse = await timeSpan(telemetry, 'bundle', () => assetHandler.fetch(request));
        if (telemetry) {
          if (dataResponse.status === 304) {
            telemetry.setCacheStatus('not_modified');
          } else if (dataResponse.status === 200) {
            telemetry.setCacheStatus('hit');
          }
        }
        return dataResponse;
      }
      return config.ports.assetHandler.fetch(request);
    }

    throw new KinloomHttpError(404, 'NOT_FOUND', `Route ${method} ${pathname} was not found.`);
  }

  return {
    fetch: createServerFetchHandler({
      siteConfig: config.siteConfig,
      ports: config.ports,
      mode,
      sessionSecret: config.sessionSecret,
      previousSessionSecret: config.previousSessionSecret,
      plugins,
      pluginRoutes,
      documentContributions,
      recentErrors,
      authService,
      onPluginError: config.onPluginError,
      podcastSeoEpisodeCacheStore: config.podcastSeoEpisodeCacheStore,
      handleRequest,
    }),
  };
}
