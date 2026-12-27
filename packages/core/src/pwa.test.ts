import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { KINLOOM_ICON_SIZES } from './brandkitSvg.js';
import { encodeIcoFromPngs } from './ico.js';
import {
  getPublicPwaAssetSpec,
  getPublicPwaRasterIconSpec,
  joinPwaBasePath,
  normalizePwaBaseUrl,
  PUBLIC_PWA_STATIC_ASSET_PATHS,
  PWA_NEVER_CACHE_PATH_PREFIXES,
  renderPrivacySafeServiceWorkerScript,
} from './pwa.js';

interface MockFetchEvent {
  request: {
    url: string;
    method: string;
    mode: string;
  };
  respondWith: ReturnType<typeof vi.fn>;
}

function createSwSandbox(script: string, fetchImpl: (req: unknown) => Promise<Response>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const skipWaiting = vi.fn();
  const claim = vi.fn(() => Promise.resolve());
  const forbiddenCaches = {
    open: vi.fn(() => {
      throw new Error('Privacy violation: Service Worker must never open Cache Storage');
    }),
  };

  const selfObj = {
    location: { origin: 'https://archive.example.test' },
    skipWaiting,
    clients: { claim },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners.set(type, handler);
    },
  };

  vm.runInNewContext(script, {
    self: selfObj,
    fetch: fetchImpl,
    caches: forbiddenCaches,
    URL,
    Response,
  });

  return { listeners, skipWaiting, claim, forbiddenCaches };
}

