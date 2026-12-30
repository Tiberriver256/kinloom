import type {
  BookBackendHealthReport,
  BookBackendSetupReport,
  BookBackendSyncDeploymentResult,
  BookBackendTriggerResult,
} from '@kinloom/core';
import {
  parseUiBookBackendHealth,
  parseUiBookBackendSchedule,
  parseUiBookBackendSetup,
  parseUiBookBackendSync,
  parseUiBookBackendTrigger,
  parseUiBookPrebuiltResponse,
  type UiBookBackendScheduleResponse,
  type UiBookBackendScheduleUpdateInput,
  type UiBookPrebuiltResponse,
} from '../lib/bookBackendModel.js';
import {
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookMemberStatusResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  type UiBookCachedRender,
  type UiBookCompileInput,
  type UiBookCompileProgress,
  type UiBookCompileResponse,
  type UiBookDownloadFormat,
  type UiBookEstimateInput,
  type UiBookEstimateResponse,
  type UiBookMemberCompileInput,
  type UiBookMemberStatusResponse,
  type UiBookPrintJob,
  type UiBookStatusResponse,
  type UiBookSubmitJobInput,
  type UiBookSubmitJobResponse,
} from '../lib/bookPublishingModel.js';
import { ApiClientError, parseErrorEnvelope } from './httpWiki/httpClient.js';
import {
  createHttpPluginApiClient,
  type PluginApiClient,
  requestPluginJsonOrNull,
} from './pluginApiClient.js';

export interface BookPublishingClient {
  getStatus(options?: { readonly signal?: AbortSignal }): Promise<UiBookStatusResponse | null>;
  compileBook(input: UiBookCompileInput): Promise<UiBookCompileResponse>;
  estimateCost(input: UiBookEstimateInput): Promise<UiBookEstimateResponse>;
  submitPrintJob(input: UiBookSubmitJobInput): Promise<UiBookSubmitJobResponse>;
  getJobStatus(jobId: string): Promise<UiBookPrintJob>;
  getMemberStatus?(options?: {
    readonly signal?: AbortSignal;
    readonly lite?: boolean;
  }): Promise<UiBookMemberStatusResponse | null>;
  compileMemberBook?(
    input?: UiBookMemberCompileInput,
    options?: { readonly onProgress?: (progress: UiBookCompileProgress) => void }
  ): Promise<UiBookCompileResponse>;
  getPrebuiltManifest?(options?: { readonly signal?: AbortSignal }): Promise<UiBookPrebuiltResponse | null>;
  getBackendHealth?(options?: { readonly signal?: AbortSignal }): Promise<BookBackendHealthReport | null>;
  getBackendSetup?(options?: { readonly signal?: AbortSignal }): Promise<BookBackendSetupReport | null>;
  getBackendSchedule?(options?: {
    readonly signal?: AbortSignal;
  }): Promise<UiBookBackendScheduleResponse | null>;
  updateBackendSchedule?(input: UiBookBackendScheduleUpdateInput): Promise<UiBookBackendScheduleResponse>;
  triggerBackendBuild?(input?: { readonly force?: boolean }): Promise<BookBackendTriggerResult>;
  syncBackendDeployment?(input?: {
    readonly preserveSchedule?: boolean;
    readonly dryRun?: boolean;
  }): Promise<BookBackendSyncDeploymentResult>;
}

export interface HttpBookPublishingClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly apiClient?: PluginApiClient | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * HTTP transport adapter for the opt-in Kinloom book-publishing server plugin endpoints.
 * Isolates all `/api/plugins/book-publishing/*` fetches inside packages/ui/src/adapters/.
 */
