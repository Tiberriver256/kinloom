import type { CallerPrincipal, KinloomSiteConfig } from '@kinloom/core';
import { toErrorResponseData } from '../errors.js';
import type { AuthService } from '../services/authService.js';
import { type CompiledDocumentContributions, finalizeServerResponse } from './documentContributions.js';
import { jsonResponse } from './httpPrimitives.js';
import {
  createPublicPodcastSeoEpisodeCache,
  type PublicPodcastSeoEpisodeCacheStore,
  resolveRouteHeadTagsBlock,
  rewriteHtmlHeadWithOgTags,
} from './ogHeadRewrite.js';
import {
  createRequestTelemetryTracker,
  hasRequestLifecyclePlugins,
  hasSecurityEventPlugins,
  type KinloomServerPlugin,
  type KinloomServerPorts,
  normalizeServerRouteTemplate,
  runPluginLifecycleHook,
  type ServerRequestTelemetryTracker,
} from './pluginLifecycle.js';
import type { CompiledPluginRoute } from './pluginRouting.js';
import type { RecentErrorRingBuffer } from './recentErrorBuffer.js';
import { applySecurityHeaders } from './securityHeaders.js';
import { isSecureRequestUrl } from './session.js';

export interface KinloomServerFetchOptions {
  readonly waitUntil?: (promise: Promise<unknown>) => void;
}

export type ServerRequestHandler = (
  request: Request,
  telemetry?: ServerRequestTelemetryTracker,
  onPrincipalResolved?: (principal: CallerPrincipal) => void,
  waitUntil?: (promise: Promise<unknown>) => void
) => Promise<Response>;

export interface ServerFetchLifecycleDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly pluginRoutes: readonly CompiledPluginRoute[];
  readonly documentContributions: CompiledDocumentContributions | null;
  readonly recentErrors: RecentErrorRingBuffer;
  readonly authService: Pick<AuthService, 'previewInvite'>;
  readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
  readonly podcastSeoEpisodeCacheStore?: PublicPodcastSeoEpisodeCacheStore | undefined;
  readonly handleRequest: ServerRequestHandler;
}

export function isMediaPath(pathname: string): boolean {
  return (
    pathname.startsWith('/media/') ||
    pathname.startsWith('/sources/') ||
    pathname.startsWith('/api/plugins/book-publishing/media/') ||
    pathname.startsWith('/api/podcast/audio/') ||
    pathname.startsWith('/api/podcast/image/')
  );
}

/**
 * Wraps the inner request handler with HTML head rewriting, response security
 * header finalization, error ring-buffer recording, and plugin lifecycle hooks.
 */
export function createServerFetchHandler(
  deps: ServerFetchLifecycleDeps
): (request: Request, fetchOptions?: KinloomServerFetchOptions) => Promise<Response> {
  const {
    siteConfig,
    ports,
    mode,
    sessionSecret,
    previousSessionSecret,
    plugins,
    pluginRoutes,
    documentContributions,
    recentErrors,
    authService,
    onPluginError,
    podcastSeoEpisodeCacheStore,
    handleRequest,
  } = deps;

  const hasLifecyclePlugins = hasRequestLifecyclePlugins(plugins);
  const hasSecurityPlugins = hasSecurityEventPlugins(plugins);
  const securityPlugins = hasSecurityPlugins
    ? plugins.filter((plugin) => typeof plugin.onSecurityEvent === 'function')
    : [];
  const podcastEpisodesCache =
    mode === 'public'
      ? createPublicPodcastSeoEpisodeCache({
          repository: ports.repository,
          siteConfig,
          store: podcastSeoEpisodeCacheStore,
        })
      : undefined;

  return async (request: Request, fetchOptions?: KinloomServerFetchOptions): Promise<Response> => {
    const url = new URL(request.url);
    const isSecure = isSecureRequestUrl(url);
    const mediaPath = isMediaPath(url.pathname);

    const buildHeadRewriter = (principal: CallerPrincipal) => async (html: string) => {
      const tagsBlock = await resolveRouteHeadTagsBlock({
        url,
        mode,
        principal,
        siteConfig,
        entityStore: ports.repository,
        clock: ports.clock,
        assetHandler: ports.assetHandler,
        plugins,
        ports,
        sessionSecret,
        previousSessionSecret,
        previewInvite: (token) => authService.previewInvite(token),
        podcastEpisodesCache,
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
          isMediaPath: mediaPath,
          documentContributions,
          rewriteHeadHtml: buildHeadRewriter(fastPrincipal),
          mode,
        });
      } catch (error) {
        const mapped = toErrorResponseData(error);
        recentErrors.record({
          timestamp: ports.clock.nowIso(),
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
      clock: ports.clock,
      securityPlugins: hasSecurityPlugins ? securityPlugins : undefined,
      waitUntil: fetchOptions?.waitUntil,
      onPluginError,
    });

    if (hasLifecyclePlugins) {
      await runPluginLifecycleHook(
        plugins,
        (plugin) => plugin.onRequestStart,
        { telemetry: tracker.snapshot() },
        onPluginError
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
        isMediaPath: mediaPath,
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
          reportPluginError: onPluginError,
          ports,
          siteConfig,
          mode,
          principal: resolvedPrincipal,
        },
        onPluginError
      );
      return tracker.applyResponseHeaders(secured);
    } catch (error) {
      const mapped = toErrorResponseData(error);
      recentErrors.record({
        timestamp: ports.clock.nowIso(),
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
        onPluginError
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
          reportPluginError: onPluginError,
          ports,
          siteConfig,
          mode,
          principal: resolvedPrincipal,
        },
        onPluginError
      );
      return tracker.applyResponseHeaders(errorResponse);
    }
  };
}
