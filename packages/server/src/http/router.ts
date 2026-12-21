import {
  buildSitemapXml,
  type CallerPrincipal,
  collectLivingNames,
  compileLivingNamePattern,
  DEFAULT_PUBLIC_SITEMAP_ROUTES,
  extractCollectionsFromEntityRows,
  fastLocaleCompare,
  isLivingOnlyNarrative,
  isPersonPubliclyIndexable,
  type KinloomServerPluginRoute,
  type KinloomSiteConfig,
  type Narrative,
  type NonKinshipEntityType,
  type RawPerson,
  resolveBrandSpec,
  resolveSeoCanonicalOrigin,
  type SpecialtyStory,
  SpecialtyStorySchema,
  type StoryManifest,
  StoryManifestSchema,
  scrubLivingNames,
  validatePluginDocumentation,
} from '@kinloom/core';
import { InMemoryDiscussionStore } from '../adapters/inMemory/discussionStore.js';
import { matchesIfNoneMatch, sha256Hex } from '../crypto.js';
import { KinloomHttpError, toErrorResponseData } from '../errors.js';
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
import { enforceCsrfOrigin, requireMinRole, resolveCallerPrincipal } from './authMiddleware.js';
import { compilePluginDocumentContributions, finalizeServerResponse } from './documentContributions.js';
import { type HttpRequestContext, type HttpRouteHandler, jsonResponse } from './httpPrimitives.js';
import { resolveInvitePreviewDestination } from './invitePreviewDestination.js';
import { resolveRouteHeadTagsBlock, rewriteHtmlHeadWithOgTags } from './ogHeadRewrite.js';
import {
  createPluginSigningKeyDeriver,
  createRequestTelemetryTracker,
  hasRequestLifecyclePlugins,
  hasSecurityEventPlugins,
  type KinloomServerPlugin,
  type KinloomServerPorts,
  normalizeServerRouteTemplate,
  runPluginLifecycleHook,
  type ServerPluginRouteContext,
  type ServerRequestTelemetryTracker,
  timeSpan,
} from './pluginLifecycle.js';
import { assertValidPluginNamespace, validateRegisteredPluginDatabases } from './pluginMigrations.js';
import { RecentErrorRingBuffer } from './recentErrorBuffer.js';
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
  createPublicSiteOgRouteHandler,
} from './routes/ogRoutes.js';
import { createPodcastRouteHandler } from './routes/podcastRoutes.js';
import { createPrivacyRouteHandler } from './routes/privacyRoutes.js';
import { createPronunciationRouteHandler } from './routes/pronunciationRoutes.js';
import { createPublicPwaRouteHandler } from './routes/pwaRoutes.js';
import { createWikiRouteHandler } from './routes/wikiRoutes.js';
import { applySecurityHeaders } from './securityHeaders.js';
import { isSecureRequestUrl } from './session.js';

export {
  type AuthBrowserProvider,
  buildAuthErrorRedirectUrl,
  isBrowserNavigation,
  mapAuthErrorToBrowserCode,
} from './httpPrimitives.js';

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
}

export interface KinloomServerFetchOptions {
  readonly waitUntil?: (promise: Promise<unknown>) => void;
}

export interface KinloomServer {
  fetch(request: Request, options?: KinloomServerFetchOptions): Promise<Response>;
}

const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_OAUTH_COOKIE_TTL_SECONDS = 10 * 60;

export interface CompiledPluginRoute {
  readonly pluginId: string;
  readonly databaseNamespace?: string;
  readonly method: string;
  readonly normalizedPrefix: string;
  readonly route: KinloomServerPluginRoute;
}

function normalizePluginPathPrefix(raw: string, pluginId: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) {
    throw new RangeError(`Server plugin '${pluginId}' route pathPrefix '${raw}' must start with '/'.`);
  }
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end > 0 ? trimmed.slice(0, end) : '/';
}

function matchesPathPrefix(pathname: string, normalizedPrefix: string): boolean {
  if (normalizedPrefix === '/') {
    return pathname.startsWith('/');
  }
  return pathname === normalizedPrefix || pathname.startsWith(`${normalizedPrefix}/`);
}

function pluginMethodsOverlap(methodA: string, methodB: string): boolean {
  return methodA === '*' || methodB === '*' || methodA === methodB;
}

