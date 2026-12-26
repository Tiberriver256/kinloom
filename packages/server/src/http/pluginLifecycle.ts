import type {
  BookOgFormat,
  BrowserRenderBinding,
  CallerPrincipal,
  Clock,
  KinloomServerPlugin as CoreKinloomServerPlugin,
  KinloomServerPluginContext as CoreKinloomServerPluginContext,
  KinloomServerPorts as CoreKinloomServerPorts,
  KinloomServerPluginScheduledContext,
  KinloomServerPluginStatusContext,
  KinloomServerPluginUserDeletedEvent,
  KinloomSiteConfig,
  OgBookMetadataInput,
  PluginDatabaseFactory,
  PluginDatabasePort,
  RawPerson,
  SeoBookJsonLdInput,
  SeoRecipeJsonLdInput,
} from '@kinloom/core';
import { hmacSignBase64Url } from '../crypto.js';
import type { PageVisitStatsStore } from '../services/pageVisitStatsPort.js';
import type { SiteUpdatePort } from '../services/siteUpdateService.js';
import type { ServerDocumentContributions } from './documentContributions.js';
import type { ServerSecurityEvent, ServerSecurityEventPayload } from './securityEvents.js';

export {
  type CompiledDocumentContributions,
  compilePluginDocumentContributions,
  finalizeServerResponse,
  injectHtmlSnippets,
  isHtmlDocumentResponse,
  type ServerDocumentContributions,
  type ServerPrivacyDisclosure,
} from './documentContributions.js';
export {
  type AgentTokenRejectedReason,
  type CsrfRejectedReason,
  type DigestPrivacyWithheldReason,
  type DigestSendTriggeredReason,
  type DigestUnsubscribeInvalidTokenReason,
  type DigestWebhookInvalidSignatureReason,
  type InviteInvalidReason,
  type MagicLinkInvalidReason,
  type MediaUploadRejectedReason,
  type OAuthFailureReason,
  SERVER_SECURITY_EVENT_TYPES,
  type ServerSecurityEvent,
  type ServerSecurityEventBase,
  type ServerSecurityEventPayload,
  type ServerSecurityEventType,
  sanitizeMediaContentType,
  type WriteForbiddenReason,
} from './securityEvents.js';

export type ServerTimingSpanName = 'd1' | 'r2' | 'bundle' | 'total';
export type RecordableServerTimingSpanName = Exclude<ServerTimingSpanName, 'total'>;
export type ServerTelemetryCacheStatus = 'hit' | 'miss' | 'not_modified' | 'bypass';

export interface ServerRequestTelemetryContext {
  readonly request: Request;
  readonly method: string;
  readonly route: string;
  readonly isApiOrBundleRoute: boolean;
  readonly startedAtMs: number;
  readonly spans: Readonly<Partial<Record<ServerTimingSpanName, number>>>;
  readonly cacheStatus: ServerTelemetryCacheStatus | null;
  readonly bundleRevision: number | null;
  readonly responseHeaders: Headers;
  readonly metadata: Map<string, unknown>;
}

export interface ServerRequestStartEvent {
  readonly telemetry: ServerRequestTelemetryContext;
}

export interface ServerRequestResponseEvent {
  readonly telemetry: ServerRequestTelemetryContext;
  readonly response: Response;
  readonly status: number;
  readonly durationMs: number;
  readonly errorCode: string | null;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  readonly reportPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly siteConfig?: KinloomSiteConfig | undefined;
  readonly mode?: 'private' | 'public' | undefined;
  readonly principal?: CallerPrincipal | undefined;
}

export interface ServerRequestErrorEvent {
  readonly telemetry: ServerRequestTelemetryContext;
  readonly error: unknown;
  readonly status: number;
  readonly errorCode: string;
  readonly durationMs: number;
}

export interface ServerPluginObservabilityFlags {
  readonly enabled: boolean;
  readonly serverTiming: boolean;
  readonly securityTelemetry: boolean;
  readonly webAnalytics: boolean;
}

