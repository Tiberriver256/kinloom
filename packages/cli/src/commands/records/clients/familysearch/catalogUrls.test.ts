import { describe, expect, it } from 'vitest';
import { buildCatalogItemRequestUrl, buildCatalogRequestUrl } from './catalogUrls.js';
import {
  buildCatalogItemRequestUrl as oauthBuildCatalogItemRequestUrl,
  buildCatalogRequestUrl as oauthBuildCatalogRequestUrl,
} from './oauth.js';

describe('catalogUrls', () => {
  it('builds standard catalog v2 search URLs with count, offset, and query', () => {
    const url = new URL(
      buildCatalogRequestUrl(
        {
          place: 'Springfield County Illinois',
          surname: 'Jones',
          wiki: false,
          limit: 10,
          offset: 20,
        },
        'production'
      )
    );
    expect(url.origin).toBe('https://www.familysearch.org');
    expect(url.pathname).toBe('/service/search/catalog/v2/search');
    expect(url.searchParams.get('count')).toBe('10');
    expect(url.searchParams.get('offset')).toBe('20');
    expect(url.searchParams.get('query')).toContain('place');
  });

  it('omits offset when zero or undefined and targets integration origin for integration env', () => {
    const url = new URL(buildCatalogRequestUrl({ wiki: false, limit: 5, offset: 0 }, 'integration'));
    expect(url.origin).toBe('https://integration.familysearch.org');
    expect(url.searchParams.get('count')).toBe('5');
    expect(url.searchParams.get('offset')).toBeNull();
    expect(url.searchParams.get('query')).toBeNull();
  });

  it('builds MediaWiki API URLs when wiki mode is enabled', () => {
    const url = new URL(
      buildCatalogRequestUrl(
        {
          query: 'Illinois',
          place: 'Sangamon',
          filmNumber: '803226',
          wiki: true,
          limit: 15,
          offset: 30,
        },
        'production'
      )
    );
    expect(url.pathname).toBe('/en/wiki/api.php');
    expect(url.searchParams.get('action')).toBe('query');
    expect(url.searchParams.get('list')).toBe('search');
    expect(url.searchParams.get('srlimit')).toBe('15');
    expect(url.searchParams.get('sroffset')).toBe('30');
    expect(url.searchParams.get('format')).toBe('json');
    expect(url.searchParams.get('srsearch')).toContain('Illinois');
    expect(url.searchParams.get('srsearch')).toContain('Sangamon');
    expect(url.searchParams.get('srsearch')).toContain('803226');
  });

  it('builds catalog item detail URLs and re-exports the exact functions from oauth.ts', () => {
    expect(buildCatalogItemRequestUrl('koha:513294', 'production')).toBe(
      'https://www.familysearch.org/service/search/catalog/item/513294'
    );
    expect(buildCatalogItemRequestUrl('513294', 'integration')).toBe(
      'https://integration.familysearch.org/service/search/catalog/item/513294'
    );
    expect(oauthBuildCatalogRequestUrl).toBe(buildCatalogRequestUrl);
    expect(oauthBuildCatalogItemRequestUrl).toBe(buildCatalogItemRequestUrl);
  });
});
