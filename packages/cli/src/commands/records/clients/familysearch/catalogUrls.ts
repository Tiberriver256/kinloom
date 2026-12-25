import { parseCatalogIdTarget } from './marcCatalog.js';
import { buildCatalogSearchQuery, resolveCatalogFilmNumbers } from './searchQuery.js';
import { FAMILYSEARCH_ENDPOINTS, type FamilySearchEnv, type FsCatalogParams } from './types.js';

export function buildCatalogRequestUrl(params: FsCatalogParams, env: FamilySearchEnv): string {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  if (params.wiki) {
    const films = resolveCatalogFilmNumbers(params);
    const srsearch = [
      params.query,
      params.title,
      params.subject,
      params.place,
      params.surname,
      params.author,
      ...films,
    ]
      .filter((v): v is string => Boolean(v?.trim()))
      .join(' ')
      .trim();
    const qs = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch,
      srlimit: String(params.limit),
      format: 'json',
    });
    if (params.offset !== undefined && params.offset > 0) {
      qs.set('sroffset', String(params.offset));
    }
    return `${webOrigin}/en/wiki/api.php?${qs.toString()}`;
  }
  const qs = new URLSearchParams({ count: String(params.limit) });
  if (params.offset !== undefined && params.offset > 0) {
    qs.set('offset', String(params.offset));
  }
  const queryExpr = buildCatalogSearchQuery(params);
  if (queryExpr) {
    qs.set('query', queryExpr);
  }
  return `${webOrigin}/service/search/catalog/v2/search?${qs.toString()}`;
}

export function buildCatalogItemRequestUrl(catalogId: string, env: FamilySearchEnv): string {
  const safeId = parseCatalogIdTarget(catalogId);
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/service/search/catalog/item/${encodeURIComponent(safeId)}`;
}
