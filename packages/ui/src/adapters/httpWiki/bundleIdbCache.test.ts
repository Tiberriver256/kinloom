import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_CACHE_STORE_NAME,
  buildArchiveCacheKey,
  clearCachedArchiveBundles,
  DEFAULT_IDB_READ_TIMEOUT_MS,
  readCachedArchiveBundle,
  resolveCurrentOrigin,
  writeCachedArchiveBundle,
} from './bundleIdbCache.js';

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Synthetic test archive.',
  },
});

function makeTestBundle(personId: string, fullName: string, maxRevisionId: number): ArchiveBundle {
  const compiled = compileArchive({
    siteConfig: TEST_SITE_CONFIG,
    people: [
      {
        id: personId,
        slug: personId,
        full_name: fullName,
        given_name: fullName.split(' ')[0] ?? fullName,
        surname: fullName.split(' ')[1] ?? 'Alder',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1880',
        death_edtf: '1950',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        has_primary_source: true,
        portrait_url: null,
        thumb_url: null,
      },
    ],
    places: [],
    events: [],
    sources: [],
    narratives: [],
    media: [],
    kinship: [],
    mode: 'public',
  }).bundle;
  return {
    ...compiled,
    meta: {
      ...compiled.meta,
      max_revision_id: maxRevisionId,
    },
  };
}

interface FakeIdbHarness {
  readonly factory: IDBFactory;
  readonly stores: Map<string, Map<string, unknown>>;
  readonly closedCount: () => number;
  readonly openCalls: () => number;
}