export interface ServerPluginRouteContext extends CoreKinloomServerPluginContext {
  readonly emitSecurityEvent?: (payload: ServerSecurityEventPayload) => void;
}

export function hasSecurityEventEmitter(
  ctx: CoreKinloomServerPluginContext
): ctx is ServerPluginRouteContext & {
  readonly emitSecurityEvent: (payload: ServerSecurityEventPayload) => void;
} {
  return (
    'emitSecurityEvent' in ctx && typeof (ctx as ServerPluginRouteContext).emitSecurityEvent === 'function'
  );
}

export interface PluginOgResolveContext {
  readonly kind: 'recipe' | 'books' | string;
  readonly slug: string;
  /** Optional sanitized format query parameter for book routes (`portrait-pdf`, `landscape-pdf`, `epub`). */
  readonly format?: BookOgFormat | undefined;
  /** Optional sanitized positive integer volume query parameter for book routes. */
  readonly volume?: number | undefined;
  /** Optional canonical route URL (for example, `https://archive.example.com/books`) for JSON-LD workExample URLs. */
  readonly canonicalUrl?: string | undefined;
  readonly ports: KinloomServerPorts;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
  readonly pluginDb?: PluginDatabasePort | undefined;
  /**
   * Optional request-scoped set of effective living person IDs (raw privacy index)
   * pre-fetched by the caller to avoid redundant store round-trips.
   */
  readonly livingPersonIds?: ReadonlySet<string> | undefined;
  /**
   * Optional request-scoped compiled living-person name pattern (pre-computed for the
   * current head revision) to avoid redundant living-person batch queries and regex builds.
   */
  readonly livingNamePattern?: RegExp | null | undefined;
}

export interface ResolvedPluginOgContent {
  readonly title: string;
  readonly summary?: string | null | undefined;
  /** Pre-filtered deceased person ID (null when unattributed or redacted). */
  readonly attributedPersonId?: string | null | undefined;
  /** Pre-filtered deceased person display name (null when unattributed or redacted). */
  readonly attributedPersonName?: string | null | undefined;
  /**
   * Optional pre-filtered deceased person record resolved during plugin OG lookup
   * (null when unattributed or redacted). Callers still apply defense-in-depth
   * living-person checks before emitting public metadata.
   */
  readonly attributedPerson?: RawPerson | null | undefined;
  /** True when a referenced person was living and redacted by the plugin privacy filter. */
  readonly attributedPersonRedacted?: boolean | undefined;
  readonly sourceEra?: string | null | undefined;
  readonly course?: string | null | undefined;
  /** Local relative mediaStore key for an optional cover vignette (never an external URL). */
  readonly coverMediaKey?: string | null | undefined;
  /** Validated same-origin relative cover preview path (for example, `/books/cover-v1.png`). */
  readonly coverPreviewUrl?: string | null | undefined;
  /**
   * Optional privacy-filtered structured recipe payload for Schema.org `Recipe` JSON-LD
   * (ingredients, steps, timings, servings, category, tags, and verified deceased attribution).
   */
  readonly recipeJsonLd?: SeoRecipeJsonLdInput | null | undefined;
  /** Optional pre-filtered published Family Book metadata for OG head tags and cards. */
  readonly bookMetadata?: OgBookMetadataInput | null | undefined;
  /** Optional pre-filtered published Family Book payload for Schema.org `Book` JSON-LD. */
  readonly bookJsonLd?: SeoBookJsonLdInput | null | undefined;
}

export interface PluginSitemapRoutesContext {
  readonly ports: KinloomServerPorts;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
  readonly pluginDb?: PluginDatabasePort | undefined;
}

export interface PluginSitemapRoutesResult {
  /** Public route paths (for example, `['/recipes', '/recipes/apple-pie']`) to include in `/sitemap.xml`. */
  readonly routes: readonly string[];
  /** Deterministic cache watermark that changes whenever public routes are added, edited, renamed, or deleted. */
  readonly watermark: string;
}