export function createHttpBookPublishingClient(
  options: HttpBookPublishingClientOptions = {}
): BookPublishingClient {
  const api =
    options.apiClient ??
    createHttpPluginApiClient({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      credentials: options.credentials,
    });

  const resolveArtifactUrl = (url: string): string => {
    if (/^https?:\/\//i.test(url)) {
      return url;
    }
    return api.resolveUrl(url);
  };

  const resolveCachedMap = (
    map?: Partial<Record<UiBookDownloadFormat, UiBookCachedRender>>
  ): Partial<Record<UiBookDownloadFormat, UiBookCachedRender>> | undefined => {
    if (!map) return undefined;
    const out: Partial<Record<UiBookDownloadFormat, UiBookCachedRender>> = {};
    for (const [k, v] of Object.entries(map) as [UiBookDownloadFormat, UiBookCachedRender | undefined][]) {
      if (v) {
        out[k] = { ...v, artifacts: resolveArtifactsUrls(v.artifacts) };
      }
    }
    return out;
  };

  const resolveCachedVolumeMap = (
    map?: Readonly<Record<string, UiBookCachedRender>>
  ): Readonly<Record<string, UiBookCachedRender>> | undefined => {
    if (!map) return undefined;
    const out: Record<string, UiBookCachedRender> = {};
    for (const [k, v] of Object.entries(map)) {
      if (v) {
        out[k] = { ...v, artifacts: resolveArtifactsUrls(v.artifacts) };
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const resolveArtifactsUrls = (
    artifacts: UiBookCompileResponse['artifacts']
  ): UiBookCompileResponse['artifacts'] => ({
    ...artifacts,
    interior_pdf_url: artifacts.interior_pdf_url ? resolveArtifactUrl(artifacts.interior_pdf_url) : '',
    cover_pdf_url: artifacts.cover_pdf_url ? resolveArtifactUrl(artifacts.cover_pdf_url) : '',
    ...(artifacts.epub_url ? { epub_url: resolveArtifactUrl(artifacts.epub_url) } : {}),
  });

  return {
    getStatus(reqOptions?: { readonly signal?: AbortSignal }): Promise<UiBookStatusResponse | null> {
      return requestPluginJsonOrNull(
        api,
        '/api/plugins/book-publishing/status',
        (raw) => {
          const parsed = parseUiBookStatusResponse(raw);
          if (!parsed.cached_render) {
            return parsed;
          }
          return {
            ...parsed,
            cached_render: {
              ...parsed.cached_render,
              artifacts: {
                ...parsed.cached_render.artifacts,
                interior_pdf_url: resolveArtifactUrl(parsed.cached_render.artifacts.interior_pdf_url),
                cover_pdf_url: resolveArtifactUrl(parsed.cached_render.artifacts.cover_pdf_url),
              },
            },
          };
        },
        {
          nullStatuses: [404],
          invalidResponseMessage: 'Invalid book publishing status payload',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    compileBook(input: UiBookCompileInput): Promise<UiBookCompileResponse> {
      return api.requestJson(
        '/api/plugins/book-publishing/compile',
        (raw) => {
          const parsed = parseUiBookCompileResponse(raw);
          return {
            ...parsed,
            artifacts: resolveArtifactsUrls(parsed.artifacts),
          };
        },
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify(input),
          invalidResponseMessage: 'Invalid book compile payload',
        }
      );
    },

    estimateCost(input: UiBookEstimateInput): Promise<UiBookEstimateResponse> {
      return api.requestJson('/api/plugins/book-publishing/estimate', parseUiBookEstimateResponse, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        invalidResponseMessage: 'Invalid book estimate payload',
      });
    },

    submitPrintJob(input: UiBookSubmitJobInput): Promise<UiBookSubmitJobResponse> {
      return api.requestJson('/api/plugins/book-publishing/jobs', parseUiBookSubmitJobResponse, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        invalidResponseMessage: 'Invalid print job payload',
      });
    },

    getJobStatus(jobId: string): Promise<UiBookPrintJob> {
      return api.requestJson(
        `/api/plugins/book-publishing/jobs/${encodeURIComponent(jobId)}`,
        (raw) => parseUiBookSubmitJobResponse(raw).job,
        {
          invalidResponseMessage: 'Invalid print job status payload',
        }
      );
    },

    getMemberStatus(reqOptions?: {
      readonly signal?: AbortSignal;
      readonly lite?: boolean;
    }): Promise<UiBookMemberStatusResponse | null> {
      const statusPath = reqOptions?.lite
        ? '/api/plugins/book-publishing/member/status?lite=1'
        : '/api/plugins/book-publishing/member/status';
      return requestPluginJsonOrNull(
        api,
        statusPath,
        (raw) => {
          const parsed = parseUiBookMemberStatusResponse(raw);
          const resolvedMap = resolveCachedMap(parsed.cached_renders_by_format);
          const resolvedVolumeMap = resolveCachedVolumeMap(parsed.cached_renders_by_volume);
          return {
            ...parsed,
            ...(parsed.cached_render
              ? {
                  cached_render: {
                    ...parsed.cached_render,
                    artifacts: resolveArtifactsUrls(parsed.cached_render.artifacts),
                  },
                }
              : {}),
            ...(resolvedMap ? { cached_renders_by_format: resolvedMap } : {}),
            ...(resolvedVolumeMap ? { cached_renders_by_volume: resolvedVolumeMap } : {}),
          };
        },
        {
          nullStatuses: [404, 401, 403],
          invalidResponseMessage: 'Invalid member book status payload',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async compileMemberBook(
      input: UiBookMemberCompileInput = {},
      reqOptions?: { readonly onProgress?: (progress: UiBookCompileProgress) => void }
    ): Promise<UiBookCompileResponse> {
      if (!api.requestRaw) {
        throw new ApiClientError(
          501,
          'NOT_SUPPORTED',
          'Raw HTTP streaming is not supported by this PluginApiClient.'
        );
      }
      const wantsStream = Boolean(reqOptions?.onProgress);
      const res = await api.requestRaw('/api/plugins/book-publishing/member/compile', {
        method: 'POST',
        headers: {
          accept: wantsStream ? 'application/x-ndjson, application/json' : 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase();
      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalResult: UiBookCompileResponse | null = null;
        const processLine = (line: string): void => {
          const trimmed = line.trim();
          if (!trimmed) {
            return;
          }
          const parsedLine = JSON.parse(trimmed) as Record<string, unknown>;
          if (parsedLine['type'] === 'progress') {
            reqOptions?.onProgress?.({
              stage: String(parsedLine['stage'] ?? 'typesetting') as UiBookCompileProgress['stage'],
              percent: typeof parsedLine['percent'] === 'number' ? parsedLine['percent'] : 0,
              message: String(parsedLine['message'] ?? 'Generating book…'),
              ...(typeof parsedLine['completed'] === 'number' ? { completed: parsedLine['completed'] } : {}),
              ...(typeof parsedLine['total'] === 'number' ? { total: parsedLine['total'] } : {}),
            });
          } else if (parsedLine['type'] === 'error') {
            throw new ApiClientError(
              typeof parsedLine['status'] === 'number' ? parsedLine['status'] : 502,
              typeof parsedLine['code'] === 'string' ? parsedLine['code'] : 'PDF_RENDER_FAILED',
              typeof parsedLine['message'] === 'string'
                ? parsedLine['message']
                : 'Could not generate the family book.'
            );
          } else if (parsedLine['type'] === 'result') {
            const parsed = parseUiBookCompileResponse(parsedLine['data']);
            finalResult = {
              ...parsed,
              artifacts: resolveArtifactsUrls(parsed.artifacts),
            };
          }
        };
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          const chunk = decoder.decode(value, { stream: true });
          const firstNlInChunk = chunk.indexOf('\n');
          if (firstNlInChunk === -1) {
            buffer += chunk;
            continue;
          }
          const searchStart = buffer.length;
          buffer += chunk;
          let lineStart = 0;
          let nlIdx = searchStart + firstNlInChunk;
          while (nlIdx !== -1) {
            processLine(buffer.slice(lineStart, nlIdx));
            lineStart = nlIdx + 1;
            nlIdx = buffer.indexOf('\n', lineStart);
          }
          buffer = buffer.slice(lineStart);
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
        if (finalResult) {
          return finalResult;
        }
        throw new ApiClientError(502, 'INCOMPLETE_STREAM', 'Book generation stream ended before completing.');
      }
      try {
        const raw: unknown = await res.json();
        const parsed = parseUiBookCompileResponse(raw);
        return {
          ...parsed,
          artifacts: resolveArtifactsUrls(parsed.artifacts),
        };
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid member book compile payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    getPrebuiltManifest(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<UiBookPrebuiltResponse | null> {
      return requestPluginJsonOrNull(
        api,
        '/api/plugins/book-publishing/prebuilt',
        (raw) =>
          parseUiBookPrebuiltResponse(raw, (artifactId) =>
            api.resolveUrl(`/api/plugins/book-publishing/prebuilt/download/${encodeURIComponent(artifactId)}`)
          ),
        {
          nullStatuses: [404, 503],
          invalidResponseMessage: 'Invalid prebuilt book manifest payload',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    getBackendHealth(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<BookBackendHealthReport | null> {
      return requestPluginJsonOrNull(
        api,
        '/api/plugins/book-publishing/backend/health',
        parseUiBookBackendHealth,
        {
          nullStatuses: [404, 503],
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    getBackendSetup(reqOptions?: { readonly signal?: AbortSignal }): Promise<BookBackendSetupReport | null> {
      return requestPluginJsonOrNull(
        api,
        '/api/plugins/book-publishing/backend/setup',
        parseUiBookBackendSetup,
        {
          nullStatuses: [404, 503],
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    getBackendSchedule(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<UiBookBackendScheduleResponse | null> {
      return requestPluginJsonOrNull(
        api,
        '/api/plugins/book-publishing/backend/schedule',
        parseUiBookBackendSchedule,
        {
          nullStatuses: [404, 503],
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    updateBackendSchedule(input: UiBookBackendScheduleUpdateInput): Promise<UiBookBackendScheduleResponse> {
      return api.requestJson('/api/plugins/book-publishing/backend/schedule', parseUiBookBackendSchedule, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
    },

    triggerBackendBuild(input: { readonly force?: boolean } = {}): Promise<BookBackendTriggerResult> {
      return api.requestJson('/api/plugins/book-publishing/backend/trigger', parseUiBookBackendTrigger, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({ force: Boolean(input.force) }),
      });
    },

    syncBackendDeployment(
      input: { readonly preserveSchedule?: boolean; readonly dryRun?: boolean } = {}
    ): Promise<BookBackendSyncDeploymentResult> {
      return api.requestJson('/api/plugins/book-publishing/backend/sync', parseUiBookBackendSync, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          preserveSchedule: input.preserveSchedule ?? true,
          dryRun: input.dryRun ?? false,
        }),
      });
    },
  };
}

export interface StaticBookPublishingClientOptions {
  readonly baseUrl?: string | undefined;
  readonly manifestPath?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

function normalizeStaticBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl ?? '/').trim();
  if (!raw) {
    return '/';
  }
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function resolveStaticAssetUrl(baseUrl: string, assetPath: string): string {
  if (/^https?:\/\//i.test(assetPath) || assetPath.startsWith('data:')) {
    return assetPath;
  }
  const trimmed = assetPath.startsWith('/') ? assetPath.slice(1) : assetPath;
  return `${baseUrl}${trimmed}`;
}

/**
 * Read-only static archive adapter for pre-built PDF editions (e.g. GitHub Pages demos).
 * Loads `books/manifest.json` relative to `baseUrl` and omits `compileMemberBook` so the UI
 * presents immediate Interior & Cover PDF downloads without server-side rebuild controls.
 */
export function createStaticBookPublishingClient(
  options: StaticBookPublishingClientOptions = {}
): BookPublishingClient {
  const baseUrl = normalizeStaticBaseUrl(options.baseUrl);
  const manifestPath = options.manifestPath ?? 'books/manifest.json';
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));

  const readOnlyError = (): never => {
    throw new ApiClientError(
      501,
      'STATIC_ARCHIVE_READ_ONLY',
      'On-demand PDF compilation and print ordering require a live Kinloom server.'
    );
  };

  return {
    async getStatus(): Promise<UiBookStatusResponse | null> {
      return null;
    },
    async compileBook(): Promise<UiBookCompileResponse> {
      return readOnlyError();
    },
    async estimateCost(): Promise<UiBookEstimateResponse> {
      return readOnlyError();
    },
    async submitPrintJob(): Promise<UiBookSubmitJobResponse> {
      return readOnlyError();
    },
    async getJobStatus(): Promise<UiBookPrintJob> {
      return readOnlyError();
    },
    async getMemberStatus(reqOptions?: {
      readonly signal?: AbortSignal;
      readonly lite?: boolean;
    }): Promise<UiBookMemberStatusResponse | null> {
      const res = await fetchImpl(resolveStaticAssetUrl(baseUrl, manifestPath), {
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (!res.ok) {
        return null;
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType && !contentType.toLowerCase().includes('json')) {
        return null;
      }
      try {
        const raw: unknown = await res.json();
        const parsed = parseUiBookMemberStatusResponse(raw);
        const resolveStaticArtifacts = (
          artifacts: UiBookCompileResponse['artifacts']
        ): UiBookCompileResponse['artifacts'] => ({
          ...artifacts,
          interior_pdf_url: artifacts.interior_pdf_url
            ? resolveStaticAssetUrl(baseUrl, artifacts.interior_pdf_url)
            : '',
          cover_pdf_url: artifacts.cover_pdf_url
            ? resolveStaticAssetUrl(baseUrl, artifacts.cover_pdf_url)
            : '',
          ...(artifacts.epub_url ? { epub_url: resolveStaticAssetUrl(baseUrl, artifacts.epub_url) } : {}),
        });
        const resolvedMap: Partial<Record<UiBookDownloadFormat, UiBookCachedRender>> = {};
        if (parsed.cached_renders_by_format) {
          for (const [k, v] of Object.entries(parsed.cached_renders_by_format) as [
            UiBookDownloadFormat,
            UiBookCachedRender | undefined,
          ][]) {
            if (v) {
              resolvedMap[k] = { ...v, artifacts: resolveStaticArtifacts(v.artifacts) };
            }
          }
        }
        const resolvedVolumeMap: Record<string, UiBookCachedRender> = {};
        if (parsed.cached_renders_by_volume) {
          for (const [k, v] of Object.entries(parsed.cached_renders_by_volume)) {
            if (v) {
              resolvedVolumeMap[k] = { ...v, artifacts: resolveStaticArtifacts(v.artifacts) };
            }
          }
        }
        return {
          ...parsed,
          ...(parsed.cached_render
            ? {
                cached_render: {
                  ...parsed.cached_render,
                  artifacts: resolveStaticArtifacts(parsed.cached_render.artifacts),
                },
              }
            : {}),
          ...(Object.keys(resolvedMap).length > 0 ? { cached_renders_by_format: resolvedMap } : {}),
          ...(Object.keys(resolvedVolumeMap).length > 0
            ? { cached_renders_by_volume: resolvedVolumeMap }
            : {}),
        };
      } catch {
        return null;
      }
    },
  };
}
