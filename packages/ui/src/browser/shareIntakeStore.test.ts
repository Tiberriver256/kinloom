import { PWA_CLEAR_SHARE_INTAKE_MESSAGE, PWA_SHARE_INTAKE_TTL_MS } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  clearShareIntakeStore,
  consumeShareIntakePayload,
  pruneExpiredShareIntake,
  type ShareIntakeRecord,
} from './shareIntakeStore.js';

function createMockIndexedDb(records: Map<string, ShareIntakeRecord>): IDBFactory {
  return {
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
              get: (key: string) => {
                const getReq: { result?: ShareIntakeRecord | undefined; onsuccess?: () => void } = {};
                queueMicrotask(() => {
                  getReq.result = records.get(key);
                  getReq.onsuccess?.();
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                });
                return getReq;
              },
              delete: (key: string) => {
                records.delete(key);
              },
              clear: () => {
                records.clear();
                queueMicrotask(() => {
                  tx.oncomplete?.();
                });
              },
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
                  const entry = entries[idx++];
                  if (!entry) return;
                  const [key, value] = entry;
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
  } as unknown as IDBFactory;
}

describe('shareIntakeStore', () => {
  it('reads and immediately deletes a single-use payload and prunes expired records', async () => {
    const now = 1_700_000_000_000;
    const photo = new File([new Uint8Array([1, 2, 3, 4])], 'grandma-porch-1954.jpg', {
      type: 'image/jpeg',
    });
    const records = new Map<string, ShareIntakeRecord>([
      [
        'tok-1',
        {
          token: 'tok-1',
          createdAt: now - 10_000,
          expiresAt: now + PWA_SHARE_INTAKE_TTL_MS - 10_000,
          title: 'Grandma on the porch, 1954',
          text: '',
          url: '',
          files: [photo],
        },
      ],
      [
        'stale-tok',
        {
          token: 'stale-tok',
          createdAt: now - PWA_SHARE_INTAKE_TTL_MS - 1_000,
          expiresAt: now - 1_000,
          title: 'Expired item',
          text: '',
          url: '',
          files: [],
        },
      ],
    ]);
    const idb = createMockIndexedDb(records);

    const first = await consumeShareIntakePayload('tok-1', { now, indexedDbFactory: idb });
    expect(first.status).toBe('ready');
    if (first.status === 'ready') {
      expect(first.payload.title).toBe('Grandma on the porch, 1954');
      expect(first.payload.files).toHaveLength(1);
      expect(first.payload.files[0]?.name).toBe('grandma-porch-1954.jpg');
    }

    // Both consumed record and stale expired record are gone.
    expect(records.size).toBe(0);

    // Second read of the same single-use token returns missing.
    const second = await consumeShareIntakePayload('tok-1', { now, indexedDbFactory: idb });
    expect(second).toEqual({ status: 'missing' });
  });

  it('rejects and deletes payloads older than five minutes with zero residual entries', async () => {
    const now = 1_700_000_500_000;
    const records = new Map<string, ShareIntakeRecord>([
      [
        'expired-1',
        {
          token: 'expired-1',
          createdAt: now - PWA_SHARE_INTAKE_TTL_MS - 500,
          expiresAt: now - 500,
          title: 'Old photo',
          text: '',
          url: '',
          files: [],
        },
      ],
    ]);
    const idb = createMockIndexedDb(records);

    const res = await consumeShareIntakePayload('expired-1', { now, indexedDbFactory: idb });
    expect(res).toEqual({ status: 'expired' });
    expect(records.size).toBe(0);
  });

  it('enforces siteConfig.wiki.maxUploadBytes and handles fallback tokens', async () => {
    const now = 1_700_000_000_000;
    const largeFile = new File([new Uint8Array(2048)], 'huge-scan.pdf', { type: 'application/pdf' });
    const records = new Map<string, ShareIntakeRecord>([
      [
        'tok-big',
        {
          token: 'tok-big',
          createdAt: now,
          expiresAt: now + PWA_SHARE_INTAKE_TTL_MS,
          title: 'Big scan',
          text: '',
          url: '',
          files: [largeFile],
        },
      ],
    ]);
    const idb = createMockIndexedDb(records);

    const tooLarge = await consumeShareIntakePayload('tok-big', {
      now,
      maxUploadBytes: 1024,
      indexedDbFactory: idb,
    });
    expect(tooLarge).toEqual({
      status: 'too_large',
      maxUploadBytes: 1024,
      fileName: 'huge-scan.pdf',
      fileSize: 2048,
    });
    expect(records.size).toBe(0);

    expect(
      await consumeShareIntakePayload('too-large', { maxUploadBytes: 1024, indexedDbFactory: idb })
    ).toEqual({
      status: 'too_large',
      maxUploadBytes: 1024,
    });
    expect(await consumeShareIntakePayload('server-fallback', { indexedDbFactory: idb })).toEqual({
      status: 'server_fallback',
    });
    expect(await consumeShareIntakePayload('unavailable', { indexedDbFactory: idb })).toEqual({
      status: 'unavailable',
    });
    expect(await consumeShareIntakePayload('', { indexedDbFactory: idb })).toEqual({
      status: 'missing',
    });
    expect(await consumeShareIntakePayload('tok-x', { indexedDbFactory: null })).toEqual({
      status: 'unavailable',
    });
  });

  it('clears IndexedDB and sends CLEAR_SHARE_INTAKE to the active service worker', async () => {
    const now = 1_700_000_000_000;
    const records = new Map<string, ShareIntakeRecord>([
      [
        'tok-clear',
        {
          token: 'tok-clear',
          createdAt: now,
          expiresAt: now + PWA_SHARE_INTAKE_TTL_MS,
          title: 'Pending',
          text: '',
          url: '',
          files: [],
        },
      ],
    ]);
    const idb = createMockIndexedDb(records);
    const postMessage = vi.fn();

    await clearShareIntakeStore({
      indexedDbFactory: idb,
      serviceWorker: {
        controller: { postMessage } as unknown as ServiceWorker,
        getRegistration: vi.fn(),
      },
    });

    expect(postMessage).toHaveBeenCalledWith({ type: PWA_CLEAR_SHARE_INTAKE_MESSAGE });
    expect(records.size).toBe(0);
  });

  it('prunes expired records on startup without removing valid records and handles tx.onabort', async () => {
    const now = 1_700_000_000_000;
    const records = new Map<string, ShareIntakeRecord>([
      [
        'expired-startup',
        {
          token: 'expired-startup',
          createdAt: now - PWA_SHARE_INTAKE_TTL_MS - 1_000,
          expiresAt: now - 1_000,
          title: 'Stale',
          text: '',
          url: '',
          files: [],
        },
      ],
      [
        'fresh-startup',
        {
          token: 'fresh-startup',
          createdAt: now - 5_000,
          expiresAt: now + PWA_SHARE_INTAKE_TTL_MS,
          title: 'Fresh',
          text: '',
          url: '',
          files: [],
        },
      ],
    ]);

    const pruneIdb = {
      open: vi.fn(() => {
        const req: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = {};
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: vi.fn(),
          close: vi.fn(),
          transaction: () => {
            const tx: { objectStore: () => unknown; oncomplete?: () => void } = {
              objectStore: () => ({
                openCursor: () => {
                  const cursorReq: { result?: unknown; onsuccess?: () => void } = {};
                  const entries = Array.from(records.entries());
                  let idx = 0;
                  const advance = () => {
                    if (idx >= entries.length) {
                      cursorReq.result = null;
                      cursorReq.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                      return;
                    }
                    const entry = entries[idx++];
                    if (!entry) return;
                    const [key, value] = entry;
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
    } as unknown as IDBFactory;

    await pruneExpiredShareIntake({ now, indexedDbFactory: pruneIdb });
    expect(records.has('expired-startup')).toBe(false);
    expect(records.has('fresh-startup')).toBe(true);

    // Aborted transaction resolves safely to 'unavailable' on consume.
    const abortIdb = {
      open: vi.fn(() => {
        const req: { result?: unknown; onsuccess?: () => void } = {};
        const db = {
          objectStoreNames: { contains: () => true },
          close: vi.fn(),
          transaction: () => {
            const tx: { objectStore: () => unknown; onabort?: () => void; error?: Error } = {
              error: new Error('Aborted'),
              objectStore: () => ({
                get: () => {
                  queueMicrotask(() => tx.onabort?.());
                  return {};
                },
              }),
            };
            return tx;
          },
        };
        req.result = db;
        queueMicrotask(() => req.onsuccess?.());
        return req;
      }),
    } as unknown as IDBFactory;

    expect(await consumeShareIntakePayload('tok-abort', { indexedDbFactory: abortIdb })).toEqual({
      status: 'unavailable',
    });
  });
});
