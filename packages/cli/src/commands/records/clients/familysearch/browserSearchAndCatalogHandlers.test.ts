import { describe, expect, it, vi } from 'vitest';
import { createRecordContext } from '../../runtime/types.js';
import { GEDCOMX_ATOM_ACCEPT, GEDCOMX_JSON_ACCEPT, SERVICE_JSON_ACCEPT } from './browserFetch.js';
import { createBrowserSearchAndCatalogHandlers } from './browserSearchAndCatalogHandlers.js';
import type { BrowserSessionRunner } from './browserSession.js';
import { FAMILYSEARCH_ENDPOINTS, type HeadedBrowserHandle } from './types.js';

function makeSession(fetchJsonImpl: BrowserSessionRunner['fetchJsonViaBrowser']): BrowserSessionRunner {
  const ctx = createRecordContext({
    io: { stdout: () => undefined, stderr: () => undefined },
    env: {},
    cwd: process.cwd(),
    sleepFn: async () => undefined,
    nowMs: () => Date.UTC(2026, 0, 1),
  });
  const handle: HeadedBrowserHandle = {
    kind: 'persistent',
    goto: async (url) => ({ url, html: '<html><body>Search</body></html>' }),
    currentState: async () => ({
      url: 'https://www.familysearch.org/tree/overview',
      html: '<html><body>Search</body></html>',
    }),
    fetchInContext: async () => ({
      status: 200,
      url: 'https://www.familysearch.org',
      contentType: 'application/json',
      bodyBase64: '',
    }),
    close: async () => undefined,
  };
  return {
    env: 'production',
    endpoints: FAMILYSEARCH_ENDPOINTS.production,
    timeoutMs: 5_000,
    retryOpts: { sleepFn: ctx.sleepFn, nowMs: ctx.nowMs },
    ctx,
    overrides: undefined,
    withSession: async (fn) => fn(),
    withAuthenticatedPage: async (fn) => fn(handle),
    fetchJsonViaBrowser: fetchJsonImpl,
  };
}

describe('browserSearchAndCatalogHandlers', () => {
  it('search routes tree scope to /platform/tree/search with GEDCOMX Atom accept and records scope to /service/search/hr/v2/personas', async () => {
    const calls: Array<{
      readonly url: string;
      readonly accept: string;
      readonly allowNoContent?: boolean | undefined;
    }> = [];
    const handlers = createBrowserSearchAndCatalogHandlers(
      makeSession(async (_handle, url, accept, allowNoContent) => {
        calls.push({ url, accept, allowNoContent });
        return { entries: [] };
      })
    );

    const treeRes = await handlers.search({ scope: 'tree', surname: 'Jones', limit: 5 });
    expect(treeRes.transport).toBe('browser');
    expect(calls[0]?.url).toContain('/platform/tree/search?');
    expect(calls[0]?.accept).toBe(GEDCOMX_ATOM_ACCEPT);
    expect(calls[0]?.allowNoContent).toBe(true);

    const recRes = await handlers.search({ scope: 'records', surname: 'Jones', limit: 5 });
    expect(recRes.transport).toBe('browser');
    expect(calls[1]?.url).toContain('/service/search/hr/v2/personas?');
    expect(calls[1]?.accept).toBe(SERVICE_JSON_ACCEPT);
    expect(calls[1]?.allowNoContent).toBe(true);
  });

  it('getRecord fetches GEDCOMX JSON for normalized ARK and returns browser-tagged record result', async () => {
    const fetchSpy = vi.fn<BrowserSessionRunner['fetchJsonViaBrowser']>(async () => ({
      persons: [
        {
          id: 'P1',
          principal: true,
          names: [{ nameForms: [{ fullText: 'Sidney Jones' }] }],
        },
      ],
    }));
    const handlers = createBrowserSearchAndCatalogHandlers(makeSession(fetchSpy));

    const record = await handlers.getRecord('ark:/61903/1:1:6FSN-25CP');
    expect(record.ark).toBe('ark:/61903/1:1:6FSN-25CP');
    expect(record.transport).toBe('browser');
    expect(record.principal_name).toBe('Sidney Jones');
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.anything(),
      'https://www.familysearch.org/platform/records/personas/6FSN-25CP',
      GEDCOMX_JSON_ACCEPT
    );
  });

  it('searchCatalog and getCatalogItem use catalogUrls builders and normalize results', async () => {
    const seenUrls: string[] = [];
    const handlers = createBrowserSearchAndCatalogHandlers(
      makeSession(async (_handle, url) => {
        seenUrls.push(url);
        if (url.includes('/service/search/catalog/v2/search')) {
          return { searchHits: [], totalHits: 0 };
        }
        return { id: '513294', title: 'Springfield County Deeds' };
      })
    );

    const catalogRes = await handlers.searchCatalog({ place: 'Illinois', wiki: false, limit: 5 });
    expect(catalogRes.transport).toBe('browser');
    expect(seenUrls[0]).toContain('/service/search/catalog/v2/search?');

    const itemRes = await handlers.getCatalogItem('koha:513294');
    expect(itemRes.id).toBe('513294');
    expect(itemRes.transport).toBe('browser');
    expect(seenUrls[1]).toBe('https://www.familysearch.org/service/search/catalog/item/513294');
  });
});
