import {
  type KinloomServerPluginRoute,
  type KinloomSiteConfig,
  validatePluginDocumentation,
} from '@kinloom/core';
import { enforceCsrfOrigin, requireMinRole } from './authMiddleware.js';
import type { HttpRequestContext, HttpRouteHandler } from './httpPrimitives.js';
import {
  createPluginSigningKeyDeriver,
  type KinloomServerPlugin,
  type KinloomServerPorts,
  type ServerPluginRouteContext,
} from './pluginLifecycle.js';
import { assertValidPluginNamespace, validateRegisteredPluginDatabases } from './pluginMigrations.js';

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

export function matchPluginRoute(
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

export interface PluginRouteDispatcherDeps {
  readonly pluginRoutes: readonly CompiledPluginRoute[];
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
}

/**
 * Dispatches requests matching a compiled server plugin route after enforcing
 * CSRF origin checks and role-based access control.
 */
export function createPluginRouteDispatcher(deps: PluginRouteDispatcherDeps): HttpRouteHandler {
  const { pluginRoutes, siteConfig, ports, mode, sessionSecret, previousSessionSecret } = deps;

  return async (ctx: HttpRequestContext): Promise<Response | null> => {
    const matchedPluginRoute = matchPluginRoute(pluginRoutes, ctx.method, ctx.pathname);
    if (!matchedPluginRoute) {
      return null;
    }

    const { route: pluginRoute, pluginId, databaseNamespace } = matchedPluginRoute;
    const isCsrfExempt = pluginRoute.csrfExempt === true && pluginRoute.minRole === 'public';
    enforceCsrfOrigin(ctx.request, ctx.url, ctx.auth.authMethod, ctx.telemetry, {
      csrfExempt: isCsrfExempt,
    });
    const effectiveMinRole =
      pluginRoute.minRole === 'archive_read'
        ? mode === 'public'
          ? 'public'
          : 'viewer'
        : pluginRoute.minRole;
    requireMinRole(ctx.auth.principal, effectiveMinRole, {
      mode,
      allowAgentScopes:
        effectiveMinRole === 'viewer'
          ? ['write_batch', 'read_backup']
          : effectiveMinRole === 'editor'
            ? ['write_batch']
            : [],
      adminForbiddenCode: effectiveMinRole === 'admin' ? 'ADMIN_REQUIRED' : 'FORBIDDEN',
      telemetry: ctx.telemetry,
      bearerRejected: ctx.auth.bearerRejected,
    });
    const pluginDb =
      databaseNamespace && ports.pluginDatabaseFactory
        ? ports.pluginDatabaseFactory.forPlugin(pluginId, databaseNamespace)
        : undefined;
    const pluginCtx: ServerPluginRouteContext = {
      request: ctx.request,
      url: ctx.url,
      principal: ctx.auth.principal,
      siteConfig,
      ports,
      mode,
      derivePluginSigningKey: createPluginSigningKeyDeriver(sessionSecret, pluginId),
      ...(previousSessionSecret && previousSessionSecret.length > 0
        ? {
            derivePreviousPluginSigningKey: createPluginSigningKeyDeriver(previousSessionSecret, pluginId),
          }
        : {}),
      ...(pluginDb ? { pluginDb } : {}),
      ...(ctx.telemetry
        ? { emitSecurityEvent: (payload) => ctx.telemetry?.queueSecurityEvent(payload) }
        : {}),
    };
    return pluginRoute.handle(pluginCtx);
  };
}

export interface McpCapabilityResult {
  readonly hasMcp: boolean;
  readonly mcpEndpointUrl?: string;
  readonly mcpAuthMode?: 'bearer' | 'oauth' | 'public_anonymous';
}

export interface McpCapabilityResolverDeps {
  readonly plugins: readonly KinloomServerPlugin[];
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
}

export async function resolveMcpCapability(
  deps: McpCapabilityResolverDeps,
  origin: string
): Promise<McpCapabilityResult> {
  const { plugins, siteConfig, ports, mode } = deps;
  const mcpPlugin = plugins.find((pl) => pl.id === 'kinloom-mcp-server');
  if (!mcpPlugin || typeof mcpPlugin.getStatus !== 'function') {
    return { hasMcp: false };
  }
  const status = await mcpPlugin.getStatus({
    siteConfig,
    ports,
    mode,
  });
  if (status.status === 'active') {
    let mcpAuthMode: 'bearer' | 'oauth' | 'public_anonymous' = 'bearer';
    if (typeof mcpPlugin.getReadonlySettings === 'function') {
      const stored = ports.pluginSettingsStore
        ? await ports.pluginSettingsStore.getSettings('kinloom-mcp-server')
        : null;
      const ro = await mcpPlugin.getReadonlySettings({
        siteConfig,
        ports,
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
}

export function createMcpCapabilityResolver(
  deps: McpCapabilityResolverDeps
): (origin: string) => Promise<McpCapabilityResult> {
  return (origin) => resolveMcpCapability(deps, origin);
}
