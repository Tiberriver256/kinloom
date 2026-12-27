import {
  type BrandIconVariant,
  deriveDarkModeFaviconAccent,
  escapeXml,
  KINLOOM_BRAND_PALETTE,
  KINLOOM_ICON_SIZES,
  normalizeHex,
} from './brandkitSvg.js';

export type PublicPwaAssetPath =
  | '/site.webmanifest'
  | '/sw.js'
  | '/theme-init.js'
  | '/icon-192.png'
  | '/icon-512.png'
  | '/icon-maskable-512.png'
  | '/apple-touch-icon.png'
  | '/favicon.ico'
  | '/favicon.svg'
  | '/favicon-light.svg'
  | '/favicon-dark.svg';

export type PublicPwaRasterIconFallbackKind =
  'icon_192' | 'icon_512' | 'icon_maskable_512' | 'apple_touch_icon' | 'favicon_ico';

export type PublicPwaAssetFallbackKind =
  | 'manifest'
  | 'service_worker'
  | 'theme_init'
  | PublicPwaRasterIconFallbackKind
  | 'favicon_adaptive'
  | 'favicon_light'
  | 'favicon_dark'
  | 'none';

export type PublicPwaRasterIconSpec =
  | {
      readonly format: 'png';
      readonly size: number;
      readonly variant: BrandIconVariant;
    }
  | {
      readonly format: 'ico';
      readonly sizes: readonly number[];
      readonly variant: BrandIconVariant;
    };

export const PUBLIC_PWA_RASTER_ICON_SPECS: Readonly<
  Record<PublicPwaRasterIconFallbackKind, PublicPwaRasterIconSpec>
> = {
  icon_192: {
    format: 'png',
    size: KINLOOM_ICON_SIZES.pwaSmall,
    variant: 'any',
  },
  icon_512: {
    format: 'png',
    size: KINLOOM_ICON_SIZES.pwaLarge,
    variant: 'any',
  },
  icon_maskable_512: {
    format: 'png',
    size: KINLOOM_ICON_SIZES.maskable,
    variant: 'maskable',
  },
  apple_touch_icon: {
    format: 'png',
    size: KINLOOM_ICON_SIZES.appleTouch,
    variant: 'apple',
  },
  favicon_ico: {
    format: 'ico',
    sizes: KINLOOM_ICON_SIZES.ico,
    variant: 'any',
  },
};

export function getPublicPwaRasterIconSpec(
  fallbackKind: PublicPwaAssetFallbackKind
): PublicPwaRasterIconSpec | null {
  if (!Object.hasOwn(PUBLIC_PWA_RASTER_ICON_SPECS, fallbackKind)) {
    return null;
  }
  return PUBLIC_PWA_RASTER_ICON_SPECS[fallbackKind as PublicPwaRasterIconFallbackKind];
}

export interface PublicPwaAssetSpec {
  readonly path: PublicPwaAssetPath;
  readonly contentType: string;
  readonly cacheControl: string;
  readonly serviceWorkerAllowed?: string;
  readonly fallbackKind: PublicPwaAssetFallbackKind;
}

