import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTINUATION_WINDOW_MS,
  clearContinuationWindows,
  evaluateContinuationMatch,
  formatContinuationElapsed,
  isContinuationWindowActive,
  readContinuationWindow,
  readLatestAuthorContinuation,
  recordContinuationSave,
} from './continuationWindow.js';

function installMockSessionStorage(store: Map<string, string>, options?: { throwOnAccess?: boolean }): void {
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      if (options?.throwOnAccess) {
        throw new Error('storage blocked');
      }
      return store.get(key) ?? null;
    },
    key(index: number) {
      if (options?.throwOnAccess) {
        throw new Error('storage blocked');
      }
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      if (options?.throwOnAccess) {
        throw new Error('storage blocked');
      }
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnAccess) {
        throw new Error('storage blocked');
      }
      store.set(key, value);
    },
  };
  vi.stubGlobal('window', { sessionStorage: storage });
}

describe('continuationWindow', () => {
  beforeEach(() => {
    clearContinuationWindows();
  });

  afterEach(() => {
    clearContinuationWindows();
    vi.unstubAllGlobals();
  });

  it('records, reads, continues, splits, expires, and clears continuation windows', () => {
    const store = new Map<string, string>();
    installMockSessionStorage(store);
    const t0 = 1_700_000_000_000;

    expect(readContinuationWindow('', 'p1', t0)).toBeNull();
    expect(readContinuationWindow('author1', '', t0)).toBeNull();
    expect(readContinuationWindow('author1', 'p1', t0)).toBeNull();
    expect(readLatestAuthorContinuation('', t0)).toBeNull();
    expect(isContinuationWindowActive(null, t0)).toBe(false);

    const first = recordContinuationSave({
      authorId: 'author1',
      primaryPersonId: 'p1',
      changeKind: 'addition',
      sourceKey: 'src_1',
      headline: '  Updated birth record  ',
      mode: 'separate',
      nowMs: t0,
    });
    expect(first.editCount).toBe(1);
    expect(first.headline).toBe('Updated birth record');

    // Continue with empty headline preserves existing headline
    const continued = recordContinuationSave({
      authorId: 'author1',
      primaryPersonId: 'p1',
      changeKind: 'addition',
      sourceKey: 'src_1',
      headline: '   ',
      mode: 'continue',
      nowMs: t0 + 120_000,
    });
    expect(continued.editCount).toBe(2);
    expect(continued.batchId).toBe(first.batchId);
    expect(continued.headline).toBe('Updated birth record');

    // Match evaluation across all outcomes
    expect(
      evaluateContinuationMatch(
        continued,
        { primaryPersonId: 'p1', changeKind: 'addition', sourceKey: 'src_1' },
        t0 + 130_000
      )
    ).toEqual({ status: 'continue' });
    expect(
      evaluateContinuationMatch(
        continued,
        { primaryPersonId: 'p2', changeKind: 'addition', sourceKey: 'src_1' },
        t0 + 130_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'person' });
    expect(
      evaluateContinuationMatch(
        continued,
        { primaryPersonId: 'p1', changeKind: 'research', sourceKey: 'src_1' },
        t0 + 130_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'change_kind' });
    expect(
      evaluateContinuationMatch(
        continued,
        { primaryPersonId: 'p1', changeKind: 'addition', sourceKey: null },
        t0 + 130_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'source' });
    expect(
      evaluateContinuationMatch(
        continued,
        { primaryPersonId: 'p1', changeKind: 'addition', sourceKey: 'src_1' },
        t0 + 120_000 + CONTINUATION_WINDOW_MS + 1
      )
    ).toEqual({ status: 'none' });

    // Format elapsed time
    expect(formatContinuationElapsed(t0, t0 + 10_000)).toBe('moments ago');
    expect(formatContinuationElapsed(t0, t0 + 5 * 60_000)).toBe('5 min ago');

    // Second person for same author + another author
    const second = recordContinuationSave({
      authorId: 'author1',
      primaryPersonId: 'p2',
      changeKind: 'addition',
      sourceKey: null,
      headline: 'Second person edit',
      mode: 'separate',
      nowMs: t0 + 240_000,
    });
    recordContinuationSave({
      authorId: 'author2',
      primaryPersonId: 'p3',
      changeKind: 'addition',
      sourceKey: null,
      headline: 'Other author',
      mode: 'separate',
      nowMs: t0 + 300_000,
    });
    expect(readLatestAuthorContinuation('author1', t0 + 250_000)?.primaryPersonId).toBe(
      second.primaryPersonId
    );

    // Expired entry is pruned by readContinuationWindow and readLatestAuthorContinuation
    const expiredAt = t0 + 240_000 + CONTINUATION_WINDOW_MS + 10;
    expect(readContinuationWindow('author1', 'p1', expiredAt)).toBeNull();
    expect(readLatestAuthorContinuation('author1', expiredAt)).toBeNull();

    // Clear removes only continuation keys
    store.set('other:key', 'keep');
    store.set('kinloom:continuation:author1::p9', JSON.stringify(first));
    clearContinuationWindows();
    expect(store.get('other:key')).toBe('keep');
    expect(store.has('kinloom:continuation:author1::p9')).toBe(false);
  });

  it('hydrates valid entries from sessionStorage and tolerates invalid JSON, invalid shapes, and storage errors', () => {
    const store = new Map<string, string>();
    const t0 = 1_700_000_000_000;
    const validEntry = {
      authorId: 'a_hyd',
      primaryPersonId: 'p_hyd',
      changeKind: 'addition',
      sourceKey: null,
      headline: 'Hydrated edit',
      editCount: 3,
      lastSavedAtMs: t0,
      batchId: 'cont_123',
    };
    store.set('kinloom:continuation:a_hyd::p_hyd', JSON.stringify(validEntry));
    store.set('kinloom:continuation:a_hyd::bad_json', '{not-json');
    store.set('kinloom:continuation:a_hyd::bad_shape', JSON.stringify({ authorId: 123 }));
    store.set('kinloom:continuation:a_hyd::null_val', 'null');
    store.set('unrelated:key', '1');
    installMockSessionStorage(store);

    expect(readContinuationWindow('a_hyd', 'bad_json', t0 + 1000)).toBeNull();
    expect(readContinuationWindow('a_hyd', 'bad_shape', t0 + 1000)).toBeNull();
    expect(readContinuationWindow('a_hyd', 'null_val', t0 + 1000)).toBeNull();
    expect(readLatestAuthorContinuation('a_hyd', t0 + 1000)?.batchId).toBe('cont_123');

    // Storage errors are swallowed gracefully while memory store continues working
    installMockSessionStorage(store, { throwOnAccess: true });
    const saved = recordContinuationSave({
      authorId: 'a_err',
      primaryPersonId: 'p_err',
      changeKind: 'addition',
      sourceKey: 's1',
      headline: 'Memory fallback',
      mode: 'separate',
      nowMs: t0,
    });
    expect(readContinuationWindow('a_err', 'p_err', t0 + 1000)?.batchId).toBe(saved.batchId);
    expect(readLatestAuthorContinuation('a_err', t0 + 1000)?.batchId).toBe(saved.batchId);
    expect(readContinuationWindow('a_err', 'p_err', t0 + CONTINUATION_WINDOW_MS + 10)).toBeNull();
    clearContinuationWindows();

    // Throwing window.sessionStorage getter falls back to null storage
    vi.stubGlobal('window', {
      get sessionStorage() {
        throw new Error('blocked');
      },
    });
    expect(readContinuationWindow('a_err', 'p_err', t0)).toBeNull();
    clearContinuationWindows();
  });
});
