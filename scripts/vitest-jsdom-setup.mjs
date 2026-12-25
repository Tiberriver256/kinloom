import { Blob as NodeBlob } from 'node:buffer';
import { createRequire } from 'node:module';
import { afterAll, afterEach, vi } from 'vitest';

const ORIGINAL_FETCH = globalThis.fetch;
const PENDING_DYNAMIC_IMPORTS_KEY = Symbol.for('kinloom.pendingDynamicImports');
const PENDING_OBJECT_URL_REVOCATIONS_KEY = Symbol.for('kinloom.pendingObjectUrlRevocations');
const WIDTH_CLAUSE_RE = /^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/i;
const DESKTOP_CAPABILITY_CLAUSES = new Set(['(hover: hover)', '(pointer: fine)']);

function loadJsdomImplForWrapper() {
  try {
    const require = createRequire(import.meta.url);
    const internals = require('jsdom/lib/generated/idl/webidl2js-internals.js');
    if (typeof internals?.implForWrapper === 'function') {
      return internals.implForWrapper;
    }
  } catch {
    // Older jsdom versions expose utils.js, which Vitest handles natively.
  }
  return null;
}

function evaluateDesktopMediaQuery(query) {
  const clauses = String(query)
    .trim()
    .split(/\s+and\s+/i);
  if (clauses.length === 0) {
    return false;
  }
  const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
  for (const rawClause of clauses) {
    const clause = rawClause.trim().toLowerCase().replace(/\s+/g, ' ');
    if (DESKTOP_CAPABILITY_CLAUSES.has(clause)) {
      continue;
    }
    const match = WIDTH_CLAUSE_RE.exec(clause);
    if (!match) {
      return false;
    }
    const bound = match[1];
    const px = Number(match[2]);
    if (bound === 'min' && !(width >= px)) {
      return false;
    }
    if (bound === 'max' && !(width <= px)) {
      return false;
    }
  }
  return true;
}

function createViewportMatchMedia(query) {
  const media = String(query);
  return {
    media,
    get matches() {
      return evaluateDesktopMediaQuery(media);
    },
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  };
}

async function flushPendingDynamicImports() {
  const pending = globalThis[PENDING_DYNAMIC_IMPORTS_KEY];
  if (!(pending instanceof Set)) {
    return;
  }
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

function clearPendingObjectUrlRevocations() {
  const pending = globalThis[PENDING_OBJECT_URL_REVOCATIONS_KEY];
  if (!(pending instanceof Set)) {
    return;
  }
  for (const timerId of pending) {
    clearTimeout(timerId);
  }
  pending.clear();
}

/**
 * Install noise-free stubs for jsdom unimplemented media/canvas/scroll APIs
 * and viewport-aware matchMedia before capturing baseline descriptors so tests
 * can spy on or override them and have clean defaults restored after every test.
 */
function installJsdomQuietStubs() {
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 800,
    });
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      writable: true,
      value: function scrollTo() {
        // No-op stub to prevent jsdom "Not implemented" stderr noise.
      },
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: createViewportMatchMedia,
    });
  }
  if (
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.Blob === 'function'
  ) {
    const implForWrapper = loadJsdomImplForWrapper();
    if (implForWrapper) {
      const baseCreateObjectURL = URL.createObjectURL.bind(URL);
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: function createObjectURL(obj) {
          if (obj instanceof window.Blob) {
            const impl = implForWrapper(obj);
            const bytes = impl?._bytes ?? impl?._buffer;
            if (bytes) {
              return baseCreateObjectURL(new NodeBlob([bytes], { type: obj.type }));
            }
          }
          return baseCreateObjectURL(obj);
        },
      });
    }
  }
  if (typeof HTMLMediaElement !== 'undefined') {
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      writable: true,
      value: function play() {
        return Promise.resolve();
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
      configurable: true,
      writable: true,
      value: function pause() {
        // No-op stub to prevent jsdom "Not implemented" stderr noise.
      },
    });
  }
  if (typeof HTMLCanvasElement !== 'undefined') {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      writable: true,
      value: function getContext() {
        return null;
      },
    });
  }
}

function snapshotDescriptor(target, prop) {
  if (!target) {
    return null;
  }
  const existed = Object.hasOwn(target, prop);
  return {
    target,
    prop,
    existed,
    descriptor: existed ? Object.getOwnPropertyDescriptor(target, prop) : undefined,
  };
}

function restoreDescriptor(entry) {
  if (!entry) {
    return;
  }
  try {
    if (entry.existed && entry.descriptor) {
      Object.defineProperty(entry.target, entry.prop, entry.descriptor);
    } else if (Object.hasOwn(entry.target, entry.prop)) {
      Reflect.deleteProperty(entry.target, entry.prop);
    }
  } catch {
    // Ignore non-configurable properties on non-standard test origins.
  }
}

installJsdomQuietStubs();

const SNAPSHOTS = [
  snapshotDescriptor(globalThis, 'ResizeObserver'),
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'clipboard') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'share') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'canShare') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'sendBeacon') : null,
  typeof window !== 'undefined' ? snapshotDescriptor(window, 'scrollTo') : null,
  typeof window !== 'undefined' ? snapshotDescriptor(window, 'matchMedia') : null,
  snapshotDescriptor(globalThis, 'ResizeObserver'),
  typeof document !== 'undefined' ? snapshotDescriptor(document, 'execCommand') : null,
  typeof Element !== 'undefined' ? snapshotDescriptor(Element.prototype, 'scrollIntoView') : null,
  typeof URL !== 'undefined' ? snapshotDescriptor(URL, 'createObjectURL') : null,
  typeof URL !== 'undefined' ? snapshotDescriptor(URL, 'revokeObjectURL') : null,
  typeof HTMLMediaElement !== 'undefined' ? snapshotDescriptor(HTMLMediaElement.prototype, 'play') : null,
  typeof HTMLMediaElement !== 'undefined' ? snapshotDescriptor(HTMLMediaElement.prototype, 'pause') : null,
  typeof HTMLCanvasElement !== 'undefined'
    ? snapshotDescriptor(HTMLCanvasElement.prototype, 'getContext')
    : null,
].filter(Boolean);

afterEach(async () => {
  await flushPendingDynamicImports();
  clearPendingObjectUrlRevocations();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (globalThis.fetch !== ORIGINAL_FETCH) {
    globalThis.fetch = ORIGINAL_FETCH;
  }
  for (const entry of SNAPSHOTS) {
    restoreDescriptor(entry);
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
      window.history.replaceState({}, '', '/');
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1280,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: 800,
      });
      Object.defineProperty(window, 'scrollX', {
        configurable: true,
        writable: true,
        value: 0,
      });
      Object.defineProperty(window, 'scrollY', {
        configurable: true,
        writable: true,
        value: 0,
      });
    } catch {
      // Ignore storage/history errors on non-standard test origins.
    }
  }
  if (typeof document !== 'undefined') {
    if (Object.hasOwn(document.documentElement, 'scrollHeight')) {
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
    }
    document.documentElement.removeAttribute('style');
    for (const key of Object.keys(document.documentElement.dataset)) {
      delete document.documentElement.dataset[key];
    }
    document.body.innerHTML = '';
    document.title = '';
  }
  await flushPendingDynamicImports();
  clearPendingObjectUrlRevocations();
});

afterAll(async () => {
  await flushPendingDynamicImports();
  clearPendingObjectUrlRevocations();
});
