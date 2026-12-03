import { afterEach, vi } from 'vitest';

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (globalThis.fetch !== ORIGINAL_FETCH) {
    globalThis.fetch = ORIGINAL_FETCH;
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
});
