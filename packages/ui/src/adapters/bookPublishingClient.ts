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
import { ApiClientError, parseErrorEnvelope, stripTrailingSlash } from './httpWiki/httpClient.js';
import { resolvePluginRequestCredentials } from './pluginApiClient.js';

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
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * HTTP transport adapter for the opt-in Kinloom book-publishing server plugin endpoints.
 * Isolates all `/api/plugins/book-publishing/*` fetches inside packages/ui/src/adapters/.
 */
export function createHttpBookPublishingClient(
  options: HttpBookPublishingClientOptions = {}
): BookPublishingClient {
  const apiBase = stripTrailingSlash(options.apiBaseUrl ?? '');
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  const credentials = resolvePluginRequestCredentials(apiBase, options.credentials);

  const apiUrl = (path: string): string => `${apiBase}${path}`;
  const resolveArtifactUrl = (url: string): string => {
    if (/^https?:\/\//i.test(url)) {
      return url;
    }
    const normalized = url.startsWith('/') ? url : `/${url}`;
    return apiUrl(normalized);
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
    async getStatus(reqOptions?: { readonly signal?: AbortSignal }): Promise<UiBookStatusResponse | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/status'), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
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
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid book publishing status payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async compileBook(input: UiBookCompileInput): Promise<UiBookCompileResponse> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/compile'), {
        method: 'POST',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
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
          `Invalid book compile payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async estimateCost(input: UiBookEstimateInput): Promise<UiBookEstimateResponse> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/estimate'), {
        method: 'POST',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
        return parseUiBookEstimateResponse(raw);
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid book estimate payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async submitPrintJob(input: UiBookSubmitJobInput): Promise<UiBookSubmitJobResponse> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/jobs'), {
        method: 'POST',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
        return parseUiBookSubmitJobResponse(raw);
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid print job payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async getJobStatus(jobId: string): Promise<UiBookPrintJob> {
      const res = await fetchImpl(apiUrl(`/api/plugins/book-publishing/jobs/${encodeURIComponent(jobId)}`), {
        credentials,
        headers: { accept: 'application/json' },
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
        return parseUiBookSubmitJobResponse(raw).job;
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid print job status payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async getMemberStatus(reqOptions?: {
      readonly signal?: AbortSignal;
      readonly lite?: boolean;
    }): Promise<UiBookMemberStatusResponse | null> {
      const statusPath = reqOptions?.lite
        ? '/api/plugins/book-publishing/member/status?lite=1'
        : '/api/plugins/book-publishing/member/status';
      const res = await fetchImpl(apiUrl(statusPath), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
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
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid member book status payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async compileMemberBook(
      input: UiBookMemberCompileInput = {},
      reqOptions?: { readonly onProgress?: (progress: UiBookCompileProgress) => void }
    ): Promise<UiBookCompileResponse> {
      const wantsStream = Boolean(reqOptions?.onProgress);
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/member/compile'), {
        method: 'POST',
        credentials,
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
          buffer += decoder.decode(value, { stream: true });
          let nlIdx = buffer.indexOf('\n');
          while (nlIdx !== -1) {
            const line = buffer.slice(0, nlIdx);
            buffer = buffer.slice(nlIdx + 1);
            processLine(line);
            nlIdx = buffer.indexOf('\n');
          }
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

    async getPrebuiltManifest(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<UiBookPrebuiltResponse | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/prebuilt'), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404 || res.status === 503) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      try {
        const raw: unknown = await res.json();
        return parseUiBookPrebuiltResponse(raw, (artifactId) =>
          apiUrl(`/api/plugins/book-publishing/prebuilt/download/${encodeURIComponent(artifactId)}`)
        );
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid prebuilt book manifest payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async getBackendHealth(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<BookBackendHealthReport | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/health'), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404 || res.status === 503) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendHealth(await res.json());
    },

    async getBackendSetup(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<BookBackendSetupReport | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/setup'), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404 || res.status === 503) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendSetup(await res.json());
    },

    async getBackendSchedule(reqOptions?: {
      readonly signal?: AbortSignal;
    }): Promise<UiBookBackendScheduleResponse | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/schedule'), {
        credentials,
        headers: { accept: 'application/json' },
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (res.status === 404 || res.status === 503) {
        return null;
      }
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendSchedule(await res.json());
    },

    async updateBackendSchedule(
      input: UiBookBackendScheduleUpdateInput
    ): Promise<UiBookBackendScheduleResponse> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/schedule'), {
        method: 'PUT',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendSchedule(await res.json());
    },

    async triggerBackendBuild(input: { readonly force?: boolean } = {}): Promise<BookBackendTriggerResult> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/trigger'), {
        method: 'POST',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ force: Boolean(input.force) }),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendTrigger(await res.json());
    },

    async syncBackendDeployment(
      input: { readonly preserveSchedule?: boolean; readonly dryRun?: boolean } = {}
    ): Promise<BookBackendSyncDeploymentResult> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/backend/sync'), {
        method: 'POST',
        credentials,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          preserveSchedule: input.preserveSchedule ?? true,
          dryRun: input.dryRun ?? false,
        }),
      });
      if (!res.ok) {
        throw await parseErrorEnvelope(res);
      }
      return parseUiBookBackendSync(await res.json());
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