export interface KinloomServerPlugin extends CoreKinloomServerPlugin {
  readonly documentContributions?: ServerDocumentContributions;
  readonly observabilityFlags?: ServerPluginObservabilityFlags;
  getObservabilityFlags?(
    ctx?: KinloomServerPluginStatusContext
  ): ServerPluginObservabilityFlags | Promise<ServerPluginObservabilityFlags>;
  /**
   * Optional hook for plugins to resolve privacy-filtered preview and Open Graph metadata
   * for plugin-owned routes (e.g. `/recipes/:slug`). Implementations must apply living-person
   * privacy redaction before returning any person names, titles, summaries, or media keys.
   */
  resolveOgContent?(
    ctx: PluginOgResolveContext
  ): ResolvedPluginOgContent | null | Promise<ResolvedPluginOgContent | null>;
  /**
   * Optional hook for plugins to expose public indexable route paths and a cache watermark
   * for `/sitemap.xml` in public mode. Implementations must never expose private or
   * living-person-only routes and must degrade gracefully when plugin tables are unmigrated.
   */
  listPublicSitemapRoutes?(
    ctx: PluginSitemapRoutesContext
  ): PluginSitemapRoutesResult | null | Promise<PluginSitemapRoutesResult | null>;
  onRequestStart?(event: ServerRequestStartEvent): void | Promise<void>;
  onResponse?(event: ServerRequestResponseEvent): void | Promise<void>;
  onError?(event: ServerRequestErrorEvent): void | Promise<void>;
  onSecurityEvent?(event: ServerSecurityEvent): void | Promise<void>;
}