function createFakeIdbHarness(options?: {
  readonly openBehavior?: 'ok' | 'throw' | 'error' | 'blocked' | 'wedge' | 'late-open';
  readonly putThrows?: boolean;
  readonly lateOpenDelayMs?: number;
}): FakeIdbHarness {
  const stores = new Map<string, Map<string, unknown>>();
  let closed = 0;
  let opens = 0;
  const openBehavior = options?.openBehavior ?? 'ok';

  const makeDb = (): IDBDatabase => {
    const objectStoreNames = {
      contains: (name: string): boolean => stores.has(name),
    } as DOMStringList;

    const db = {
      objectStoreNames,
      onversionchange: null as ((this: IDBDatabase, ev: IDBVersionChangeEvent) => unknown) | null,
      createObjectStore: (name: string): IDBObjectStore => {
        if (!stores.has(name)) {
          stores.set(name, new Map());
        }
        return {} as IDBObjectStore;
      },
      close: (): void => {
        closed += 1;
      },
      transaction: (storeName: string): IDBTransaction => {
        const tx = {
          oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          objectStore: (name: string): IDBObjectStore => {
            const backing = stores.get(name);
            if (!backing) {
              throw new Error(`Missing object store ${name}`);
            }
            return {
              get: (key: IDBValidKey): IDBRequest => {
                const req = {
                  result: undefined as unknown,
                  onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                  onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                } as IDBRequest;
                queueMicrotask(() => {
                  const found = backing.get(String(key));
                  Object.assign(req, { result: found === undefined ? undefined : structuredClone(found) });
                  req.onsuccess?.call(req, new Event('success'));
                  tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                });
                return req;
              },
              put: (value: unknown): IDBRequest => {
                if (options?.putThrows) {
                  const err = new Error('QuotaExceededError');
                  err.name = 'QuotaExceededError';
                  throw err;
                }
                const req = {
                  result: undefined as unknown,
                  onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                  onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                } as IDBRequest;
                queueMicrotask(() => {
                  if (typeof value === 'object' && value !== null && 'key' in value) {
                    backing.set(String(value.key), structuredClone(value));
                  }
                  req.onsuccess?.call(req, new Event('success'));
                  tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                });
                return req;
              },
              clear: (): IDBRequest => {
                const req = {
                  result: undefined as unknown,
                  onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                  onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                } as IDBRequest;
                queueMicrotask(() => {
                  backing.clear();
                  req.onsuccess?.call(req, new Event('success'));
                  tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                });
                return req;
              },
            } as IDBObjectStore;
          },
        };
        if (!stores.has(storeName)) {
          throw new Error(`Missing store ${storeName}`);
        }
        return tx as IDBTransaction;
      },
    };
    return db as IDBDatabase;
  };

  const factory: IDBFactory = {
    cmp: (first: unknown, second: unknown): number =>
      first === second ? 0 : String(first) < String(second) ? -1 : 1,
    databases: async (): Promise<IDBDatabaseInfo[]> => [],
    deleteDatabase: (): IDBOpenDBRequest => ({}) as IDBOpenDBRequest,
    open: (): IDBOpenDBRequest => {
      opens += 1;
      if (openBehavior === 'throw') {
        const err = new Error('SecurityError');
        err.name = 'SecurityError';
        throw err;
      }
      const req = {
        result: undefined as unknown,
        onupgradeneeded: null as ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null,
        onsuccess: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onerror: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onblocked: null as ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null,
      } as IDBOpenDBRequest;

      if (openBehavior === 'wedge') {
        return req;
      }

      const fire = (): void => {
        if (openBehavior === 'error') {
          req.onerror?.call(req, new Event('error'));
          return;
        }
        if (openBehavior === 'blocked') {
          req.onblocked?.call(req, new Event('blocked') as IDBVersionChangeEvent);
          return;
        }
        const db = makeDb();
        Object.assign(req, { result: db });
        if (!stores.has(ARCHIVE_CACHE_STORE_NAME)) {
          req.onupgradeneeded?.call(req, new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        req.onsuccess?.call(req, new Event('success'));
      };

      if (openBehavior === 'late-open') {
        setTimeout(fire, options?.lateOpenDelayMs ?? 60);
      } else {
        queueMicrotask(fire);
      }
      return req;
    },
  };

  return {
    factory,
    stores,
    closedCount: () => closed,
    openCalls: () => opens,
  };
}

describe('bundleIdbCache', () => {
  it('round-trips validated archive bundles and isolates entries by origin, apiBase, and principalKey', async () => {
    const idb = createFakeIdbHarness();
    const aliceBundle = makeTestBundle('per_alice', 'Alice Alder', 11);
    const bobBundle = makeTestBundle('per_bob', 'Bob Alder', 12);
    const publicBundle = makeTestBundle('per_pub', 'Public Alder', 13);

    const aliceKey = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'user:alice@example.org',
    });
    const bobKey = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'user:bob@example.org',
    });
    const publicKey = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'public',
    });
    const otherOriginKey = buildArchiveCacheKey({
      origin: 'https://other.example.org',
      apiBase: '',
      principalKey: 'user:alice@example.org',
    });

    expect(new Set([aliceKey, bobKey, publicKey, otherOriginKey]).size).toBe(4);

    await writeCachedArchiveBundle(
      aliceKey,
      { etag: '"r11"', bundle: aliceBundle, savedAtMs: 1_700_000_000_011 },
      { idb: idb.factory }
    );
    await writeCachedArchiveBundle(
      bobKey,
      { etag: '"r12"', bundle: bobBundle, savedAtMs: 1_700_000_000_012 },
      { idb: idb.factory }
    );
    await writeCachedArchiveBundle(
      publicKey,
      { etag: null, bundle: publicBundle, savedAtMs: 1_700_000_000_013 },
      { idb: idb.factory }
    );

    const readAlice = await readCachedArchiveBundle(aliceKey, { idb: idb.factory });
    expect(readAlice).toEqual({
      bundle: aliceBundle,
      etag: '"r11"',
      savedAtMs: 1_700_000_000_011,
    });

    const readBob = await readCachedArchiveBundle(bobKey, { idb: idb.factory });
    expect(readBob?.bundle.people[0]?.id).toBe('per_bob');
    expect(readBob?.etag).toBe('"r12"');

    const readPublic = await readCachedArchiveBundle(publicKey, { idb: idb.factory });
    expect(readPublic?.bundle.people[0]?.id).toBe('per_pub');
    expect(readPublic?.etag).toBeNull();

    expect(await readCachedArchiveBundle(otherOriginKey, { idb: idb.factory })).toBeNull();

    await clearCachedArchiveBundles({ idb: idb.factory });

    expect(await readCachedArchiveBundle(aliceKey, { idb: idb.factory })).toBeNull();
    expect(await readCachedArchiveBundle(bobKey, { idb: idb.factory })).toBeNull();
    expect(await readCachedArchiveBundle(publicKey, { idb: idb.factory })).toBeNull();
  });

  it('rejects corrupt records, mismatched schema versions, mismatched keys, and invalid bundles safely', async () => {
    const idb = createFakeIdbHarness();
    const validBundle = makeTestBundle('per_valid', 'Valid Alder', 20);
    const key = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'invite_viewer',
    });

    await writeCachedArchiveBundle(key, { etag: '"r20"', bundle: validBundle }, { idb: idb.factory });
    const store = idb.stores.get(ARCHIVE_CACHE_STORE_NAME);
    expect(store).toBeDefined();

    store?.set(key, {
      schemaVersion: 99,
      key,
      etag: '"r20"',
      bundle: validBundle,
      savedAtMs: 1_700_000_000_020,
    });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, {
      schemaVersion: 1,
      key: 'different-key',
      etag: '"r20"',
      bundle: validBundle,
      savedAtMs: 1_700_000_000_020,
    });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, {
      schemaVersion: 1,
      key,
      etag: '"r20"',
      bundle: { meta: { build_mode: 'invalid' } },
      savedAtMs: 1_700_000_000_020,
    });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, 'not-an-object');
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, { schemaVersion: 1, key });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, { schemaVersion: 1, key, etag: 123, bundle: validBundle, savedAtMs: 1 });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    store?.set(key, { schemaVersion: 1, key, etag: null, bundle: validBundle, savedAtMs: Number.NaN });
    expect(await readCachedArchiveBundle(key, { idb: idb.factory })).toBeNull();

    // Trailing slash in apiBase normalizes cleanly, and error/timeoutMs=0 paths degrade safely
    expect(
      buildArchiveCacheKey({
        origin: 'https://archive.example.org',
        apiBase: '/api/',
        principalKey: 'public',
      })
    ).toBe(
      buildArchiveCacheKey({ origin: 'https://archive.example.org', apiBase: '/api', principalKey: 'public' })
    );
    expect(resolveCurrentOrigin()).toBe('');

    const errorIdb = createFakeIdbHarness({ openBehavior: 'error' });
    expect(await readCachedArchiveBundle(key, { idb: errorIdb.factory, timeoutMs: 0 })).toBeNull();

    // Missing object store on open degrades to null / no-op cleanly
    const emptyStoreDb = {
      objectStoreNames: { contains: () => false } as unknown as DOMStringList,
      onversionchange: null,
      createObjectStore: () => ({}) as IDBObjectStore,
      close: () => {},
      transaction: () => ({}) as IDBTransaction,
    } as unknown as IDBDatabase;
    const missingStoreFactory: IDBFactory = {
      cmp: () => 0,
      databases: async () => [],
      deleteDatabase: () => ({}) as IDBOpenDBRequest,
      open: () => {
        const req = {
          result: emptyStoreDb,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => {
          req.onsuccess?.call(req, new Event('success'));
        });
        return req;
      },
    };
    expect(await readCachedArchiveBundle(key, { idb: missingStoreFactory })).toBeNull();
    await expect(
      writeCachedArchiveBundle(key, { etag: null, bundle: validBundle }, { idb: missingStoreFactory })
    ).resolves.toBeUndefined();
    await expect(clearCachedArchiveBundles({ idb: missingStoreFactory })).resolves.toBeUndefined();
  });

  it('degrades to a silent no-op when indexedDB is missing, blocked, throws SecurityError, or hits QuotaExceededError', async () => {
    const key = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'public',
    });
    const bundle = makeTestBundle('per_one', 'One Alder', 1);

    expect(await readCachedArchiveBundle(key, { idb: null })).toBeNull();
    await expect(
      writeCachedArchiveBundle(key, { etag: '"r1"', bundle }, { idb: null })
    ).resolves.toBeUndefined();
    await expect(clearCachedArchiveBundles({ idb: null })).resolves.toBeUndefined();

    const securityErrIdb = createFakeIdbHarness({ openBehavior: 'throw' });
    expect(await readCachedArchiveBundle(key, { idb: securityErrIdb.factory })).toBeNull();
    await expect(
      writeCachedArchiveBundle(key, { etag: '"r1"', bundle }, { idb: securityErrIdb.factory })
    ).resolves.toBeUndefined();
    await expect(clearCachedArchiveBundles({ idb: securityErrIdb.factory })).resolves.toBeUndefined();

    const blockedIdb = createFakeIdbHarness({ openBehavior: 'blocked' });
    expect(await readCachedArchiveBundle(key, { idb: blockedIdb.factory })).toBeNull();

    const quotaIdb = createFakeIdbHarness({ putThrows: true });
    await expect(
      writeCachedArchiveBundle(key, { etag: '"r1"', bundle }, { idb: quotaIdb.factory })
    ).resolves.toBeUndefined();
    expect(await readCachedArchiveBundle(key, { idb: quotaIdb.factory })).toBeNull();
  });

  it('bounds wedged IndexedDB reads with a timeout and closes late DB connections', async () => {
    const key = buildArchiveCacheKey({
      origin: 'https://archive.example.org',
      apiBase: '',
      principalKey: 'user:steward@example.org',
    });

    vi.useFakeTimers();
    try {
      const wedged = createFakeIdbHarness({ openBehavior: 'wedge' });
      const wedgedPending = readCachedArchiveBundle(key, { idb: wedged.factory, timeoutMs: 25 });
      await vi.advanceTimersByTimeAsync(30);
      expect(await wedgedPending).toBeNull();

      const late = createFakeIdbHarness({ openBehavior: 'late-open', lateOpenDelayMs: 40 });
      const latePending = readCachedArchiveBundle(key, { idb: late.factory, timeoutMs: 10 });
      await vi.advanceTimersByTimeAsync(15);
      expect(await latePending).toBeNull();
      expect(late.closedCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(40);
      expect(late.closedCount()).toBe(1);

      // Default read timeout (750ms) tolerates slower 200ms IndexedDB opens without dropping cache hits
      expect(DEFAULT_IDB_READ_TIMEOUT_MS).toBe(750);
      const slowBundle = makeTestBundle('per_slow', 'Slow Alder', 25);
      const slowIdb = createFakeIdbHarness({ openBehavior: 'late-open', lateOpenDelayMs: 200 });
      const writePromise = writeCachedArchiveBundle(
        key,
        { etag: '"r25"', bundle: slowBundle, savedAtMs: 1_700_000_000_025 },
        { idb: slowIdb.factory }
      );
      await vi.advanceTimersByTimeAsync(220);
      await writePromise;

      const slowReadPromise = readCachedArchiveBundle(key, { idb: slowIdb.factory });
      await vi.advanceTimersByTimeAsync(220);
      expect((await slowReadPromise)?.bundle.people[0]?.id).toBe('per_slow');
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles globalThis.indexedDB getter throwing SecurityError cleanly', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        const err = new Error('The operation is insecure.');
        err.name = 'SecurityError';
        throw err;
      },
    });
    try {
      const key = buildArchiveCacheKey({
        origin: 'https://archive.example.org',
        apiBase: '',
        principalKey: 'public',
      });
      expect(await readCachedArchiveBundle(key)).toBeNull();
      await expect(clearCachedArchiveBundles()).resolves.toBeUndefined();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'indexedDB');
      }
    }
  });
});