export const PUBLIC_PWA_STATIC_ASSET_SPECS: Readonly<Record<PublicPwaAssetPath, PublicPwaAssetSpec>> = {
  '/site.webmanifest': {
    path: '/site.webmanifest',
    contentType: 'application/manifest+json',
    cacheControl: 'public, max-age=3600',
    fallbackKind: 'manifest',
  },
  '/sw.js': {
    path: '/sw.js',
    contentType: 'application/javascript; charset=utf-8',
    cacheControl: 'no-cache',
    serviceWorkerAllowed: '/',
    fallbackKind: 'service_worker',
  },
  '/theme-init.js': {
    path: '/theme-init.js',
    contentType: 'application/javascript; charset=utf-8',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'theme_init',
  },
  '/icon-192.png': {
    path: '/icon-192.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'icon_192',
  },
  '/icon-512.png': {
    path: '/icon-512.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'icon_512',
  },
  '/icon-maskable-512.png': {
    path: '/icon-maskable-512.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'icon_maskable_512',
  },
  '/apple-touch-icon.png': {
    path: '/apple-touch-icon.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'apple_touch_icon',
  },
  '/favicon.ico': {
    path: '/favicon.ico',
    contentType: 'image/x-icon',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'favicon_ico',
  },
  '/favicon.svg': {
    path: '/favicon.svg',
    contentType: 'image/svg+xml; charset=utf-8',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'favicon_adaptive',
  },
  '/favicon-light.svg': {
    path: '/favicon-light.svg',
    contentType: 'image/svg+xml; charset=utf-8',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'favicon_light',
  },
  '/favicon-dark.svg': {
    path: '/favicon-dark.svg',
    contentType: 'image/svg+xml; charset=utf-8',
    cacheControl: 'public, max-age=86400',
    fallbackKind: 'favicon_dark',
  },
};

export const PUBLIC_PWA_STATIC_ASSET_PATHS: readonly PublicPwaAssetPath[] = Object.keys(
  PUBLIC_PWA_STATIC_ASSET_SPECS
) as PublicPwaAssetPath[];

export function getPublicPwaAssetSpec(pathname: string): PublicPwaAssetSpec | null {
  if (!Object.hasOwn(PUBLIC_PWA_STATIC_ASSET_SPECS, pathname)) {
    return null;
  }
  return PUBLIC_PWA_STATIC_ASSET_SPECS[pathname as PublicPwaAssetPath];
}

export const PWA_NEVER_CACHE_PATH_PREFIXES = ['/api', '/media', '/data', '/sources'] as const;

export const PWA_SHARE_TARGET_PATH = '/share-target';
export const PWA_SHARE_TARGET_HANDOFF_PARAM = 'handoff';
export const PWA_SHARE_TARGET_FIELD_NAME = 'media';
export const PWA_SHARE_INTAKE_DB_NAME = 'kinloom-share-intake';
export const PWA_SHARE_INTAKE_STORE_NAME = 'kinloom-share-intake';
export const PWA_SHARE_INTAKE_TTL_MS = 5 * 60 * 1000;
export const PWA_SHARE_INTAKE_MAX_FILES = 10;
export const PWA_SHARE_INTAKE_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const PWA_SHARE_INTAKE_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const PWA_SHARE_INTAKE_MAX_STRING_LENGTH = 2000;
export const PWA_CLEAR_SHARE_INTAKE_MESSAGE = 'CLEAR_SHARE_INTAKE';

export const PWA_SHARE_TARGET_ACCEPT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
] as const;

/**
 * Normalizes a PWA base path (root `/` or subpath `/kinloom/`) with both leading and trailing slashes.
 */
export function normalizePwaBaseUrl(raw?: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return '/';
  }
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === '/') {
    start += 1;
  }
  while (end > start && trimmed[end - 1] === '/') {
    end -= 1;
  }
  if (start === end) {
    return '/';
  }
  return `/${trimmed.slice(start, end)}/`;
}

export function joinPwaBasePath(baseUrl: string | undefined, assetPath: string): string {
  const base = normalizePwaBaseUrl(baseUrl);
  const relative = assetPath.replace(/^\/+/, '');
  return `${base}${relative}`;
}

const DEFAULT_OFFLINE_ACCENT_LIGHT = KINLOOM_BRAND_PALETTE.ochre;
const DEFAULT_OFFLINE_ACCENT_DARK = '#D89C56';
const OFFLINE_DARK_CARD_BG = '#1F1D1A';

export interface RenderPrivacySafeServiceWorkerOptions {
  readonly baseUrl?: string;
  readonly siteTitle?: string;
  readonly accent?: string;
  readonly accentDark?: string;
}