export interface OgImageRasterizeOptions {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export interface OgImageRasterizer {
  rasterizeSvgToPng(svg: string, options?: OgImageRasterizeOptions): Promise<Uint8Array>;
}

export interface OgImageCacheGetOptions {
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export interface OgImageCachePutOptions {
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export interface OgImageCache {
  get(cacheKey: string, options?: OgImageCacheGetOptions): Promise<Uint8Array | null>;
  put(cacheKey: string, pngBytes: Uint8Array, options?: OgImageCachePutOptions): Promise<void>;
}

export interface KinloomServerPorts extends Omit<CoreKinloomServerPorts, 'plugins'> {
  plugins?: readonly KinloomServerPlugin[];
  pageVisitStatsStore?: PageVisitStatsStore;
  siteUpdatePort?: SiteUpdatePort;
  browserBinding?: BrowserRenderBinding;
  ogImageRasterizer?: OgImageRasterizer;
  ogImageCache?: OgImageCache;
}

export interface CompiledRoutePrefixMatcher {
  readonly method: string;
  readonly normalizedPrefix: string;
}

export interface ServerRequestTelemetryTracker {
  readonly startedAtMs: number;
  readonly hasSecuritySubscribers: boolean;
  now(): number;
  recordSpan(span: RecordableServerTimingSpanName, durationMs: number): void;
  setRoute(route: string): void;
  setCacheStatus(status: ServerTelemetryCacheStatus): void;
  setBundleRevision(revision: number | null): void;
  queueSecurityEvent(payload: ServerSecurityEventPayload): void;
  flushSecurityEvents(): Promise<void>;
  snapshot(): ServerRequestTelemetryContext;
  applyResponseHeaders(response: Response): Response;
}

const EXACT_STATIC_ROUTES = new Set<string>([
  '/',
  '/api/bootstrap',
  '/api/bundle',
  '/mcp',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/register',
  '/api/revisions',
  '/api/batches',
  '/api/export/yaml',
  '/api/export/snapshot',
  '/api/auth/me',
  '/api/auth/me/onboarding',
  '/api/auth/google/start',
  '/api/auth/google/callback',
  '/api/auth/magic-link/request',
  '/api/auth/magic-link/verify',
  '/api/auth/logout',
  '/api/media/upload',
  '/api/pronunciation/generate',
  '/api/pronunciations',
  '/api/invites/personal',
  '/api/og/preview-key',
  '/api/admin/invites',
  '/api/admin/agent-tokens',
  '/api/admin/users',
  '/api/admin/system',
  '/api/admin/plugin-settings',
  '/api/admin/observability/stats',
  '/api/observability/config',
  '/api/observability/page-visits',
  '/api/observability/page-visits/beacon',
  '/privacy',
  '/og/site.png',
  '/og/site.svg',
  '/og/tree.png',
  '/og/tree.svg',
  '/og/map.png',
  '/og/map.svg',
  '/og/kinship.png',
  '/og/kinship.svg',
  '/og/time.png',
  '/og/time.svg',
  '/og/evidence.png',
  '/og/evidence.svg',
  '/og/places.png',
  '/og/places.svg',
  '/og/stories.png',
  '/og/stories.svg',
  '/og/recipes.png',
  '/og/recipes.svg',
  '/og/books.png',
  '/og/books.svg',
  '/data/bundle.json',
  '/favicon.ico',
  '/favicon.svg',
  '/favicon-light.svg',
  '/favicon-dark.svg',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/site.webmanifest',
  '/sw.js',
  '/index.html',
  '/people',
  '/places',
  '/time',
  '/timeline',
  '/tree',
  '/map',
  '/kinship',
  '/evidence',
  '/stories',
  '/recipes',
  '/books',
  '/changes',
  '/admin',
  '/login',
]);

function matchesPrefixBoundary(pathname: string, normalizedPrefix: string): boolean {
  if (normalizedPrefix === '/') {
    return pathname.startsWith('/');
  }
  return pathname === normalizedPrefix || pathname.startsWith(`${normalizedPrefix}/`);
}

function normalizePathWithoutTrailingSlash(pathname: string): string {
  if (pathname === '/' || pathname === '') {
    return '/';
  }
  let end = pathname.length;
  while (end > 0 && pathname.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end > 0 ? pathname.slice(0, end) : '/';
}

/**
 * Maps a raw HTTP pathname to a bounded-cardinality route template so dynamic entity IDs,
 * user emails, invite tokens, media keys, and living-person slugs never appear in telemetry.
 */
export function normalizeServerRouteTemplate(
  pathname: string,
  compiledPluginRoutes?: readonly CompiledRoutePrefixMatcher[],
  method?: string
): string {
  const cleanPath = normalizePathWithoutTrailingSlash(pathname);

  if (EXACT_STATIC_ROUTES.has(cleanPath)) {
    return cleanPath;
  }

  const segments = cleanPath.split('/').filter(Boolean);

  if (segments[0] === 'api') {
    const domain = segments[1];
    if (domain === 'entities') {
      if (segments.length === 3) {
        return '/api/entities/:type';
      }
      if (segments.length === 4) {
        return '/api/entities/:type/:id';
      }
      if (segments.length === 5 && segments[4] === 'restore') {
        return '/api/entities/:type/:id/restore';
      }
      return '/api/entities/*';
    }
    if (domain === 'revisions' && segments.length === 4) {
      if (segments[3] === 'revert') {
        return '/api/revisions/:id/revert';
      }
      if (segments[3] === 'digest-metadata') {
        return '/api/revisions/:id/digest-metadata';
      }
    }
    if (domain === 'batches' && segments.length === 4) {
      if (segments[3] === 'revert') {
        return '/api/batches/:id/revert';
      }
      if (segments[3] === 'digest-metadata') {
        return '/api/batches/:id/digest-metadata';
      }
    }
    if (domain === 'auth' && segments[2] === 'invite') {
      if (segments.length === 4) {
        return '/api/auth/invite/:token';
      }
      if (segments.length === 5 && segments[4] === 'preview') {
        return '/api/auth/invite/:token/preview';
      }
    }
    if (domain === 'media') {
      if (segments.length === 3) {
        return '/api/media/:id';
      }
      return '/api/media/*';
    }
    if (domain === 'talk') {
      if (segments.length === 4) {
        return '/api/talk/:type/:id';
      }
      if (segments.length === 5) {
        return '/api/talk/:type/:id/:commentId';
      }
      return '/api/talk/*';
    }
    if (domain === 'admin') {
      if (segments[2] === 'invites' && segments.length === 4) {
        return '/api/admin/invites/:token';
      }
      if (segments[2] === 'invites' && segments.length === 5 && segments[4] === 'send') {
        return '/api/admin/invites/:token/send';
      }
      if (segments[2] === 'agent-tokens' && segments.length === 4) {
        return '/api/admin/agent-tokens/:id';
      }
      if (segments[2] === 'users' && segments.length === 4) {
        return '/api/admin/users/:email';
      }
      if (segments[2] === 'plugin-settings' && segments.length === 4) {
        return '/api/admin/plugin-settings/:pluginId';
      }
      return '/api/admin/*';
    }
    if (domain === 'pronunciations' && segments.length === 3) {
      return '/api/pronunciations/:term';
    }
  }

  if (segments[0] === 'invite' && segments.length === 2) {
    return '/invite/:token';
  }
  if (segments[0] === 'media' && segments.length >= 2) {
    return '/media/:key';
  }
  if (segments[0] === 'sources' && segments.length >= 2) {
    return '/sources/:key';
  }
  if (segments[0] === 'og' && segments[1] === 'person' && segments.length === 3) {
    return segments[2]?.endsWith('.svg') ? '/og/person/:id.svg' : '/og/person/:id.png';
  }
  if (segments[0] === 'og' && segments[1] === 'place' && segments.length === 3) {
    return segments[2]?.endsWith('.svg') ? '/og/place/:id.svg' : '/og/place/:id.png';
  }
  if (segments[0] === 'og' && segments[1] === 'story' && segments.length === 3) {
    return segments[2]?.endsWith('.svg') ? '/og/story/:slug.svg' : '/og/story/:slug.png';
  }
  if (segments[0] === 'og' && segments[1] === 'recipe' && segments.length === 3) {
    return segments[2]?.endsWith('.svg') ? '/og/recipe/:slug.svg' : '/og/recipe/:slug.png';
  }
  if (segments[0] === 'data' && segments.length >= 2) {
    return '/data/:file';
  }
  if (segments[0] === 'assets' && segments.length >= 2) {
    return '/assets/:asset';
  }
  if ((segments[0] === 'people' || segments[0] === 'person') && segments.length >= 2) {
    return `/${segments[0]}/:slug`;
  }
  if ((segments[0] === 'places' || segments[0] === 'place') && segments.length >= 2) {
    return `/${segments[0]}/:slug`;
  }
  if ((segments[0] === 'stories' || segments[0] === 'recipes') && segments.length >= 2) {
    return `/${segments[0]}/:slug`;
  }

  if (compiledPluginRoutes && compiledPluginRoutes.length > 0) {
    const upperMethod = method ? method.toUpperCase() : '*';
    for (const compiled of compiledPluginRoutes) {
      if (compiled.method !== '*' && upperMethod !== '*' && compiled.method !== upperMethod) {
        continue;
      }
      if (matchesPrefixBoundary(cleanPath, compiled.normalizedPrefix)) {
        return cleanPath === compiled.normalizedPrefix
          ? compiled.normalizedPrefix
          : `${compiled.normalizedPrefix}/*`;
      }
    }
  }

  if (segments[0] === 'api') {
    return '/api/*';
  }
  return '/*';
}

export function isApiOrBundleRoute(route: string): boolean {
  return (
    route.startsWith('/api/') ||
    route.startsWith('/data/') ||
    route.startsWith('/media/') ||
    route.startsWith('/sources/') ||
    route === '/mcp'
  );
}

function readHighResNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function createRequestTelemetryTracker(params: {
  request: Request;
  method: string;
  route: string;
  clock?: Clock | undefined;
  securityPlugins?: readonly KinloomServerPlugin[] | undefined;
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
}): ServerRequestTelemetryTracker {
  const startedAtMs = readHighResNow();
  const spans: Partial<Record<ServerTimingSpanName, number>> = {};
  const responseHeaders = new Headers();
  const metadata = new Map<string, unknown>();
  const securityPlugins = params.securityPlugins ?? [];
  const hasSecuritySubscribers = securityPlugins.length > 0;
  const pendingSecurityEvents: Array<{ timestamp: string; payload: ServerSecurityEventPayload }> = [];
  let currentRoute = params.route;
  let cacheStatus: ServerTelemetryCacheStatus | null = null;
  let bundleRevision: number | null = null;

  function reportPluginError(pluginId: string, error: unknown): void {
    try {
      params.onPluginError?.(pluginId, error);
    } catch {
      // Isolate reporter failures so telemetry never fails user requests.
    }
  }

  return {
    startedAtMs,
    hasSecuritySubscribers,
    now: readHighResNow,
    recordSpan(span: RecordableServerTimingSpanName, durationMs: number): void {
      if (!Number.isFinite(durationMs) || durationMs < 0) {
        return;
      }
      spans[span] = (spans[span] ?? 0) + durationMs;
    },
    setRoute(route: string): void {
      currentRoute = route;
    },
    setCacheStatus(status: ServerTelemetryCacheStatus): void {
      cacheStatus = status;
    },
    setBundleRevision(revision: number | null): void {
      if (revision === null) {
        bundleRevision = null;
        return;
      }
      if (Number.isSafeInteger(revision) && revision >= 0) {
        bundleRevision = revision;
      }
    },
    queueSecurityEvent(payload: ServerSecurityEventPayload): void {
      if (!hasSecuritySubscribers) {
        return;
      }
      const timestamp = params.clock ? params.clock.nowIso() : new Date().toISOString();
      pendingSecurityEvents.push({ timestamp, payload });
    },
    async flushSecurityEvents(): Promise<void> {
      if (!hasSecuritySubscribers || pendingSecurityEvents.length === 0) {
        return;
      }
      const batch = pendingSecurityEvents.splice(0, pendingSecurityEvents.length);
      for (const item of batch) {
        for (const plugin of securityPlugins) {
          const hook = plugin.onSecurityEvent;
          if (!hook) {
            continue;
          }
          const event: ServerSecurityEvent = {
            ...item.payload,
            timestamp: item.timestamp,
            method: params.method,
            route: currentRoute,
            request: params.request,
            metadata,
            waitUntil: params.waitUntil,
            reportError: (error: unknown) => reportPluginError(plugin.id, error),
          };
          try {
            await hook(event);
          } catch (error) {
            reportPluginError(plugin.id, error);
          }
        }
      }
    },
    snapshot(): ServerRequestTelemetryContext {
      return {
        request: params.request,
        method: params.method,
        route: currentRoute,
        isApiOrBundleRoute: isApiOrBundleRoute(currentRoute),
        startedAtMs,
        spans: { ...spans },
        cacheStatus,
        bundleRevision,
        responseHeaders,
        metadata,
      };
    },
    applyResponseHeaders(response: Response): Response {
      let hasAny = false;
      responseHeaders.forEach(() => {
        hasAny = true;
      });
      if (!hasAny) {
        return response;
      }
      const merged = new Headers(response.headers);
      responseHeaders.forEach((value, key) => {
        if (key === 'server-timing' && merged.has(key)) {
          merged.append(key, value);
        } else {
          merged.set(key, value);
        }
      });
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: merged,
      });
    },
  };
}

export async function timeSpan<T>(
  telemetry: Pick<ServerRequestTelemetryTracker, 'now' | 'recordSpan'> | undefined,
  span: RecordableServerTimingSpanName,
  fn: () => Promise<T>
): Promise<T> {
  if (!telemetry) {
    return fn();
  }
  const start = telemetry.now();
  try {
    return await fn();
  } finally {
    const elapsed = telemetry.now() - start;
    telemetry.recordSpan(span, Math.max(0, elapsed));
  }
}

export function hasRequestLifecyclePlugins(plugins: readonly KinloomServerPlugin[]): boolean {
  return plugins.some(
    (plugin) =>
      typeof plugin.onRequestStart === 'function' ||
      typeof plugin.onResponse === 'function' ||
      typeof plugin.onError === 'function'
  );
}

export function hasSecurityEventPlugins(plugins: readonly KinloomServerPlugin[]): boolean {
  return plugins.some((plugin) => typeof plugin.onSecurityEvent === 'function');
}

export async function runPluginLifecycleHook<TEvent>(
  plugins: readonly KinloomServerPlugin[],
  getHook: (plugin: KinloomServerPlugin) => ((event: TEvent) => void | Promise<void>) | undefined,
  event: TEvent,
  onPluginError?: (pluginId: string, error: unknown) => void
): Promise<void> {
  for (const plugin of plugins) {
    const hook = getHook(plugin);
    if (!hook) {
      continue;
    }
    try {
      await hook(event);
    } catch (error) {
      try {
        onPluginError?.(plugin.id, error);
      } catch {
        // Isolate reporter failures so telemetry never fails user requests.
      }
    }
  }
}

export function hasScheduledPlugins(plugins: readonly KinloomServerPlugin[]): boolean {
  return plugins.some((plugin) => typeof plugin.onScheduled === 'function');
}

/**
 * Derives domain-separated, deterministic HMAC-SHA256 signing keys for a plugin without
 * exposing the host sessionSecret. Safe across Cloudflare Worker isolates.
 */
export function createPluginSigningKeyDeriver(
  sessionSecret: string,
  pluginId: string
): (purpose?: string) => Promise<string> {
  const normalizedPluginId = pluginId.trim();
  if (!sessionSecret || sessionSecret.length < 16) {
    throw new RangeError('sessionSecret must be at least 16 characters.');
  }
  if (!normalizedPluginId) {
    throw new RangeError('pluginId must be a non-empty string.');
  }
  return (purpose = 'default') =>
    hmacSignBase64Url(sessionSecret, `kinloom-plugin-signing-key:v1:${normalizedPluginId}:${purpose}`);
}

/**
 * Executes `onScheduled` hooks across mounted plugins with strict per-plugin try/catch isolation.
 */
export async function runPluginScheduledHooks(
  plugins: readonly KinloomServerPlugin[],
  buildContext: (
    plugin: KinloomServerPlugin
  ) => KinloomServerPluginScheduledContext | Promise<KinloomServerPluginScheduledContext>,
  onPluginError?: (pluginId: string, error: unknown) => void
): Promise<void> {
  for (const plugin of plugins) {
    const hook = plugin.onScheduled;
    if (typeof hook !== 'function') {
      continue;
    }
    try {
      const ctx = await buildContext(plugin);
      await hook(ctx);
    } catch (error) {
      try {
        onPluginError?.(plugin.id, error);
      } catch {
        // Isolate reporter failures so scheduled hooks never crash the cron runner.
      }
    }
  }
}

/**
 * Executes `onUserDeleted` hooks across mounted plugins with strict per-plugin try/catch isolation.
 */
export async function runPluginUserDeletedHooks(
  plugins: readonly KinloomServerPlugin[],
  event: KinloomServerPluginUserDeletedEvent,
  options?: {
    readonly pluginDatabaseFactory?: PluginDatabaseFactory | undefined;
    readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
  }
): Promise<void> {
  const normalizedEmail = event.email.trim().toLowerCase();
  for (const plugin of plugins) {
    const hook = plugin.onUserDeleted;
    if (typeof hook !== 'function') {
      continue;
    }
    try {
      const pluginDb: PluginDatabasePort | undefined =
        plugin.databaseNamespace && options?.pluginDatabaseFactory
          ? options.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
          : event.pluginDb;
      await hook({
        email: normalizedEmail,
        deletedAt: event.deletedAt,
        ...(pluginDb ? { pluginDb } : {}),
      });
    } catch (error) {
      try {
        options?.onPluginError?.(plugin.id, error);
      } catch {
        // Isolate reporter failures so user deletion never fails on plugin cleanup errors.
      }
    }
  }
}
