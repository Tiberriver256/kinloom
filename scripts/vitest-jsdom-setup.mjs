import { afterAll, afterEach, vi } from 'vitest';

const ORIGINAL_FETCH = globalThis.fetch;
const PENDING_DYNAMIC_IMPORTS_KEY = Symbol.for('kinloom.pendingDynamicImports');

async function flushPendingDynamicImports() {
  const pending = globalThis[PENDING_DYNAMIC_IMPORTS_KEY];
  if (!(pending instanceof Set)) {
    return;
  }
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

/**
 * Install noise-free stubs for jsdom unimplemented media/canvas/scroll APIs
 * before capturing baseline descriptors so tests can spy on or override them
 * and have the clean defaults restored automatically after every test.
 */
function installJsdomQuietStubs() {
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      writable: true,
      value: function scrollTo() {
        // No-op stub to prevent jsdom "Not implemented" stderr noise.
      },
    });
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
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'clipboard') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'share') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'canShare') : null,
  typeof navigator !== 'undefined' ? snapshotDescriptor(navigator, 'sendBeacon') : null,
  typeof window !== 'undefined' ? snapshotDescriptor(window, 'scrollTo') : null,
  typeof window !== 'undefined' ? snapshotDescriptor(window, 'matchMedia') : null,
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
});

afterAll(async () => {
  await flushPendingDynamicImports();
});
