import {
  OBSERVABILITY_STATS_SERVER_PLUGIN_ID,
  parseAdminObservabilityStats,
  parsePublicObservabilityConfig,
  parsePublicPageVisitCount,
  type UiAdminObservabilityStats,
  type UiObservabilityStatsWindow,
  type UiPublicObservabilityConfig,
  type UiPublicPageVisitCount,
} from '../lib/observabilityStatsModel.js';
import {
  createHttpPluginApiClient,
  type PluginApiClient,
  requestPluginJsonOrNull,
} from './pluginApiClient.js';

export interface ObservabilityStatsClient {
  getAdminStats(
    window?: UiObservabilityStatsWindow,
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiAdminObservabilityStats | null>;
  setPublicBadgesEnabled(enabled: boolean): Promise<boolean>;
  getPublicConfig?(options?: {
    readonly signal?: AbortSignal | undefined;
    readonly cache?: RequestCache | undefined;
  }): Promise<UiPublicObservabilityConfig | null>;
  getPublicPageVisitCount(
    params: { readonly kind: 'person' | 'place' | 'narrative'; readonly slug: string },
    options?: { readonly signal?: AbortSignal }
  ): Promise<UiPublicPageVisitCount | null>;
  recordPageVisit?(path: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
}

export interface HttpObservabilityStatsClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly apiClient?: PluginApiClient | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * HTTP transport adapter for the opt-in Kinloom page visit observability plugin endpoints.
 * Keeps all `/api/admin/observability/*` and `/api/observability/*` HTTP I/O isolated inside adapters/.
 */
export function createHttpObservabilityStatsClient(
  options: HttpObservabilityStatsClientOptions = {}
): ObservabilityStatsClient {
  const api =
    options.apiClient ??
    createHttpPluginApiClient({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      credentials: options.credentials,
    });

  return {
    getAdminStats(
      window?: UiObservabilityStatsWindow,
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiAdminObservabilityStats | null> {
      const path = window
        ? `/api/admin/observability/stats?${new URLSearchParams({ window }).toString()}`
        : '/api/admin/observability/stats';
      return requestPluginJsonOrNull(api, path, parseAdminObservabilityStats, {
        nullStatuses: [404],
        invalidResponseMessage: 'Invalid observability stats payload',
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },

    setPublicBadgesEnabled(enabled: boolean): Promise<boolean> {
      return api.requestJson(
        `/api/admin/plugin-settings/${encodeURIComponent(OBSERVABILITY_STATS_SERVER_PLUGIN_ID)}`,
        (raw) => {
          if (
            typeof raw === 'object' &&
            raw !== null &&
            'plugin' in raw &&
            typeof raw.plugin === 'object' &&
            raw.plugin !== null &&
            'values' in raw.plugin &&
            typeof raw.plugin.values === 'object' &&
            raw.plugin.values !== null &&
            'show_public_visit_badges' in raw.plugin.values &&
            typeof (raw.plugin.values as Record<string, unknown>)['show_public_visit_badges'] === 'boolean'
          ) {
            return (raw.plugin.values as Record<string, boolean>)['show_public_visit_badges'] ?? false;
          }
          return enabled;
        },
        {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            values: { show_public_visit_badges: enabled },
          }),
          invalidResponseMessage: 'Invalid observability plugin settings payload',
        }
      );
    },

    async getPublicConfig(reqOptions?: {
      readonly signal?: AbortSignal | undefined;
      readonly cache?: RequestCache | undefined;
    }): Promise<UiPublicObservabilityConfig | null> {
      try {
        return await api.requestJson('/api/observability/config', parsePublicObservabilityConfig, {
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
          ...(reqOptions?.cache ? { cache: reqOptions.cache } : {}),
        });
      } catch {
        return null;
      }
    },

    async getPublicPageVisitCount(
      params: { readonly kind: 'person' | 'place' | 'narrative'; readonly slug: string },
      reqOptions?: { readonly signal?: AbortSignal }
    ): Promise<UiPublicPageVisitCount | null> {
      const qs = new URLSearchParams({ kind: params.kind, slug: params.slug }).toString();
      try {
        return await api.requestJson(`/api/observability/page-visits?${qs}`, parsePublicPageVisitCount, {
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        });
      } catch {
        return null;
      }
    },

    async recordPageVisit(path: string, reqOptions?: { readonly signal?: AbortSignal }): Promise<void> {
      const trimmed = path.trim();
      if (!trimmed || !api.requestRaw) {
        return;
      }
      try {
        await api.requestRaw('/api/observability/page-visits/beacon', {
          method: 'POST',
          keepalive: true,
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({ path: trimmed }),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        });
      } catch {
        // Best-effort beacon: never disrupt navigation or throw into UI boundaries.
      }
    },
  };
}
