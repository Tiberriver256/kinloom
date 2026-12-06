import {
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookMemberStatusResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  type UiBookCompileInput,
  type UiBookCompileResponse,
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
  getMemberStatus?(options?: { readonly signal?: AbortSignal }): Promise<UiBookMemberStatusResponse | null>;
  compileMemberBook?(input?: UiBookMemberCompileInput): Promise<UiBookCompileResponse>;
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
          artifacts: {
            ...parsed.artifacts,
            interior_pdf_url: resolveArtifactUrl(parsed.artifacts.interior_pdf_url),
            cover_pdf_url: resolveArtifactUrl(parsed.artifacts.cover_pdf_url),
          },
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
    }): Promise<UiBookMemberStatusResponse | null> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/member/status'), {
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
          `Invalid member book status payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },

    async compileMemberBook(input: UiBookMemberCompileInput = {}): Promise<UiBookCompileResponse> {
      const res = await fetchImpl(apiUrl('/api/plugins/book-publishing/member/compile'), {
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
          artifacts: {
            ...parsed.artifacts,
            interior_pdf_url: resolveArtifactUrl(parsed.artifacts.interior_pdf_url),
            cover_pdf_url: resolveArtifactUrl(parsed.artifacts.cover_pdf_url),
          },
        };
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid member book compile payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
  };
}
