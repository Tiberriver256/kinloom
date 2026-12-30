import {
  parseUiOpenFinanceAdminConfig,
  parseUiOpenFinanceSummary,
  type UiOpenFinanceAdminConfigPayload,
  type UiOpenFinanceConfigInput,
  type UiOpenFinancePublicSummary,
} from '../lib/openFinanceModel.js';
import {
  createHttpPluginApiClient,
  type PluginApiClient,
  requestPluginJsonOrNull,
} from './pluginApiClient.js';

export interface OpenFinanceClient {
  getPublicSummary(options?: {
    readonly signal?: AbortSignal | undefined;
    readonly cache?: RequestCache | undefined;
  }): Promise<UiOpenFinancePublicSummary | null>;
  getAdminConfig(options?: {
    readonly signal?: AbortSignal | undefined;
  }): Promise<UiOpenFinanceAdminConfigPayload | null>;
  saveAdminConfig(input: UiOpenFinanceConfigInput): Promise<UiOpenFinanceAdminConfigPayload>;
}

export interface HttpOpenFinanceClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly apiClient?: PluginApiClient | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * HTTP transport adapter for the opt-in Kinloom open-finance plugin endpoints.
 * Keeps all `/api/open-finance/*` and `/api/admin/open-finance/*` HTTP I/O isolated inside adapters/.
 */
export function createHttpOpenFinanceClient(options: HttpOpenFinanceClientOptions = {}): OpenFinanceClient {
  const api =
    options.apiClient ??
    createHttpPluginApiClient({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      credentials: options.credentials,
    });

  return {
    getPublicSummary(reqOptions?: {
      readonly signal?: AbortSignal | undefined;
      readonly cache?: RequestCache | undefined;
    }): Promise<UiOpenFinancePublicSummary | null> {
      return requestPluginJsonOrNull(api, '/api/open-finance/summary', parseUiOpenFinanceSummary, {
        nullStatuses: [404],
        invalidResponseMessage: 'Invalid open-finance summary payload',
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        ...(reqOptions?.cache ? { cache: reqOptions.cache } : {}),
      });
    },

    getAdminConfig(reqOptions?: {
      readonly signal?: AbortSignal | undefined;
    }): Promise<UiOpenFinanceAdminConfigPayload | null> {
      return requestPluginJsonOrNull(api, '/api/admin/open-finance/config', parseUiOpenFinanceAdminConfig, {
        nullStatuses: [404],
        invalidResponseMessage: 'Invalid admin open-finance payload',
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },

    saveAdminConfig(input: UiOpenFinanceConfigInput): Promise<UiOpenFinanceAdminConfigPayload> {
      return api.requestJson('/api/admin/open-finance/config', parseUiOpenFinanceAdminConfig, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        invalidResponseMessage: 'Invalid saved open-finance payload',
      });
    },
  };
}