export const RESERVED_SERVER_ROUTE_PREFIXES: readonly string[] = [
  '/api/health',
  '/api/bootstrap',
  '/api/site-config',
  '/api/bundle',
  '/api/entities',
  '/api/revisions',
  '/api/batches',
  '/api/export',
  '/api/calendar',
  '/api/podcast',
  '/api/auth',
  '/api/media',
  '/api/talk',
  '/api/discussions',
  '/api/research-requests',
  '/api/invites',
  '/api/admin/invites',
  '/api/admin/agent-tokens',
  '/api/admin/users',
  '/api/admin/system',
  '/api/admin/updates',
  '/api/admin/changelogs',
  '/api/admin/docs',
  '/api/admin/plugin-settings',
  '/api/pronunciations',
  '/api/pronunciation',
  '/api/og',
  '/privacy',
  '/og',
  '/robots.txt',
  '/sitemap.xml',
  '/invite',
  '/media',
  '/sources',
  '/data',
];

export function validateAndCompilePluginRoutes(
  plugins: readonly KinloomServerPlugin[]
): readonly CompiledPluginRoute[] {
  const seenPluginIds = new Set<string>();
  const compiledRoutes: CompiledPluginRoute[] = [];

  validateRegisteredPluginDatabases(plugins);

  for (const plugin of plugins) {
    const pluginId = plugin.id.trim();
    if (!pluginId) {
      throw new RangeError('Server plugin id must be a non-empty string.');
    }
    if (seenPluginIds.has(pluginId)) {
      throw new RangeError(`Duplicate server plugin id '${pluginId}'.`);
    }
    seenPluginIds.add(pluginId);

    if (plugin.documentation !== undefined) {
      validatePluginDocumentation(plugin.documentation, `Server plugin '${pluginId}'`);
    }

    const databaseNamespace =
      plugin.databaseNamespace !== undefined
        ? assertValidPluginNamespace(plugin.databaseNamespace)
        : undefined;

    for (const route of plugin.routes ?? []) {
      const method = route.method.trim().toUpperCase();
      if (!method) {
        throw new RangeError(`Server plugin '${pluginId}' route method must be non-empty.`);
      }
      const normalizedPrefix = normalizePluginPathPrefix(route.pathPrefix, pluginId);
      if (route.csrfExempt === true && route.minRole !== 'public') {
        throw new RangeError(
          `Server plugin '${pluginId}' route '${method} ${normalizedPrefix}' sets csrfExempt: true, which is only allowed when minRole is 'public' (got '${route.minRole}').`
        );
      }

      for (const reservedPrefix of RESERVED_SERVER_ROUTE_PREFIXES) {
        if (
          matchesPathPrefix(normalizedPrefix, reservedPrefix) ||
          matchesPathPrefix(reservedPrefix, normalizedPrefix)
        ) {
          throw new RangeError(
            `Server plugin '${pluginId}' route '${method} ${normalizedPrefix}' collides with reserved built-in route prefix '${reservedPrefix}'.`
          );
        }
      }

      for (const existing of compiledRoutes) {
        if (
          pluginMethodsOverlap(existing.method, method) &&
          (matchesPathPrefix(normalizedPrefix, existing.normalizedPrefix) ||
            matchesPathPrefix(existing.normalizedPrefix, normalizedPrefix))
        ) {
          throw new RangeError(
            `Conflicting server plugin route '${method} ${normalizedPrefix}' in plugin '${pluginId}' overlaps with '${existing.method} ${existing.normalizedPrefix}' in plugin '${existing.pluginId}'.`
          );
        }
      }

      compiledRoutes.push({
        pluginId,
        ...(databaseNamespace ? { databaseNamespace } : {}),
        method,
        normalizedPrefix,
        route,
      });
    }
  }

  return compiledRoutes;
}