describe('standalone PWA primitives and privacy-safe service worker', () => {
  it('normalizes root and subpath baseUrls and joins asset paths cleanly', () => {
    expect(normalizePwaBaseUrl()).toBe('/');
    expect(normalizePwaBaseUrl('')).toBe('/');
    expect(normalizePwaBaseUrl('   ')).toBe('/');
    expect(normalizePwaBaseUrl('///')).toBe('/');
    expect(normalizePwaBaseUrl('/kinloom')).toBe('/kinloom/');
    expect(normalizePwaBaseUrl('/kinloom/')).toBe('/kinloom/');
    expect(normalizePwaBaseUrl('//kinloom//')).toBe('/kinloom/');
    expect(normalizePwaBaseUrl('org/kinloom')).toBe('/org/kinloom/');

    const manySlashes = `a${'/'.repeat(50_000)}b`;
    const startedAt = performance.now();
    expect(normalizePwaBaseUrl(manySlashes)).toBe(`/${manySlashes}/`);
    expect(performance.now() - startedAt).toBeLessThan(1_000);

    expect(joinPwaBasePath('/', '/icon-192.png')).toBe('/icon-192.png');
    expect(joinPwaBasePath('/kinloom', '/icon-192.png')).toBe('/kinloom/icon-192.png');
    expect(joinPwaBasePath('/kinloom/', 'site.webmanifest')).toBe('/kinloom/site.webmanifest');
  });

  it('defines canonical MIME types and headers for all 11 public PWA assets and rejects non-PWA paths', () => {
    expect(PUBLIC_PWA_STATIC_ASSET_PATHS).toEqual([
      '/site.webmanifest',
      '/sw.js',
      '/theme-init.js',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-512.png',
      '/apple-touch-icon.png',
      '/favicon.ico',
      '/favicon.svg',
      '/favicon-light.svg',
      '/favicon-dark.svg',
    ]);

    expect(getPublicPwaAssetSpec('/site.webmanifest')).toMatchObject({
      contentType: 'application/manifest+json',
      fallbackKind: 'manifest',
    });
    expect(getPublicPwaAssetSpec('/sw.js')).toMatchObject({
      contentType: 'application/javascript; charset=utf-8',
      cacheControl: 'no-cache',
      serviceWorkerAllowed: '/',
      fallbackKind: 'service_worker',
    });
    expect(getPublicPwaAssetSpec('/theme-init.js')).toMatchObject({
      contentType: 'application/javascript; charset=utf-8',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'theme_init',
    });
    expect(getPublicPwaAssetSpec('/icon-192.png')).toMatchObject({
      contentType: 'image/png',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'icon_192',
    });
    expect(getPublicPwaAssetSpec('/icon-512.png')).toMatchObject({
      contentType: 'image/png',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'icon_512',
    });
    expect(getPublicPwaAssetSpec('/icon-maskable-512.png')).toMatchObject({
      contentType: 'image/png',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'icon_maskable_512',
    });
    expect(getPublicPwaAssetSpec('/apple-touch-icon.png')).toMatchObject({
      contentType: 'image/png',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'apple_touch_icon',
    });
    expect(getPublicPwaAssetSpec('/favicon.ico')).toMatchObject({
      contentType: 'image/x-icon',
      cacheControl: 'public, max-age=86400',
      fallbackKind: 'favicon_ico',
    });
    expect(getPublicPwaAssetSpec('/favicon.svg')?.contentType).toBe('image/svg+xml; charset=utf-8');

    expect(getPublicPwaRasterIconSpec('icon_192')).toEqual({
      format: 'png',
      size: KINLOOM_ICON_SIZES.pwaSmall,
      variant: 'any',
    });
    expect(getPublicPwaRasterIconSpec('icon_512')).toEqual({
      format: 'png',
      size: KINLOOM_ICON_SIZES.pwaLarge,
      variant: 'any',
    });
    expect(getPublicPwaRasterIconSpec('icon_maskable_512')).toEqual({
      format: 'png',
      size: KINLOOM_ICON_SIZES.maskable,
      variant: 'maskable',
    });
    expect(getPublicPwaRasterIconSpec('apple_touch_icon')).toEqual({
      format: 'png',
      size: KINLOOM_ICON_SIZES.appleTouch,
      variant: 'apple',
    });
    expect(getPublicPwaRasterIconSpec('favicon_ico')).toEqual({
      format: 'ico',
      sizes: KINLOOM_ICON_SIZES.ico,
      variant: 'any',
    });
    expect(getPublicPwaRasterIconSpec('manifest')).toBeNull();
    expect(getPublicPwaRasterIconSpec('none')).toBeNull();

    expect(getPublicPwaAssetSpec('/api/bundle')).toBeNull();
    expect(getPublicPwaAssetSpec('/data/archive.json')).toBeNull();
    expect(getPublicPwaAssetSpec('toString')).toBeNull();
  });

  it('encodes multi-size PNG frames into a valid ICO Uint8Array using DataView', () => {
    expect(() => encodeIcoFromPngs([])).toThrow(RangeError);

    const png16 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const png32 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03]);
    const png256 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x04]);

    const ico = encodeIcoFromPngs([
      { size: 16, png: png16 },
      { size: 32, png: png32 },
      { size: 256, png: png256 },
    ]);

    expect(ico).toBeInstanceOf(Uint8Array);
    const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
    expect(view.getUint16(0, true)).toBe(0);
    expect(view.getUint16(2, true)).toBe(1);
    expect(view.getUint16(4, true)).toBe(3);

    // Entry 0 (16x16)
    expect(view.getUint8(6)).toBe(16);
    expect(view.getUint8(7)).toBe(16);
    expect(view.getUint32(6 + 8, true)).toBe(png16.byteLength);
    expect(view.getUint32(6 + 12, true)).toBe(6 + 3 * 16);

    // Entry 1 (32x32)
    expect(view.getUint8(22)).toBe(32);
    expect(view.getUint8(23)).toBe(32);
    expect(view.getUint32(22 + 8, true)).toBe(png32.byteLength);
    expect(view.getUint32(22 + 12, true)).toBe(6 + 3 * 16 + png16.byteLength);

    // Entry 2 (256x256 -> encoded as 0 in ICO header)
    expect(view.getUint8(38)).toBe(0);
    expect(view.getUint8(39)).toBe(0);
    expect(view.getUint32(38 + 8, true)).toBe(png256.byteLength);

    const firstOffset = view.getUint32(6 + 12, true);
    expect(ico.slice(firstOffset, firstOffset + png16.byteLength)).toEqual(png16);
  });

  it('generates a strictly privacy-safe sw.js that never writes to Cache Storage and passes through /api, /media, /data, and /sources', async () => {
    expect(PWA_NEVER_CACHE_PATH_PREFIXES).toEqual(['/api', '/media', '/data', '/sources']);

    const script = renderPrivacySafeServiceWorkerScript({
      baseUrl: '/kinloom/',
      siteTitle: 'Alder & <Oak> Archive',
    });

    // Static guarantee: zero Cache Storage mutation calls anywhere in the SW script.
    expect(script).not.toMatch(/\bcaches\.open\b/);
    expect(script).not.toMatch(/\.put\s*\(/);
    expect(script).not.toMatch(/\.addAll\s*\(/);
    expect(script).toContain('"/api"');
    expect(script).toContain('"/media"');
    expect(script).toContain('"/data"');
    expect(script).toContain('"/sources"');

    const onlineFetch = vi.fn(async () => new Response('<html>live</html>', { status: 200 }));
    const sandbox = createSwSandbox(script, onlineFetch);

    // Lifecycle: install calls skipWaiting(), activate calls clients.claim().
    sandbox.listeners.get('install')?.({});
    expect(sandbox.skipWaiting).toHaveBeenCalledTimes(1);

    const waitUntil = vi.fn();
    sandbox.listeners.get('activate')?.({ waitUntil });
    expect(sandbox.claim).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);

    const fetchHandler = sandbox.listeners.get('fetch');
    expect(fetchHandler).toBeTypeOf('function');

    // Protected paths, subpaths, mutations, cross-origin, and non-navigate subresources must bypass respondWith completely.
    const bypassedRequests = [
      { url: 'https://archive.example.test/api/bundle', method: 'GET', mode: 'cors' },
      { url: 'https://archive.example.test/api', method: 'GET', mode: 'navigate' },
      { url: 'https://archive.example.test/media/portrait.jpg', method: 'GET', mode: 'no-cors' },
      { url: 'https://archive.example.test/data/archive.json', method: 'GET', mode: 'cors' },
      { url: 'https://archive.example.test/sources/deed.pdf', method: 'GET', mode: 'navigate' },
      { url: 'https://archive.example.test/kinloom/api/auth/me', method: 'GET', mode: 'cors' },
      { url: 'https://archive.example.test/kinloom/data/archive.json', method: 'GET', mode: 'cors' },
      { url: 'https://archive.example.test/kinloom/media/scan.png', method: 'GET', mode: 'navigate' },
      { url: 'https://archive.example.test/person/arthur', method: 'POST', mode: 'cors' },
      { url: 'https://other.example.test/person/arthur', method: 'GET', mode: 'navigate' },
      { url: 'https://archive.example.test/assets/app.js', method: 'GET', mode: 'cors' },
    ];

    for (const req of bypassedRequests) {
      const event: MockFetchEvent = { request: req, respondWith: vi.fn() };
      fetchHandler?.(event);
      expect(event.respondWith, `Expected pass-through for ${req.method} ${req.url}`).not.toHaveBeenCalled();
    }

    // Online navigation forwards straight to fetch(request) without touching Cache Storage.
    const navOnlineEvent: MockFetchEvent = {
      request: { url: 'https://archive.example.test/kinloom/person/arthur', method: 'GET', mode: 'navigate' },
      respondWith: vi.fn(),
    };
    fetchHandler?.(navOnlineEvent);
    expect(navOnlineEvent.respondWith).toHaveBeenCalledTimes(1);
    const liveRes = (await navOnlineEvent.respondWith.mock.calls[0]?.[0]) as Response;
    expect(liveRes.status).toBe(200);
    expect(await liveRes.text()).toBe('<html>live</html>');
    expect(sandbox.forbiddenCaches.open).not.toHaveBeenCalled();

    // Offline navigation returns a 503 no-store HTML notice with escaped site title and zero Cache Storage access.
    const offlineSandbox = createSwSandbox(script, async () => {
      throw new TypeError('Failed to fetch');
    });
    const navOfflineEvent: MockFetchEvent = {
      request: { url: 'https://archive.example.test/kinloom/', method: 'GET', mode: 'navigate' },
      respondWith: vi.fn(),
    };
    offlineSandbox.listeners.get('fetch')?.(navOfflineEvent);
    expect(navOfflineEvent.respondWith).toHaveBeenCalledTimes(1);
    const offlineRes = (await navOfflineEvent.respondWith.mock.calls[0]?.[0]) as Response;
    expect(offlineRes.status).toBe(503);
    expect(offlineRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(offlineRes.headers.get('cache-control')).toBe('no-store');
    const offlineHtml = await offlineRes.text();
    expect(offlineHtml).toContain('Alder &amp; &lt;Oak&gt; Archive');
    expect(offlineHtml).toContain('viewport-fit=cover');
    expect(offlineSandbox.forbiddenCaches.open).not.toHaveBeenCalled();
  });

  it('defaults site title to Kinloom and accents to #7A4612 / #D89C56 when omitted or blank', () => {
    const script = renderPrivacySafeServiceWorkerScript({ siteTitle: '   ' });
    expect(script).toContain('<title>Offline | Kinloom</title>');
    expect(script).toContain('--accent:#7A4612}');
    expect(script).toContain('--accent:#D89C56}}');
  });

  it('wires custom accent and accentDark into the sw.js offline notice with contrast-safe dark fallback and hex validation', () => {
    const explicitBoth = renderPrivacySafeServiceWorkerScript({
      siteTitle: 'Alder Family Archive',
      accent: '#2f5245',
      accentDark: '#6fb99e',
    });
    expect(explicitBoth).toContain('--accent:#2F5245}');
    expect(explicitBoth).toContain('--accent:#6FB99E}}');

    const derivedDark = renderPrivacySafeServiceWorkerScript({
      siteTitle: 'Alder Family Archive',
      accent: '#2F5245',
    });
    expect(derivedDark).toContain('--accent:#2F5245}');
    expect(derivedDark).not.toContain('--accent:#D89C56}}');

    const invalidHex = renderPrivacySafeServiceWorkerScript({
      siteTitle: 'Alder Family Archive',
      accent: '#000;background:red',
      accentDark: 'not-a-hex',
    });
    expect(invalidHex).toContain('--accent:#7A4612}');
    expect(invalidHex).toContain('--accent:#D89C56}}');
  });

  it('intercepts same-origin POST share-target into ephemeral IndexedDB, redirects 303, never touches Cache Storage, and clears on CLEAR_SHARE_INTAKE', async () => {
    const records = new Map<string, Record<string, unknown>>();
    const mockIndexedDb = {
      open: vi.fn(() => {
        const req: {
          result?: unknown;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: () => void;
        } = {};
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: vi.fn(),
          close: vi.fn(),
          transaction: () => {
            const tx: {
              objectStore: () => unknown;
              oncomplete?: () => void;
              onerror?: () => void;
            } = {
              objectStore: () => ({
                openCursor: () => {
                  const cursorReq: { result?: unknown; onsuccess?: () => void } = {};
                  const entries = Array.from(records.entries());
                  let idx = 0;
                  const advance = () => {
                    if (idx >= entries.length) {
                      cursorReq.result = null;
                      cursorReq.onsuccess?.();
                      return;
                    }
                    const current = entries[idx++];
                    if (!current) return;
                    const [key, value] = current;
                    cursorReq.result = {
                      key,
                      value,
                      delete: () => {
                        records.delete(key);
                      },
                      continue: () => {
                        queueMicrotask(advance);
                      },
                    };
                    cursorReq.onsuccess?.();
                  };
                  queueMicrotask(advance);
                  return cursorReq;
                },
                add: (rec: Record<string, unknown>) => {
                  records.set(String(rec['token']), rec);
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                },
                clear: () => {
                  records.clear();
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                },
              }),
            };
            return tx;
          },
        };
        req.result = db;
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      }),
    };

    const script = renderPrivacySafeServiceWorkerScript({ baseUrl: '/kinloom/' });
    const listeners = new Map<string, (event: unknown) => void>();
    const forbiddenCaches = {
      open: vi.fn(() => {
        throw new Error('Privacy violation: Service Worker must never open Cache Storage');
      }),
    };
    const selfObj = {
      location: { origin: 'https://archive.example.test' },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(() => Promise.resolve()) },
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        listeners.set(type, handler);
      },
    };

    vm.runInNewContext(script, {
      self: selfObj,
      fetch: vi.fn(),
      caches: forbiddenCaches,
      indexedDB: mockIndexedDb,
      crypto: globalThis.crypto,
      URL,
      Response,
    });

    const fetchHandler = listeners.get('fetch');
    const messageHandler = listeners.get('message');
    expect(fetchHandler).toBeTypeOf('function');
    expect(messageHandler).toBeTypeOf('function');

    // Seed an expired entry to verify automatic pruning on write.
    records.set('expired-token', { token: 'expired-token', createdAt: 1, expiresAt: 2 });

    const photo = new File([new Uint8Array([1, 2, 3])], 'porch-1954.jpg', { type: 'image/jpeg' });
    const formData = new FormData();
    formData.set('title', 'Grandma on the porch');
    formData.set('text', 'Summer 1954');
    formData.append('media', photo);

    const postEvent = {
      request: {
        url: 'https://archive.example.test/kinloom/share-target',
        method: 'POST',
        mode: 'navigate',
        formData: async () => formData,
      },
      respondWith: vi.fn(),
    };
    fetchHandler?.(postEvent);
    expect(postEvent.respondWith).toHaveBeenCalledTimes(1);
    const redirectRes = (await postEvent.respondWith.mock.calls[0]?.[0]) as Response;
    expect(redirectRes.status).toBe(303);
    expect(redirectRes.headers.get('cache-control')).toBe('no-store');
    const location = redirectRes.headers.get('location') ?? '';
    expect(location.startsWith('/kinloom/share-target?handoff=')).toBe(true);
    const token = decodeURIComponent(location.split('handoff=')[1] ?? '');
    expect(token.length).toBeGreaterThan(8);
    expect(records.has('expired-token')).toBe(false);
    expect(records.has(token)).toBe(true);
    const stored = records.get(token);
    expect(stored?.['title']).toBe('Grandma on the porch');
    expect(stored?.['text']).toBe('Summer 1954');
    expect(Array.isArray(stored?.['files'])).toBe(true);
    expect((stored?.['files'] as File[] | undefined)?.[0]?.name).toBe('porch-1954.jpg');
    expect(forbiddenCaches.open).not.toHaveBeenCalled();

    // Cross-origin POST share-target must be ignored.
    const crossOriginPost = {
      request: {
        url: 'https://other.example.test/kinloom/share-target',
        method: 'POST',
        mode: 'navigate',
      },
      respondWith: vi.fn(),
    };
    fetchHandler?.(crossOriginPost);
    expect(crossOriginPost.respondWith).not.toHaveBeenCalled();

    // Cross-origin CLEAR_SHARE_INTAKE message must be ignored.
    const crossOriginPort = vi.fn();
    messageHandler?.({
      origin: 'https://other.example.test',
      data: { type: 'CLEAR_SHARE_INTAKE' },
      ports: [{ postMessage: crossOriginPort }],
    });
    expect(records.size).toBe(1);
    expect(crossOriginPort).not.toHaveBeenCalled();

    // Same-origin CLEAR_SHARE_INTAKE message purges all records and notifies port.
    const portPostMessage = vi.fn();
    let clearPromise: Promise<void> | undefined;
    messageHandler?.({
      origin: 'https://archive.example.test',
      data: { type: 'CLEAR_SHARE_INTAKE' },
      ports: [{ postMessage: portPostMessage }],
      waitUntil: (p: Promise<void>) => {
        clearPromise = p;
      },
    });
    await clearPromise;
    expect(records.size).toBe(0);
    expect(portPostMessage).toHaveBeenCalledWith({ ok: true });

    // Sanitize control characters, bound string length and file count, and reject oversized files before writing to IndexedDB.
    const oversizedFormData = new FormData();
    oversizedFormData.set('title', 'Too big');
    const hugeFakeFile = {
      name: 'huge.mp4',
      size: 101 * 1024 * 1024,
      arrayBuffer: async () => new ArrayBuffer(0),
    };
    const oversizedEvent = {
      request: {
        url: 'https://archive.example.test/kinloom/share-target',
        method: 'POST',
        mode: 'navigate',
        formData: async () => ({
          getAll: () => [hugeFakeFile],
          get: (k: string) => (k === 'title' ? 'Too big' : null),
          values: () => [hugeFakeFile][Symbol.iterator](),
        }),
      },
      respondWith: vi.fn(),
    };
    fetchHandler?.(oversizedEvent);
    const oversizedRes = (await oversizedEvent.respondWith.mock.calls[0]?.[0]) as Response;
    expect(oversizedRes.status).toBe(303);
    expect(oversizedRes.headers.get('location')).toBe('/kinloom/share-target?handoff=too-large');
    expect(oversizedRes.headers.get('cache-control')).toBe('no-store');
    expect(records.size).toBe(0);

    // Control characters stripped, strings bounded to 2000 chars, file count capped at 10.
    const noisyFiles = Array.from(
      { length: 12 },
      (_, idx) => new File([new Uint8Array([idx])], `photo-${idx}.jpg`, { type: 'image/jpeg' })
    );
    const noisyFormData = new FormData();
    noisyFormData.set('title', `Hello\u0000\u0007World\n${'x'.repeat(2500)}`);
    for (const file of noisyFiles) {
      noisyFormData.append('media', file);
    }
    const noisyEvent = {
      request: {
        url: 'https://archive.example.test/kinloom/share-target',
        method: 'POST',
        mode: 'navigate',
        formData: async () => noisyFormData,
      },
      respondWith: vi.fn(),
    };
    fetchHandler?.(noisyEvent);
    const noisyRes = (await noisyEvent.respondWith.mock.calls[0]?.[0]) as Response;
    const noisyToken = decodeURIComponent(
      (noisyRes.headers.get('location') ?? '').split('handoff=')[1] ?? ''
    );
    const noisyStored = records.get(noisyToken);
    expect(String(noisyStored?.['title'] ?? '').length).toBeLessThanOrEqual(2000);
    expect(String(noisyStored?.['title'] ?? '')).toMatch(/^Hello World x+/);
    expect((noisyStored?.['files'] as File[] | undefined)?.length).toBe(10);

    // Activate event prunes expired records from IndexedDB.
    records.set('stale-on-activate', { token: 'stale-on-activate', createdAt: 1, expiresAt: 2 });
    let activatePromise: Promise<unknown> | undefined;
    listeners.get('activate')?.({
      waitUntil: (p: Promise<unknown>) => {
        activatePromise = p;
      },
    });
    // Ensure cursor completion fires oncomplete in this mock when no add/clear is queued.
    await Promise.race([activatePromise, new Promise((r) => setTimeout(r, 20))]);
    expect(records.has('stale-on-activate')).toBe(false);
    expect(records.has(noisyToken)).toBe(true);
  });
});
