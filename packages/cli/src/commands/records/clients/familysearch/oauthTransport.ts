import { looksLikeHtmlErrorPage } from '../../runtime/http.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { type DasFrameIdentity, parseFilmTarget, resolveFamilySearchFilm } from './dasFilm.js';
import { runFamilySearchDownloadWorkflow } from './downloadWorkflow.js';
import { normalizeMemoriesResponse } from './gedcomx/memories.js';
import { normalizeCurrentUser, normalizePersonResponse } from './gedcomx/personAndUser.js';
import { normalizeRecordResponse } from './gedcomx/records.js';
import { normalizeSearchResponse } from './gedcomx/search.js';
import { normalizeAncestryResponse, normalizeSourcesResponse } from './gedcomx/sourcesAndAncestry.js';
import {
  buildRecordRequestUrl,
  extractForwardedPersonPid,
  parseRecordTarget,
  validatePid,
} from './identifiers.js';
import {
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  parseCatalogIdTarget,
} from './marcCatalog.js';
import { fetchFamilySearchJson, performFamilySearchNodeHttp } from './nodeHttp.js';
import { buildCatalogItemRequestUrl, buildCatalogRequestUrl } from './publicCatalog.js';
import { buildSearchQueryParams } from './searchQuery.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchTransport,
  type FsCatalogParams,
  type FsPersonResult,
  type FsSearchParams,
} from './types.js';

const GEDCOMX_JSON_ACCEPT = 'application/x-gedcomx-v1+json';
const GEDCOMX_ATOM_ACCEPT = 'application/x-gedcomx-atom+json';