function matchPluginRoute(
  routes: readonly CompiledPluginRoute[],
  method: string,
  pathname: string
): CompiledPluginRoute | null {
  const upperMethod = method.toUpperCase();
  for (const compiled of routes) {
    if (compiled.method !== '*' && compiled.method !== upperMethod) {
      continue;
    }
    if (matchesPathPrefix(pathname, compiled.normalizedPrefix)) {
      return compiled;
    }
  }
  return null;
}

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
  const documentContributions = compilePluginDocumentContributions(plugins);
  const hasLifecyclePlugins = hasRequestLifecyclePlugins(plugins);
  const hasSecurityPlugins = hasSecurityEventPlugins(plugins);
  const securityPlugins = hasSecurityPlugins
    ? plugins.filter((plugin) => typeof plugin.onSecurityEvent === 'function')
    : [];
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

  const adminService = new AdminService({
    repository: config.ports.repository,
    clock: config.ports.clock,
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

  const handlePublicPrivacy = createPrivacyRouteHandler({
    siteConfig: config.siteConfig,
    mode,
    privacyDisclosures: documentContributions?.privacyDisclosures,
  });

  const handlePublicSiteOg = createPublicSiteOgRouteHandler({
    siteConfig: config.siteConfig,
    entityStore: config.ports.repository,
    clock: config.ports.clock,
    mode,
    mediaStore: config.ports.mediaStore,
    assetHandler: config.ports.assetHandler,
    ogImageRasterizer: config.ports.ogImageRasterizer,
    ogImageCache: config.ports.ogImageCache,
  });

  const handlePublicPwaAsset = createPublicPwaRouteHandler({
    siteConfig: config.siteConfig,
    assetHandler: config.ports.assetHandler,
  });

  const resolveMcpCapability = async (
    origin: string
  ): Promise<{
    hasMcp: boolean;
    mcpEndpointUrl?: string;
    mcpAuthMode?: 'bearer' | 'oauth' | 'public_anonymous';
  }> => {
    const mcpPlugin = plugins.find((pl) => pl.id === 'kinloom-mcp-server');
    if (!mcpPlugin || typeof mcpPlugin.getStatus !== 'function') {
      return { hasMcp: false };
    }
    const status = await mcpPlugin.getStatus({
      siteConfig: config.siteConfig,
      ports: config.ports,
      mode,
    });
    if (status.status === 'active') {
      let mcpAuthMode: 'bearer' | 'oauth' | 'public_anonymous' = 'bearer';
      if (typeof mcpPlugin.getReadonlySettings === 'function') {
        const stored = config.ports.pluginSettingsStore
          ? await config.ports.pluginSettingsStore.getSettings('kinloom-mcp-server')
          : null;
        const ro = await mcpPlugin.getReadonlySettings({
          siteConfig: config.siteConfig,
          ports: config.ports,
          mode,
          values: stored?.values ?? {},
          configuredSecrets: {},
        });
        const rawMode = ro['auth_mode'];
        if (rawMode === 'oauth' || rawMode === 'public_anonymous' || rawMode === 'bearer') {
          mcpAuthMode = rawMode;
        }
      }
      return { hasMcp: true, mcpEndpointUrl: `${origin}/mcp`, mcpAuthMode };
    }
    return { hasMcp: false };
  };

  const routeHandlers: readonly HttpRouteHandler[] = [
    createDynamicOgRouteHandler({
      siteConfig: config.siteConfig,
      entityStore: config.ports.repository,
      clock: config.ports.clock,
      mode,
      mediaStore: config.ports.mediaStore,
      assetHandler: config.ports.assetHandler,
      ogImageRasterizer: config.ports.ogImageRasterizer,
      ogImageCache: config.ports.ogImageCache,
      plugins,
      ports: config.ports,
      sessionSecret: config.sessionSecret,
      previousSessionSecret: config.previousSessionSecret,
    }),
    createOgPreviewKeyRouteHandler({
      siteConfig: config.siteConfig,
      entityStore: config.ports.repository,
      clock: config.ports.clock,
      mode,
      sessionSecret: config.sessionSecret,
      assetHandler: config.ports.assetHandler,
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
      resolveInviteDestination: (nextPath) =>
        resolveInvitePreviewDestination({
          nextPath,
          repository: config.ports.repository,
          clock: config.ports.clock,
          siteConfig: config.siteConfig,
          plugins,
          ports: config.ports,
          assetHandler: config.ports.assetHandler,
        }),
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

  const brandSpec = resolveBrandSpec(config.siteConfig);
  const sitemapIncludesBooks =
    enabledServerPluginIds.includes('kinloom-book-publishing') || Boolean(config.siteConfig.book);
  const sitemapPlugins = plugins.filter((plugin) => typeof plugin.listPublicSitemapRoutes === 'function');
  const SITEMAP_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'place', 'event', 'narrative'];
  const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
  const MAX_IN_FLIGHT_SITEMAPS = 16;

  async function loadStoriesManifestForSitemap(
    origin: string
  ): Promise<{ readonly manifest: StoryManifest; readonly watermark: string } | null> {
    const assetHandler = config.ports.assetHandler;
    if (!assetHandler) {
      return null;
    }
    try {
      const manifestUrl = new URL('/stories/stories-manifest.json', origin);
      const manifestRes = await assetHandler.fetch(new Request(manifestUrl.toString(), { method: 'GET' }));
      if (!manifestRes.ok) {
        await manifestRes.body?.cancel().catch(() => undefined);
        return null;
      }
      const rawText = await manifestRes.text();
      const rawManifest: unknown = JSON.parse(rawText);
      const parsedManifest = StoryManifestSchema.safeParse(rawManifest);
      if (!parsedManifest.success) {
        return null;
      }
      const watermark = (await sha256Hex(rawText)).slice(0, 12);
      return { manifest: parsedManifest.data, watermark };
    } catch {
      return null;
    }
  }

  async function resolvePublicStorySitemapRoutes(params: {
    readonly manifest: StoryManifest;
    readonly origin: string;
    readonly people: readonly RawPerson[];
    readonly narratives: readonly Narrative[];
    readonly refYear: number;
  }): Promise<readonly string[]> {
    const assetHandler = config.ports.assetHandler;
    if (!assetHandler || params.manifest.stories.length === 0) {
      return [];
    }

    const validEntries = params.manifest.stories.filter((entry) =>
      SAFE_STORY_SLUG_PATTERN.test(entry.slug.trim())
    );
    if (validEntries.length === 0) {
      return [];
    }

    const loadedStories = await Promise.all(
      validEntries.map(async (entry): Promise<SpecialtyStory | null> => {
        try {
          const slug = entry.slug.trim();
          const storyUrl = new URL(`/stories/${encodeURIComponent(slug)}.story.json`, params.origin);
          const res = await assetHandler.fetch(new Request(storyUrl.toString(), { method: 'GET' }));
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined);
            return null;
          }
          const rawStory: unknown = await res.json();
          const parsedStory = SpecialtyStorySchema.safeParse(rawStory);
          return parsedStory.success ? parsedStory.data : null;
        } catch {
          return null;
        }
      })
    );

    const livingPersonIds = new Set<string>();
    const effectiveLivingPeople: RawPerson[] = [];
    const activePeopleById = new Map<string, RawPerson>();
    const activePeopleBySlug = new Map<string, RawPerson>();
    for (const person of params.people) {
      activePeopleById.set(person.id, person);
      const trimmedSlug = person.slug?.trim();
      if (trimmedSlug) {
        activePeopleBySlug.set(trimmedSlug, person);
      }
      if (!isPersonPubliclyIndexable(person, config.siteConfig.privacy, params.refYear)) {
        livingPersonIds.add(person.id);
        if (trimmedSlug) {
          livingPersonIds.add(trimmedSlug);
        }
        effectiveLivingPeople.push({ ...person, is_living: true });
      }
    }

    const livingNames = effectiveLivingPeople.length > 0 ? collectLivingNames(effectiveLivingPeople) : [];
    const livingNamePattern = livingNames.length > 0 ? compileLivingNamePattern(livingNames) : null;
    const caseInsensitiveLivingPattern = livingNamePattern
      ? new RegExp(livingNamePattern.source, 'giu')
      : null;
    const livingSlugNeedles = livingNames
      .map((name) =>
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()
      )
      .filter((normalized) => normalized.length >= 3)
      .map((normalized) => ` ${normalized} `);

    const activeNarrativesById = new Map<string, Narrative>();
    const activeNarrativesBySlug = new Map<string, Narrative>();
    for (const narrative of params.narratives) {
      activeNarrativesById.set(narrative.id, narrative);
      const trimmedSlug = narrative.slug?.trim();
      if (trimmedSlug) {
        activeNarrativesBySlug.set(trimmedSlug, narrative);
      }
    }

    const hasSoftDeletedRecord = async (
      entityType: 'person' | 'narrative',
      id: string,
      slug?: string
    ): Promise<boolean> => {
      const byId = await config.ports.repository.getEntity(entityType, id);
      if (byId?.deleted_at) {
        return true;
      }
      if (slug && config.ports.repository.getEntityBySlug) {
        const bySlug = await config.ports.repository.getEntityBySlug(entityType, slug);
        if (bySlug?.deleted_at) {
          return true;
        }
      }
      return false;
    };

    const publicSlugs: string[] = [];
    const seenSlugs = new Set<string>();
    for (const story of loadedStories) {
      if (!story) {
        continue;
      }
      const safeSlug = story.slug.trim();
      if (!safeSlug || seenSlugs.has(safeSlug) || !SAFE_STORY_SLUG_PATTERN.test(safeSlug)) {
        continue;
      }

      const matchingNarrative =
        activeNarrativesById.get(story.id) ?? activeNarrativesBySlug.get(safeSlug) ?? null;
      if (matchingNarrative) {
        if (
          (matchingNarrative.subject_person_id && livingPersonIds.has(matchingNarrative.subject_person_id)) ||
          isLivingOnlyNarrative(matchingNarrative, livingPersonIds) ||
          matchingNarrative.person_ids.some((pid) => livingPersonIds.has(pid))
        ) {
          continue;
        }
      } else if (await hasSoftDeletedRecord('narrative', story.id, safeSlug)) {
        continue;
      }

      if (livingPersonIds.has(story.personId)) {
        continue;
      }
      const storyPerson =
        activePeopleById.get(story.personId) ?? activePeopleBySlug.get(story.personId) ?? null;
      if (storyPerson) {
        if (!isPersonPubliclyIndexable(storyPerson, config.siteConfig.privacy, params.refYear)) {
          continue;
        }
      } else if (await hasSoftDeletedRecord('person', story.personId, story.personId)) {
        continue;
      }

      const safeTitle = story.title.trim();
      if (!safeTitle) {
        continue;
      }
      if (livingSlugNeedles.length > 0) {
        const normalizedSlug = ` ${safeSlug
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()} `;
        if (livingSlugNeedles.some((needle) => normalizedSlug.includes(needle))) {
          continue;
        }
      }
      if (caseInsensitiveLivingPattern) {
        caseInsensitiveLivingPattern.lastIndex = 0;
        if (caseInsensitiveLivingPattern.test(safeSlug.replaceAll(/[-_]+/g, ' '))) {
          continue;
        }
      }
      if (livingNamePattern && scrubLivingNames(safeTitle, livingNamePattern) !== safeTitle) {
        continue;
      }

      seenSlugs.add(safeSlug);
      publicSlugs.push(safeSlug);
    }

    if (publicSlugs.length === 0) {
      return [];
    }
    publicSlugs.sort(fastLocaleCompare);
    return ['/stories', ...publicSlugs.map((slug) => `/stories/${encodeURIComponent(slug)}`)];
  }
  interface CachedSitemapEntry {
    readonly key: string;
    readonly headRevisionId: number;
    readonly xml: string;
    readonly etag: string;
  }
  let cachedSitemap: CachedSitemapEntry | null = null;
  const inFlightSitemaps = new Map<string, Promise<CachedSitemapEntry>>();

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

    if (pathname === '/robots.txt' && (method === 'GET' || method === 'HEAD')) {
      const headOnly = method === 'HEAD';
      if (mode === 'private') {
        return new Response(headOnly ? null : 'User-agent: *\nDisallow: /\n', {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        });
      }
      if (config.ports.assetHandler) {
        const assetResponse = await config.ports.assetHandler.fetch(request);
        const contentType = assetResponse.headers.get('content-type')?.toLowerCase() ?? '';
        const isHtml = contentType.includes('text/html');
        if (assetResponse.status === 304) {
          return new Response(null, {
            status: 304,
            statusText: assetResponse.statusText,
            headers: new Headers(assetResponse.headers),
          });
        }
        if (assetResponse.ok && !isHtml) {
          const headers = new Headers(assetResponse.headers);
          headers.set('content-type', 'text/plain; charset=utf-8');
          if (!headers.has('cache-control')) {
            headers.set('cache-control', 'public, max-age=3600');
          }
          return new Response(headOnly ? null : assetResponse.body, {
            status: assetResponse.status,
            statusText: assetResponse.statusText,
            headers,
          });
        }
      }
      const canonicalOrigin = resolveSeoCanonicalOrigin(brandSpec.canonicalUrl, url.origin) ?? url.origin;
      return new Response(
        headOnly ? null : `User-agent: *\nAllow: /\nSitemap: ${canonicalOrigin}/sitemap.xml\n`,
        {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        }
      );
    }

    if (pathname === '/sitemap.xml' && (method === 'GET' || method === 'HEAD')) {
      const headOnly = method === 'HEAD';
      if (mode === 'private') {
        return new Response(headOnly ? null : 'Not Found', {
          status: 404,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      const canonicalOrigin = resolveSeoCanonicalOrigin(brandSpec.canonicalUrl, url.origin) ?? url.origin;
      const headRevisionId = await config.ports.repository.getHeadRevisionId();
      const refYear = config.siteConfig.privacy.referenceYear ?? config.ports.clock.currentYear();

      const pluginRoutes: string[] = [];
      const pluginWatermarks: string[] = [];
      if (sitemapPlugins.length > 0) {
        const pluginResults = await Promise.all(
          sitemapPlugins.map(async (plugin) => {
            try {
              const pluginDb =
                plugin.databaseNamespace && config.ports.pluginDatabaseFactory
                  ? config.ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
                  : undefined;
              const result = await plugin.listPublicSitemapRoutes?.({
                ports: config.ports,
                siteConfig: config.siteConfig,
                mode,
                clock: config.ports.clock,
                ...(pluginDb ? { pluginDb } : {}),
              });
              return result ? { pluginId: plugin.id, result } : null;
            } catch (err) {
              config.onPluginError?.(plugin.id, err);
              return null;
            }
          })
        );
        for (const item of pluginResults) {
          if (!item) {
            continue;
          }
          pluginWatermarks.push(`${item.pluginId}=${item.result.watermark}`);
          for (const routePath of item.result.routes) {
            const trimmed = routePath.trim();
            if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('..')) {
              pluginRoutes.push(trimmed);
            }
          }
        }
      }

      const storiesManifestInfo = await loadStoriesManifestForSitemap(url.origin);
      const storiesWatermarkSuffix = storiesManifestInfo ? `:s=${storiesManifestInfo.watermark}` : '';
      const pluginWatermarkSuffix = pluginWatermarks.length > 0 ? `:p=${pluginWatermarks.join(';')}` : '';
      const cacheKey = `${headRevisionId}:${canonicalOrigin}:${refYear}:${sitemapIncludesBooks ? '1' : '0'}${pluginWatermarkSuffix}${storiesWatermarkSuffix}`;
      const etag = `"sitemap-r${headRevisionId}-${(await sha256Hex(cacheKey)).slice(0, 12)}"`;
      const cacheControl = 'public, max-age=300, must-revalidate';

      if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
        return new Response(null, {
          status: 304,
          headers: {
            etag,
            'cache-control': cacheControl,
          },
        });
      }

      let xml: string;
      let responseEtag = etag;
      if (cachedSitemap && cachedSitemap.key === cacheKey) {
        xml = cachedSitemap.xml;
        responseEtag = cachedSitemap.etag;
      } else {
        let buildPromise = inFlightSitemaps.get(cacheKey);
        if (!buildPromise) {
          buildPromise = (async (): Promise<CachedSitemapEntry> => {
            const loaded =
              typeof config.ports.repository.loadActiveEntitiesByTypes === 'function'
                ? await config.ports.repository.loadActiveEntitiesByTypes(SITEMAP_ENTITY_TYPES)
                : await config.ports.repository.loadActiveSnapshot();
            const effectiveHeadRevisionId = loaded.head_revision_id;
            const effectiveKey =
              effectiveHeadRevisionId === headRevisionId
                ? cacheKey
                : `${effectiveHeadRevisionId}:${canonicalOrigin}:${refYear}:${sitemapIncludesBooks ? '1' : '0'}${pluginWatermarkSuffix}${storiesWatermarkSuffix}`;
            const effectiveEtag =
              effectiveKey === cacheKey
                ? etag
                : `"sitemap-r${effectiveHeadRevisionId}-${(await sha256Hex(effectiveKey)).slice(0, 12)}"`;
            const collections = extractCollectionsFromEntityRows(loaded.entities, SITEMAP_ENTITY_TYPES);
            const storyRoutes = storiesManifestInfo
              ? await resolvePublicStorySitemapRoutes({
                  manifest: storiesManifestInfo.manifest,
                  origin: url.origin,
                  people: collections.people,
                  narratives: collections.narratives,
                  refYear,
                })
              : [];
            const publicRoutes = [
              ...DEFAULT_PUBLIC_SITEMAP_ROUTES,
              ...(sitemapIncludesBooks ? ['/books'] : []),
              ...pluginRoutes,
              ...storyRoutes,
            ];
            const builtXml = buildSitemapXml({
              siteConfig: config.siteConfig,
              canonicalOrigin,
              publicRoutes,
              includeBooksRoute: sitemapIncludesBooks,
              people: collections.people,
              places: collections.places,
              events: collections.events,
              narratives: collections.narratives,
              referenceYear: refYear,
            });
            const entry: CachedSitemapEntry = {
              key: effectiveKey,
              headRevisionId: effectiveHeadRevisionId,
              xml: builtXml,
              etag: effectiveEtag,
            };
            if (cachedSitemap === null || effectiveHeadRevisionId >= cachedSitemap.headRevisionId) {
              cachedSitemap = entry;
            }
            return entry;
          })();
          if (inFlightSitemaps.size < MAX_IN_FLIGHT_SITEMAPS) {
            const trackedPromise = buildPromise;
            inFlightSitemaps.set(cacheKey, trackedPromise);
            const cleanup = (): void => {
              if (inFlightSitemaps.get(cacheKey) === trackedPromise) {
                inFlightSitemaps.delete(cacheKey);
              }
            };
            trackedPromise.then(cleanup, cleanup);
          }
        }
        const built = await buildPromise;
        xml = built.xml;
        responseEtag = built.etag;
      }

      return new Response(headOnly ? null : xml, {
        status: 200,
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          etag: responseEtag,
          'cache-control': cacheControl,
        },
      });
    }

    const publicPrivacyResponse = handlePublicPrivacy({
      pathname,
      method,
    });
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

    const publicPwaResponse = await handlePublicPwaAsset({ request, pathname, method });
    if (publicPwaResponse !== null) {
      return publicPwaResponse;
    }

    const segments = pathname.split('/').filter(Boolean);

    const auth = await resolveCallerPrincipal({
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

    const matchedPluginRoute = matchPluginRoute(pluginRoutes, method, pathname);
    if (matchedPluginRoute) {
      const { route: pluginRoute, pluginId, databaseNamespace } = matchedPluginRoute;
      const isCsrfExempt = pluginRoute.csrfExempt === true && pluginRoute.minRole === 'public';
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry, { csrfExempt: isCsrfExempt });
      const effectiveMinRole =
        pluginRoute.minRole === 'archive_read'
          ? mode === 'public'
            ? 'public'
            : 'viewer'
          : pluginRoute.minRole;
      requireMinRole(auth.principal, effectiveMinRole, {
        mode,
        allowAgentScopes:
          effectiveMinRole === 'viewer'
            ? ['write_batch', 'read_backup']
            : effectiveMinRole === 'editor'
              ? ['write_batch']
              : [],
        adminForbiddenCode: effectiveMinRole === 'admin' ? 'ADMIN_REQUIRED' : 'FORBIDDEN',
        telemetry,
        bearerRejected: auth.bearerRejected,
      });
      const pluginDb =
        databaseNamespace && config.ports.pluginDatabaseFactory
          ? config.ports.pluginDatabaseFactory.forPlugin(pluginId, databaseNamespace)
          : undefined;
      const pluginCtx: ServerPluginRouteContext = {
        request,
        url,
        principal: auth.principal,
        siteConfig: config.siteConfig,
        ports: config.ports,
        mode,
        derivePluginSigningKey: createPluginSigningKeyDeriver(config.sessionSecret, pluginId),
        ...(pluginDb ? { pluginDb } : {}),
        ...(telemetry ? { emitSecurityEvent: (payload) => telemetry.queueSecurityEvent(payload) } : {}),
      };
      return pluginRoute.handle(pluginCtx);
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
    async fetch(request: Request, fetchOptions?: KinloomServerFetchOptions): Promise<Response> {
      const url = new URL(request.url);
      const isSecure = isSecureRequestUrl(url);
      const isMediaPath =
        url.pathname.startsWith('/media/') ||
        url.pathname.startsWith('/sources/') ||
        url.pathname.startsWith('/api/plugins/book-publishing/media/') ||
        url.pathname.startsWith('/api/podcast/audio/') ||
        url.pathname.startsWith('/api/podcast/image/');

      const buildHeadRewriter = (principal: CallerPrincipal) => async (html: string) => {
        const tagsBlock = await resolveRouteHeadTagsBlock({
          url,
          mode,
          principal,
          siteConfig: config.siteConfig,
          entityStore: config.ports.repository,
          clock: config.ports.clock,
          assetHandler: config.ports.assetHandler,
          plugins,
          ports: config.ports,
          sessionSecret: config.sessionSecret,
          previousSessionSecret: config.previousSessionSecret,
          previewInvite: (token) => authService.previewInvite(token),
        });
        return tagsBlock ? rewriteHtmlHeadWithOgTags(html, tagsBlock) : html;
      };

      if (!hasLifecyclePlugins && !hasSecurityPlugins) {
        let fastPrincipal: CallerPrincipal = { kind: 'anonymous' };
        try {
          const response = await handleRequest(
            request,
            undefined,
            (principal) => {
              fastPrincipal = principal;
            },
            fetchOptions?.waitUntil
          );
          return finalizeServerResponse({
            request,
            pathname: url.pathname,
            response,
            isSecure,
            isMediaPath,
            documentContributions,
            rewriteHeadHtml: buildHeadRewriter(fastPrincipal),
            mode,
          });
        } catch (error) {
          const mapped = toErrorResponseData(error);
          recentErrors.record({
            timestamp: config.ports.clock.nowIso(),
            route: normalizeServerRouteTemplate(url.pathname, pluginRoutes, request.method.toUpperCase()),
            status: mapped.status,
            errorCode: mapped.body.error.code,
          });
          return applySecurityHeaders(jsonResponse(mapped.body, mapped.status, mapped.headers), {
            isSecure,
            isMedia: false,
            noIndex: mode === 'private',
          });
        }
      }

      const method = request.method.toUpperCase();
      const route = normalizeServerRouteTemplate(url.pathname, pluginRoutes, method);
      const tracker = createRequestTelemetryTracker({
        request,
        method,
        route,
        clock: config.ports.clock,
        securityPlugins: hasSecurityPlugins ? securityPlugins : undefined,
        waitUntil: fetchOptions?.waitUntil,
        onPluginError: config.onPluginError,
      });

      if (hasLifecyclePlugins) {
        await runPluginLifecycleHook(
          plugins,
          (plugin) => plugin.onRequestStart,
          { telemetry: tracker.snapshot() },
          config.onPluginError
        );
      }

      let resolvedPrincipal: CallerPrincipal = { kind: 'anonymous' };

      try {
        const response = await handleRequest(
          request,
          tracker,
          (principal) => {
            resolvedPrincipal = principal;
          },
          fetchOptions?.waitUntil
        );
        const secured = await finalizeServerResponse({
          request,
          pathname: url.pathname,
          response,
          isSecure,
          isMediaPath,
          documentContributions,
          rewriteHeadHtml: buildHeadRewriter(resolvedPrincipal),
          mode,
        });
        await tracker.flushSecurityEvents();
        if (!hasLifecyclePlugins) {
          return secured;
        }
        const durationMs = Math.max(0, tracker.now() - tracker.startedAtMs);
        await runPluginLifecycleHook(
          plugins,
          (plugin) => plugin.onResponse,
          {
            telemetry: tracker.snapshot(),
            response: secured,
            status: secured.status,
            durationMs,
            errorCode: null,
            waitUntil: fetchOptions?.waitUntil,
            reportPluginError: config.onPluginError,
            ports: config.ports,
            siteConfig: config.siteConfig,
            mode,
            principal: resolvedPrincipal,
          },
          config.onPluginError
        );
        return tracker.applyResponseHeaders(secured);
      } catch (error) {
        const mapped = toErrorResponseData(error);
        recentErrors.record({
          timestamp: config.ports.clock.nowIso(),
          route: tracker.snapshot().route,
          status: mapped.status,
          errorCode: mapped.body.error.code,
        });
        const errorResponse = applySecurityHeaders(jsonResponse(mapped.body, mapped.status, mapped.headers), {
          isSecure,
          isMedia: false,
          noIndex: mode === 'private',
        });
        await tracker.flushSecurityEvents();
        if (!hasLifecyclePlugins) {
          return errorResponse;
        }
        const durationMs = Math.max(0, tracker.now() - tracker.startedAtMs);
        const errorCode = mapped.body.error.code;
        await runPluginLifecycleHook(
          plugins,
          (plugin) => plugin.onError,
          {
            telemetry: tracker.snapshot(),
            error,
            status: mapped.status,
            errorCode,
            durationMs,
          },
          config.onPluginError
        );
        await runPluginLifecycleHook(
          plugins,
          (plugin) => plugin.onResponse,
          {
            telemetry: tracker.snapshot(),
            response: errorResponse,
            status: mapped.status,
            durationMs,
            errorCode,
            waitUntil: fetchOptions?.waitUntil,
            reportPluginError: config.onPluginError,
            ports: config.ports,
            siteConfig: config.siteConfig,
            mode,
            principal: resolvedPrincipal,
          },
          config.onPluginError
        );
        return tracker.applyResponseHeaders(errorResponse);
      }
    },
  };
}
