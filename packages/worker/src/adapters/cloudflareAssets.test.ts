import { describe, expect, it } from 'vitest';
import type { Fetcher } from '../types.js';
import { createCloudflareAssetHandler } from './cloudflareAssets.js';

interface TrackedResponse {
  response: Response;
  isCancelled: () => boolean;
}

function createTrackedResponse(
  body: string | null,
  init: ResponseInit,
  options?: { readonly cancelError?: Error }
): TrackedResponse {
  let cancelled = false;
  if (body === null) {
    return {
      response: new Response(null, init),
      isCancelled: () => cancelled,
    };
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
    cancel() {
      cancelled = true;
      if (options?.cancelError) {
        return Promise.reject(options.cancelError);
      }
      return undefined;
    },
  });

  return {
    response: new Response(stream, init),
    isCancelled: () => cancelled,
  };
}

function getRequestPath(input: string | URL | Request): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(raw).pathname;
}

describe('createCloudflareAssetHandler', () => {
  it('cancels discarded directRes body when a static-extension path returns HTML or 404', async () => {
    const htmlNotFound = createTrackedResponse('<html>SPA</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const missingAsset = createTrackedResponse('missing', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
    const nullBodyMissing = createTrackedResponse(null, { status: 404 });

    const assets: Fetcher = {
      async fetch(input) {
        const pathname = getRequestPath(input);
        if (pathname === '/assets/app.js') {
          return htmlNotFound.response;
        }
        if (pathname === '/assets/style.css') {
          return missingAsset.response;
        }
        return nullBodyMissing.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);

    const htmlRes = await handler.fetch(new Request('https://archive.example.com/assets/app.js'));
    expect(htmlRes.status).toBe(404);
    expect(await htmlRes.text()).toBe('Not Found');
    expect(htmlNotFound.isCancelled()).toBe(true);

    const cssRes = await handler.fetch(new Request('https://archive.example.com/assets/style.css'));
    expect(cssRes.status).toBe(404);
    expect(await cssRes.text()).toBe('Not Found');
    expect(missingAsset.isCancelled()).toBe(true);

    const nullRes = await handler.fetch(new Request('http://archive.example.com/assets/empty.png'));
    expect(nullRes.status).toBe(404);
    expect(await nullRes.text()).toBe('Not Found');
    expect(nullBodyMissing.isCancelled()).toBe(false);
  });

  it('cancels discarded 404 directRes before falling back to /index.html and keeps returned indexRes intact', async () => {
    const direct404 = createTrackedResponse('not found', { status: 404 });
    const index200 = createTrackedResponse('<!doctype html><title>Archive</title>', {
      status: 200,
    });

    const assets: Fetcher = {
      async fetch(input) {
        const pathname = getRequestPath(input);
        if (pathname === '/index.html') {
          return index200.response;
        }
        return direct404.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);
    const res = await handler.fetch(new Request('https://archive.example.com/person/sidney-jones'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(direct404.isCancelled()).toBe(true);
    expect(index200.isCancelled()).toBe(false);
    expect(await res.text()).toBe('<!doctype html><title>Archive</title>');
  });

  it('preserves existing content-type on /index.html fallback without cancelling the body', async () => {
    const direct404 = createTrackedResponse('missing', { status: 404 });
    const index200 = createTrackedResponse('<!doctype html><main>OK</main>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

    const assets: Fetcher = {
      async fetch(input) {
        return getRequestPath(input) === '/index.html' ? index200.response : direct404.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);
    const res = await handler.fetch(new Request('https://archive.example.com/places'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(direct404.isCancelled()).toBe(true);
    expect(index200.isCancelled()).toBe(false);
    expect(await res.text()).toBe('<!doctype html><main>OK</main>');
  });

  it('cancels both discarded 404 directRes and non-ok indexRes bodies', async () => {
    const direct404 = createTrackedResponse('missing', { status: 404 });
    const index500 = createTrackedResponse('server error', { status: 500 });

    const assets: Fetcher = {
      async fetch(input) {
        return getRequestPath(input) === '/index.html' ? index500.response : direct404.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);
    const res = await handler.fetch(new Request('https://archive.example.com/time'));

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
    expect(direct404.isCancelled()).toBe(true);
    expect(index500.isCancelled()).toBe(true);
  });

  it('swallows body cancellation rejections when discarding responses', async () => {
    const rejectingDirect = createTrackedResponse(
      'missing',
      { status: 404 },
      { cancelError: new Error('stream already closed') }
    );
    const rejectingIndex = createTrackedResponse(
      'bad gateway',
      { status: 502 },
      { cancelError: new Error('stream reset') }
    );

    const assets: Fetcher = {
      async fetch(input) {
        return getRequestPath(input) === '/index.html' ? rejectingIndex.response : rejectingDirect.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);
    const res = await handler.fetch(new Request('https://archive.example.com/tree'));

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
    expect(rejectingDirect.isCancelled()).toBe(true);
    expect(rejectingIndex.isCancelled()).toBe(true);
  });

  it('does not cancel valid 200 directRes bodies for static assets or SPA routes', async () => {
    const jsAsset = createTrackedResponse('console.log("ok");', {
      status: 200,
      headers: { 'content-type': 'application/javascript; charset=utf-8' },
    });
    const route200 = createTrackedResponse('<h1>Home</h1>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

    const assets: Fetcher = {
      async fetch(input) {
        return getRequestPath(input) === '/assets/main.js' ? jsAsset.response : route200.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets);

    const assetRes = await handler.fetch(new Request('https://archive.example.com/assets/main.js'));
    expect(assetRes.status).toBe(200);
    expect(jsAsset.isCancelled()).toBe(false);
    expect(await assetRes.text()).toBe('console.log("ok");');

    const homeRes = await handler.fetch(new Request('https://archive.example.com/'));
    expect(homeRes.status).toBe(200);
    expect(route200.isCancelled()).toBe(false);
    expect(await homeRes.text()).toBe('<h1>Home</h1>');
  });

  it('cancels invalid PWA asset responses while leaving valid PWA responses intact', async () => {
    const invalidManifest = createTrackedResponse('<html>not manifest</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const validSw = createTrackedResponse('self.addEventListener("fetch", () => {});', {
      status: 200,
      headers: { 'content-type': 'application/javascript; charset=utf-8' },
    });

    const assets: Fetcher = {
      async fetch(input) {
        return getRequestPath(input) === '/site.webmanifest' ? invalidManifest.response : validSw.response;
      },
    };

    const handler = createCloudflareAssetHandler(assets, { siteConfig: null });

    const manifestRes = await handler.fetch(new Request('https://archive.example.com/site.webmanifest'));
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');
    expect(invalidManifest.isCancelled()).toBe(true);

    const swRes = await handler.fetch(new Request('https://archive.example.com/sw.js'));
    expect(swRes.status).toBe(200);
    expect(validSw.isCancelled()).toBe(false);
    expect(await swRes.text()).toBe('self.addEventListener("fetch", () => {});');
  });

  it('returns 404 without calling assets for reserved prefixes or missing assets binding', async () => {
    let fetchCount = 0;
    const assets: Fetcher = {
      async fetch() {
        fetchCount += 1;
        return new Response('should not run', { status: 200 });
      },
    };

    const withAssets = createCloudflareAssetHandler(assets);
    for (const path of [
      '/api',
      '/api/health',
      '/media',
      '/media/photo.jpg',
      '/sources',
      '/sources/doc.pdf',
    ]) {
      const res = await withAssets.fetch(new Request(`https://archive.example.com${path}`));
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('Not Found');
    }
    expect(fetchCount).toBe(0);

    const withoutAssets = createCloudflareAssetHandler(undefined);
    const missingRoute = await withoutAssets.fetch(new Request('https://archive.example.com/places'));
    expect(missingRoute.status).toBe(404);

    const missingIco = await withoutAssets.fetch(new Request('https://archive.example.com/favicon.ico'));
    expect(missingIco.status).toBe(404);

    const headFavicon = await withoutAssets.fetch(
      new Request('https://archive.example.com/favicon.svg', { method: 'HEAD' })
    );
    expect(headFavicon.status).toBe(200);
    expect(headFavicon.headers.get('content-type')).toContain('image/svg+xml');
  });
});
