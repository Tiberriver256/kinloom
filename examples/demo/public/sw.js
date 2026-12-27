// Kinloom Privacy-Safe Service Worker (network-only; never caches private records)
'use strict';

const BASE_PATH = "/";
const SHARE_TARGET_PATH = "/share-target";
const SHARE_INTAKE_DB = "kinloom-share-intake";
const SHARE_INTAKE_STORE = "kinloom-share-intake";
const SHARE_INTAKE_TTL_MS = 300000;
const SHARE_INTAKE_MAX_FILES = 10;
const SHARE_INTAKE_MAX_FILE_BYTES = 104857600;
const SHARE_INTAKE_MAX_TOTAL_BYTES = 104857600;
const SHARE_INTAKE_MAX_STRING_LENGTH = 2000;
const SHARE_TARGET_FIELD = "media";
const CLEAR_SHARE_INTAKE_MSG = "CLEAR_SHARE_INTAKE";
const NEVER_CACHE_PREFIXES = ["/api","/media","/data","/sources"];
const OFFLINE_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\"><title>Offline | Lincoln &amp; Todd Historical Archive</title><style>:root{color-scheme:light dark;--bg:#F5EFE2;--card:#FCF9F2;--ink:#23272E;--muted:#4E4A42;--rule:#EAE1CE;--accent:#7A4612}@media(prefers-color-scheme:dark){:root{--bg:#171614;--card:#1F1D1A;--ink:#E4DDD0;--muted:#D7CEC0;--rule:#2A2723;--accent:#D89C56}}*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:1.5rem;background:var(--bg);color:var(--ink);font-family:Georgia,serif;line-height:1.6;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}main{max-width:30rem;width:100%;padding:2rem 1.75rem;background:var(--card);border:1px solid var(--rule);border-radius:4px}h1{margin:0 0 .75rem;font-size:1.5rem;line-height:1.25;text-wrap:balance}p{margin:0 0 1rem;color:var(--muted);text-wrap:pretty}a{display:inline-flex;align-items:center;min-height:44px;padding:.5rem 1rem;border:1px solid var(--accent);border-radius:4px;color:var(--accent);text-decoration:none;font-family:system-ui,sans-serif;font-size:.9375rem;font-weight:600}</style></head><body><main><h1>Lincoln &amp; Todd Historical Archive</h1><p>This archive requires an active network connection. Records are never stored in browser cache so private family data stays off shared devices.</p><a href=\"\">Try again</a></main></body></html>";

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
