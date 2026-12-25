import { GEDCOMX_ATOM_ACCEPT, GEDCOMX_JSON_ACCEPT, SERVICE_JSON_ACCEPT } from './browserFetch.js';
import type { BrowserSessionRunner } from './browserSession.js';
import { buildCatalogItemRequestUrl, buildCatalogRequestUrl } from './catalogUrls.js';
import { normalizeRecordResponse } from './gedcomx/records.js';
import { normalizeSearchResponse } from './gedcomx/search.js';
import { buildRecordRequestUrl, parseRecordTarget } from './identifiers.js';
import {
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  parseCatalogIdTarget,
} from './marcCatalog.js';
import { buildSearchQueryParams } from './searchQuery.js';
import type { FamilySearchTransport, FsCatalogParams, FsSearchParams } from './types.js';

export function createBrowserSearchAndCatalogHandlers(
  session: BrowserSessionRunner
): Pick<FamilySearchTransport, 'search' | 'getRecord' | 'searchCatalog' | 'getCatalogItem'> {
  const { env, endpoints, ctx, withAuthenticatedPage, fetchJsonViaBrowser } = session;

  return {
    async search(params: FsSearchParams) {
      const qs = buildSearchQueryParams(params);
      const searchUrl =
        params.scope === 'tree'
          ? `${endpoints.webOrigin}/platform/tree/search?${qs.toString()}`
          : `${endpoints.webOrigin}/service/search/hr/v2/personas?${qs.toString()}`;
      const accept = params.scope === 'tree' ? GEDCOMX_ATOM_ACCEPT : SERVICE_JSON_ACCEPT;
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, searchUrl, accept, true);
        return normalizeSearchResponse(data, params, env, 'browser');
      });
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseRecordTarget(arkOrUrl, env);
      const requestUrl = buildRecordRequestUrl(ark, endpoints.webOrigin);
      const currentYear = new Date(ctx.nowMs()).getUTCFullYear();
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, requestUrl, GEDCOMX_JSON_ACCEPT);
        return normalizeRecordResponse(data, ark, canonicalUrl, 'browser', currentYear);
      });
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', true);
        return normalizeCatalogResponse(data, params, env, 'browser');
      });
    },

    async getCatalogItem(catalogId: string) {
      const safeId = parseCatalogIdTarget(catalogId);
      const url = buildCatalogItemRequestUrl(safeId, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', false);
        return normalizeCatalogItemResponse(data, safeId, env, 'browser');
      });
    },
  };
}