export function createOAuthTransport(options: {
  readonly env: FamilySearchEnv;
  readonly accessToken: string;
  readonly ctx: RecordCommandContext;
  readonly random?: (() => number) | undefined;
}): FamilySearchTransport {
  const { env, accessToken, ctx, random } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];

  return {
    mode: 'oauth',
    env,

    async withSession<T>(fn: () => Promise<T>): Promise<T> {
      return await fn();
    },

    async verifyStatus() {
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/users/current`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return {
        verified: true,
        authenticated: true,
        user: normalizeCurrentUser(data),
      };
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      const attachRedirect = (person: FsPersonResult): FsPersonResult =>
        person.pid === pid ? person : { ...person, requested_pid: pid, redirected_from: pid };
      const tryParseJson = (bytes: Buffer): unknown => {
        if (bytes.length === 0 || looksLikeHtmlErrorPage(bytes)) {
          return undefined;
        }
        try {
          return JSON.parse(bytes.toString('utf8')) as unknown;
        } catch {
          return undefined;
        }
      };

      const res = await performFamilySearchNodeHttp({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodedPid}?relatives=true`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowRedirectOrNotFound: true,
        random,
      });

      if (res.status === 301 || res.status === 302 || res.status === 404 || res.status === 410) {
        let survivingPid = extractForwardedPersonPid({
          requestedPid: pid,
          forwardedIdHeader: res.headers.get('x-entity-forwarded-id'),
          locationHeader: res.headers.get('location'),
          responseUrl: res.url,
          payload: tryParseJson(res.bytes),
        });
        if (!survivingPid) {
          const probeRes = await performFamilySearchNodeHttp({
            url: `${endpoints.apiOrigin}/platform/tree/persons/${encodedPid}`,
            accept: GEDCOMX_JSON_ACCEPT,
            accessToken,
            ctx,
            allowRedirectOrNotFound: true,
            random,
          });
          survivingPid = extractForwardedPersonPid({
            requestedPid: pid,
            forwardedIdHeader: probeRes.headers.get('x-entity-forwarded-id'),
            locationHeader: probeRes.headers.get('location'),
            responseUrl: probeRes.url,
            payload: tryParseJson(probeRes.bytes),
          });
        }
        if (survivingPid) {
          const retryData = await fetchFamilySearchJson({
            url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(survivingPid)}?relatives=true`,
            accept: GEDCOMX_JSON_ACCEPT,
            accessToken,
            ctx,
            random,
          });
          return attachRedirect(normalizePersonResponse(retryData, survivingPid, env, 'oauth'));
        }
        if (res.status === 404 || res.status === 410) {
          throw new FamilySearchError(
            'NOT_FOUND',
            res.status === 410
              ? `FamilySearch resource is retired or gone (HTTP 410): ${res.url}`
              : `FamilySearch resource not found (HTTP 404): ${res.url}`,
            { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
          );
        }
        throw new FamilySearchError(
          'TRANSPORT_ERROR',
          `FamilySearch API returned HTTP ${res.status} for ${res.url}.`,
          { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
        );
      }

      if (res.status === 204 || res.bytes.length === 0) {
        return attachRedirect(normalizePersonResponse({}, pid, env, 'oauth'));
      }
      if (looksLikeHtmlErrorPage(res.bytes)) {
        throw new FamilySearchError(
          'TRANSPORT_ERROR',
          `Expected JSON from ${res.url}, but received an HTML page (HTTP ${res.status}).`,
          { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
        );
      }
      let data: unknown;
      try {
        data = JSON.parse(res.bytes.toString('utf8')) as unknown;
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON from ${res.url}: ${detail}`, {
          exitCode: 1,
          requiresInteractiveHuman: false,
        });
      }
      const forwardedPid = extractForwardedPersonPid({
        requestedPid: pid,
        forwardedIdHeader: res.headers.get('x-entity-forwarded-id'),
        locationHeader: res.headers.get('location'),
        responseUrl: res.url,
        payload: data,
      });
      return attachRedirect(normalizePersonResponse(data, forwardedPid ?? pid, env, 'oauth'));
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/sources`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeSourcesResponse(data, pid, limit, env, 'oauth');
    },

    async getAncestry(rawPid: string, generations: number) {
      const pid = validatePid(rawPid);
      const qs = new URLSearchParams({
        person: pid,
        generations: String(generations),
        personDetails: 'true',
      });
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/ancestry?${qs.toString()}`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return normalizeAncestryResponse(data, pid, generations, env, 'oauth');
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      const data = await fetchFamilySearchJson({
        url: `${endpoints.apiOrigin}/platform/tree/persons/${encodeURIComponent(pid)}/memories`,
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeMemoriesResponse({
        payload: data,
        pid,
        filterType,
        limit,
        env,
        transport: 'oauth',
      });
    },

    async downloadMemory(memoryIdOrUrl: string, downloadOptions?: { readonly offset?: number | undefined }) {
      const apiOriginLower = new URL(endpoints.apiOrigin).origin.toLowerCase();

      const downloadResolvedDistUrl = async (
        distUrl: string,
        ark: string | null,
        frameIdentity: DasFrameIdentity
      ) => {
        const distHost = new URL(distUrl).hostname.toLowerCase();
        const isFamilySearchHost = distHost === 'familysearch.org' || distHost.endsWith('.familysearch.org');
        const fileRes = await performFamilySearchNodeHttp({
          url: distUrl,
          accept: '*/*',
          accessToken: isFamilySearchHost ? accessToken : undefined,
          ctx,
          binary: true,
          treatForbiddenAsImageRestricted: true,
          random,
        });
        return {
          sourceUrl: fileRes.url,
          bytes: fileRes.bytes,
          contentType: fileRes.contentType,
          ark,
          dgsNumber: frameIdentity.dgs_number,
          imageNumber: frameIdentity.image_number,
        };
      };

      return runFamilySearchDownloadWorkflow({
        memoryIdOrUrl,
        downloadOptions,
        env,
        imageMetaOrigin: endpoints.apiOrigin,
        dasOrigin: endpoints.webOrigin,
        memoryMetaOrigin: endpoints.apiOrigin,
        imageMetaAccept: GEDCOMX_JSON_ACCEPT,
        dasAccept: 'application/json',
        memoryMetaAccept: GEDCOMX_JSON_ACCEPT,
        withContext: (fn) => fn(undefined),
        fetchImageMetaJson: (_context, { url, accept }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            treatForbiddenAsImageRestricted: true,
            random,
          }),
        fetchMemoryMetaJson: (_context, { url, accept }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            random,
          }),
        downloadVerifiedImage: (_context, { distUrl, ark, frameIdentity }) =>
          downloadResolvedDistUrl(distUrl, ark, frameIdentity),
        downloadArtifactUrl: async (_context, { url, ark }) => {
          const sameOrigin = new URL(url).origin.toLowerCase() === apiOriginLower;
          const fileRes = await performFamilySearchNodeHttp({
            url,
            accept: '*/*',
            accessToken: sameOrigin ? accessToken : undefined,
            ctx,
            binary: true,
            random,
          });
          return {
            sourceUrl: fileRes.url,
            bytes: fileRes.bytes,
            contentType: fileRes.contentType,
            ark,
            dgsNumber: null,
            imageNumber: null,
          };
        },
      });
    },

    async getFilm(
      rawTarget: string,
      filmOptions: { readonly start?: number | undefined; readonly limit: number }
    ) {
      const parsedTarget = parseFilmTarget(rawTarget, env);
      return resolveFamilySearchFilm({
        parsedTarget,
        filmOptions,
        env,
        transport: 'oauth',
        imageMetaOrigin: endpoints.apiOrigin,
        dasOrigin: endpoints.webOrigin,
        imageMetaAccept: GEDCOMX_JSON_ACCEPT,
        dasAccept: 'application/json',
        fetchJson: ({ url, accept, resourceLabel }) =>
          fetchFamilySearchJson({
            url,
            accept,
            accessToken,
            ctx,
            allowNoContent: true,
            treatForbiddenAsImageRestricted: true,
            resourceLabel,
            random,
          }),
      });
    },

    async search(params: FsSearchParams) {
      const qs = buildSearchQueryParams(params);
      const isTree = params.scope === 'tree';
      const url = isTree
        ? `${endpoints.apiOrigin}/platform/tree/search?${qs.toString()}`
        : `${endpoints.webOrigin}/service/search/hr/v2/personas?${qs.toString()}`;
      const data = await fetchFamilySearchJson({
        url,
        accept: isTree ? GEDCOMX_ATOM_ACCEPT : 'application/json',
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeSearchResponse(data, params, env, 'oauth');
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseRecordTarget(arkOrUrl, env);
      const currentYear = new Date(ctx.nowMs()).getUTCFullYear();
      const data = await fetchFamilySearchJson({
        url: buildRecordRequestUrl(ark, endpoints.apiOrigin),
        accept: GEDCOMX_JSON_ACCEPT,
        accessToken,
        ctx,
        random,
      });
      return normalizeRecordResponse(data, ark, canonicalUrl, 'oauth', currentYear);
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      const data = await fetchFamilySearchJson({
        url,
        accept: 'application/json',
        accessToken,
        ctx,
        allowNoContent: true,
        random,
      });
      return normalizeCatalogResponse(data, params, env, 'oauth');
    },

    async getCatalogItem(catalogId: string) {
      const safeId = parseCatalogIdTarget(catalogId);
      const url = buildCatalogItemRequestUrl(safeId, env);
      const data = await fetchFamilySearchJson({
        url,
        accept: 'application/json',
        accessToken,
        ctx,
        random,
      });
      return normalizeCatalogItemResponse(data, safeId, env, 'oauth');
    },
  };
}
