import { describe, expect, it, vi } from 'vitest';
import { createRecordContext } from '../../runtime/types.js';
import { createBrowserMediaHandlers, fetchImageMetaJson } from './browserMediaHandlers.js';
import type { BrowserSessionRunner } from './browserSession.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';

function makeResponse(
  body: string | Buffer,
  url: string,
  status = 200,
  contentType = 'application/json'
): HeadedBrowserFetchResponse {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  return {
    status,
    url,
    contentType,
    bodyBase64: buf.toString('base64'),
  };
}

function makeSession(options: {
  readonly fetchInContext: HeadedBrowserHandle['fetchInContext'];
  readonly nodeFetch?: typeof fetch;
}): { readonly session: BrowserSessionRunner; readonly handle: HeadedBrowserHandle } {
  const ctx = createRecordContext({
    io: { stdout: () => undefined, stderr: () => undefined },
    env: {},
    cwd: process.cwd(),
    fetchImpl: options.nodeFetch,
    sleepFn: async () => undefined,
    nowMs: () => 1_750_000_000_000,
  });
  const handle: HeadedBrowserHandle = {
    kind: 'persistent',
    goto: async (url) => ({ url, html: '<html><body>Media</body></html>' }),
    currentState: async () => ({
      url: 'https://www.familysearch.org/tree/overview',
      html: '<html><body>Media</body></html>',
    }),
    fetchInContext: options.fetchInContext,
    close: async () => undefined,
  };
  const session: BrowserSessionRunner = {
    env: 'production',
    endpoints: FAMILYSEARCH_ENDPOINTS.production,
    timeoutMs: 5_000,
    retryOpts: { sleepFn: ctx.sleepFn, nowMs: ctx.nowMs },
    ctx,
    overrides: undefined,
    withSession: async (fn) => fn(),
    withAuthenticatedPage: async (fn) => fn(handle),
    fetchJsonViaBrowser: async (_h, url) => {
      const res = await handle.fetchInContext(url, 'application/json', 5_000);
      return JSON.parse(Buffer.from(res.bodyBase64, 'base64').toString('utf8'));
    },
  };
  return { session, handle };
}

describe('browserMediaHandlers', () => {
  it('fetchImageMetaJson maps 403, 404, 410, 401, 429, 500, 204, and invalid JSON accurately', async () => {
    const url = 'https://www.familysearch.org/das/v2/dgs:004000001/children';

    const expectErrorCode = async (status: number, body: string, expectedCode: string, responseUrl = url) => {
      const { session, handle } = makeSession({
        fetchInContext: async () => makeResponse(body, responseUrl, status),
      });
      await expect(
        fetchImageMetaJson(session, handle, url, 'application/json', '004000001')
      ).rejects.toMatchObject({ errorCode: expectedCode });
    };

    await expectErrorCode(403, '{"error":"restricted"}', 'IMAGE_RESTRICTED');
    await expectErrorCode(404, 'Not found', 'NOT_FOUND');
    await expectErrorCode(410, 'Retired', 'NOT_FOUND');
    await expectErrorCode(401, 'Unauthorized', 'SESSION_EXPIRED');
    await expectErrorCode(429, 'Too many requests', 'RATE_LIMITED');
    await expectErrorCode(500, 'Server error', 'TRANSPORT_ERROR');
    await expectErrorCode(200, '{invalid-json', 'TRANSPORT_ERROR');

    const { session: emptySession, handle: emptyHandle } = makeSession({
      fetchInContext: async () => makeResponse('', url, 204),
    });
    expect(await fetchImageMetaJson(emptySession, emptyHandle, url, 'application/json', '004000001')).toEqual(
      {}
    );
  });

  it('downloadMemory downloads cross-origin artifacts directly via Node HTTP without browser context', async () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const browserFetchSpy = vi.fn<HeadedBrowserHandle['fetchInContext']>();
    const nodeFetch: typeof fetch = async () =>
      new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });

    const { session } = makeSession({
      fetchInContext: browserFetchSpy,
      nodeFetch,
    });
    const handlers = createBrowserMediaHandlers(session);

    const downloaded = await handlers.downloadMemory(
      'https://sg30p0.familysearch.org/service/records/storage/dascloud/patron/v2/TH-1/dist.jpg'
    );
    expect(downloaded.bytes).toEqual(jpegBytes);
    expect(downloaded.contentType).toBe('image/jpeg');
    expect(browserFetchSpy).not.toHaveBeenCalled();
  });

  it('getFilm resolves DGS film frames via fetchImageMetaJson', async () => {
    const { session } = makeSession({
      fetchInContext: async (url) =>
        makeResponse(
          JSON.stringify({
            id: 'dgs:004000001',
            children: [
              {
                apid: '3:1:33SQ-GY1B-9X1',
                name: '004000001_00001',
                order: 1,
              },
            ],
          }),
          url
        ),
    });
    const handlers = createBrowserMediaHandlers(session);

    const film = await handlers.getFilm('004000001', { start: 1, limit: 5 });
    expect(film.dgs_number).toBe('004000001');
    expect(film.transport).toBe('browser');
    expect(film.frames).toHaveLength(1);
  });
});