function buildOfflineNoticeHtml(options: {
  readonly siteTitle: string;
  readonly accent?: string | undefined;
  readonly accentDark?: string | undefined;
}): string {
  const escapedTitle = escapeXml(options.siteTitle.trim() || 'Kinloom');
  const accentLight = normalizeHex(options.accent, DEFAULT_OFFLINE_ACCENT_LIGHT);
  const fallbackDark =
    accentLight === DEFAULT_OFFLINE_ACCENT_LIGHT
      ? DEFAULT_OFFLINE_ACCENT_DARK
      : deriveDarkModeFaviconAccent(accentLight, OFFLINE_DARK_CARD_BG);
  const accentDark = normalizeHex(options.accentDark, fallbackDark);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>Offline | ${escapedTitle}</title>`,
    '<style>',
    `:root{color-scheme:light dark;--bg:#F5EFE2;--card:#FCF9F2;--ink:#23272E;--muted:#4E4A42;--rule:#EAE1CE;--accent:${accentLight}}`,
    `@media(prefers-color-scheme:dark){:root{--bg:#171614;--card:#1F1D1A;--ink:#E4DDD0;--muted:#D7CEC0;--rule:#2A2723;--accent:${accentDark}}}`,
    '*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:1.5rem;background:var(--bg);color:var(--ink);font-family:Georgia,serif;line-height:1.6;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}',
    'main{max-width:30rem;width:100%;padding:2rem 1.75rem;background:var(--card);border:1px solid var(--rule);border-radius:4px}',
    'h1{margin:0 0 .75rem;font-size:1.5rem;line-height:1.25;text-wrap:balance}p{margin:0 0 1rem;color:var(--muted);text-wrap:pretty}',
    'a{display:inline-flex;align-items:center;min-height:44px;padding:.5rem 1rem;border:1px solid var(--accent);border-radius:4px;color:var(--accent);text-decoration:none;font-family:system-ui,sans-serif;font-size:.9375rem;font-weight:600}',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapedTitle}</h1>`,
    '<p>This archive requires an active network connection. Records are never stored in browser cache so private family data stays off shared devices.</p>',
    '<a href="">Try again</a>',
    '</main>',
    '</body>',
    '</html>',
  ].join('');
}

/**
 * Generates Kinloom's canonical privacy-safe Service Worker (`sw.js`).
 *
 * Security invariant: this worker NEVER writes to Cache Storage for any request
 * (`/api/*`, `/media/*`, `/data/*`, `/sources/*`, or HTML navigations), ensuring private
 * family archives never leave sensitive records behind on shared devices while remaining
 * cleanly installable on iOS and Android.
 */
export function renderPrivacySafeServiceWorkerScript(
  options?: RenderPrivacySafeServiceWorkerOptions
): string {
  const basePath = normalizePwaBaseUrl(options?.baseUrl);
  const offlineHtml = buildOfflineNoticeHtml({
    siteTitle: options?.siteTitle ?? 'Kinloom',
    accent: options?.accent,
    accentDark: options?.accentDark,
  });
  const excludedPrefixes = JSON.stringify(PWA_NEVER_CACHE_PATH_PREFIXES);
  const shareTargetPath = joinPwaBasePath(basePath, 'share-target');

  return `// Kinloom Privacy-Safe Service Worker (network-only; never caches private records)
'use strict';

const BASE_PATH = ${JSON.stringify(basePath)};
const SHARE_TARGET_PATH = ${JSON.stringify(shareTargetPath)};
const SHARE_INTAKE_DB = ${JSON.stringify(PWA_SHARE_INTAKE_DB_NAME)};
const SHARE_INTAKE_STORE = ${JSON.stringify(PWA_SHARE_INTAKE_STORE_NAME)};
const SHARE_INTAKE_TTL_MS = ${String(PWA_SHARE_INTAKE_TTL_MS)};
const SHARE_INTAKE_MAX_FILES = ${String(PWA_SHARE_INTAKE_MAX_FILES)};
const SHARE_INTAKE_MAX_FILE_BYTES = ${String(PWA_SHARE_INTAKE_MAX_FILE_BYTES)};
const SHARE_INTAKE_MAX_TOTAL_BYTES = ${String(PWA_SHARE_INTAKE_MAX_TOTAL_BYTES)};
const SHARE_INTAKE_MAX_STRING_LENGTH = ${String(PWA_SHARE_INTAKE_MAX_STRING_LENGTH)};
const SHARE_TARGET_FIELD = ${JSON.stringify(PWA_SHARE_TARGET_FIELD_NAME)};
const CLEAR_SHARE_INTAKE_MSG = ${JSON.stringify(PWA_CLEAR_SHARE_INTAKE_MESSAGE)};
const NEVER_CACHE_PREFIXES = ${excludedPrefixes};
const OFFLINE_HTML = ${JSON.stringify(offlineHtml)};

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

function isExcludedPath(pathname) {
  for (let i = 0; i < NEVER_CACHE_PREFIXES.length; i += 1) {
    const prefix = NEVER_CACHE_PREFIXES[i];
    if (matchesPrefix(pathname, prefix)) {
      return true;
    }
    if (BASE_PATH !== '/') {
      const scopedPrefix = BASE_PATH.slice(0, -1) + prefix;
      if (matchesPrefix(pathname, scopedPrefix)) {
        return true;
      }
    }
  }
  return false;
}

function isShareTargetPathname(pathname) {
  return pathname === SHARE_TARGET_PATH || pathname === SHARE_TARGET_PATH + '/';
}

function createHandoffToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return String(Date.now()) + '-' + String(Math.random()).slice(2);
}

function openShareIntakeDb() {
  return new Promise(function (resolve, reject) {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(SHARE_INTAKE_DB, 1);
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_INTAKE_STORE)) {
        db.createObjectStore(SHARE_INTAKE_STORE, { keyPath: 'token' });
      }
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error || new Error('Failed to open share intake database'));
    };
  });
}

function pruneExpiredInStore(store, now) {
  if (typeof store.openCursor !== 'function') {
    return;
  }
  const cursorReq = store.openCursor();
  cursorReq.onsuccess = function () {
    const cursor = cursorReq.result;
    if (!cursor) {
      return;
    }
    const val = cursor.value;
    if (!val || typeof val.expiresAt !== 'number' || val.expiresAt <= now) {
      cursor.delete();
    }
    cursor.continue();
  };
}

function pruneExpiredShareIntake() {
  const now = Date.now();
  return openShareIntakeDb()
    .then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(SHARE_INTAKE_STORE, 'readwrite');
        const store = tx.objectStore(SHARE_INTAKE_STORE);
        pruneExpiredInStore(store, now);
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error('Failed to prune share intake store'));
        };
        tx.onabort = function () {
          db.close();
          reject(tx.error || new Error('Share intake prune transaction aborted'));
        };
      });
    })
    .catch(function () {
      // Ignore IndexedDB errors when unavailable.
    });
}

function clearAllShareIntake() {
  return openShareIntakeDb()
    .then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(SHARE_INTAKE_STORE, 'readwrite');
        const store = tx.objectStore(SHARE_INTAKE_STORE);
        store.clear();
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error('Failed to clear share intake store'));
        };
        tx.onabort = function () {
          db.close();
          reject(tx.error || new Error('Share intake clear transaction aborted'));
        };
      });
    })
    .catch(function () {
      // Ignore IndexedDB errors when unavailable.
    });
}

function storeShareIntakeRecord(record) {
  return openShareIntakeDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction(SHARE_INTAKE_STORE, 'readwrite');
      const store = tx.objectStore(SHARE_INTAKE_STORE);
      pruneExpiredInStore(store, record.createdAt);
      store.add(record);
      tx.oncomplete = function () {
        db.close();
        resolve();
      };
      tx.onerror = function () {
        db.close();
        reject(tx.error || new Error('Failed to store share intake record'));
      };
      tx.onabort = function () {
        db.close();
        reject(tx.error || new Error('Share intake write transaction aborted'));
      };
    });
  });
}

function isFileLike(value) {
  return Boolean(value && typeof value === 'object' && typeof value.arrayBuffer === 'function' && typeof value.name === 'string');
}

function sanitizeShareString(value) {
  if (typeof value !== 'string') {
    return '';
  }
  let out = '';
  let prevSpace = false;
  for (let i = 0; i < value.length && out.length < SHARE_INTAKE_MAX_STRING_LENGTH; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || (code >= 127 && code <= 159)) {
      if (!prevSpace && out.length > 0) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    out += value.charAt(i);
    prevSpace = code === 32;
  }
  return out.trim().slice(0, SHARE_INTAKE_MAX_STRING_LENGTH);
}

function readFormString(formData, key) {
  const value = formData.get(key);
  return sanitizeShareString(value);
}

function createShareRedirect(handoffValue) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: SHARE_TARGET_PATH + '?handoff=' + encodeURIComponent(handoffValue),
      'Cache-Control': 'no-store',
    },
  });
}

function handleShareTargetPost(request) {
  return request
    .formData()
    .then(function (formData) {
      const namedFiles = formData.getAll(SHARE_TARGET_FIELD).filter(isFileLike);
      let rawFiles = namedFiles;
      if (rawFiles.length === 0) {
        rawFiles = [];
        for (const entry of formData.values()) {
          if (isFileLike(entry)) {
            rawFiles.push(entry);
            if (rawFiles.length >= SHARE_INTAKE_MAX_FILES) {
              break;
            }
          }
        }
      }
      const files = rawFiles.slice(0, SHARE_INTAKE_MAX_FILES);
      let totalBytes = 0;
      for (let i = 0; i < files.length; i += 1) {
        const size = typeof files[i].size === 'number' && Number.isFinite(files[i].size) ? files[i].size : 0;
        if (size < 0 || size > SHARE_INTAKE_MAX_FILE_BYTES) {
          return createShareRedirect('too-large');
        }
        totalBytes += size;
        if (totalBytes > SHARE_INTAKE_MAX_TOTAL_BYTES) {
          return createShareRedirect('too-large');
        }
      }
      const now = Date.now();
      const token = createHandoffToken();
      const record = {
        token: token,
        createdAt: now,
        expiresAt: now + SHARE_INTAKE_TTL_MS,
        title: readFormString(formData, 'title'),
        text: readFormString(formData, 'text'),
        url: readFormString(formData, 'url'),
        files: files,
      };
      return storeShareIntakeRecord(record).then(function () {
        return createShareRedirect(token);
      });
    })
    .catch(function () {
      return createShareRedirect('unavailable');
    });
}

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(Promise.all([self.clients.claim(), pruneExpiredShareIntake()]));
});

self.addEventListener('message', function (event) {
  if (!event || event.origin !== self.location.origin) {
    return;
  }
  const data = event.data;
  if (!data || data.type !== CLEAR_SHARE_INTAKE_MSG) {
    return;
  }
  const clearWork = clearAllShareIntake().then(function () {
    if (event.ports && event.ports[0] && typeof event.ports[0].postMessage === 'function') {
      event.ports[0].postMessage({ ok: true });
    }
  });
  if (typeof event.waitUntil === 'function') {
    event.waitUntil(clearWork);
  }
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (request.method === 'POST' && isShareTargetPathname(url.pathname)) {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== 'GET') {
    return;
  }

  if (isExcludedPath(url.pathname)) {
    return;
  }

  if (request.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    fetch(request).catch(function () {
      return new Response(OFFLINE_HTML, {
        status: 503,
        statusText: 'Service Unavailable',
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    })
  );
});
`;
}
