import {
  PWA_CLEAR_SHARE_INTAKE_MESSAGE,
  PWA_SHARE_INTAKE_DB_NAME,
  PWA_SHARE_INTAKE_STORE_NAME,
  PWA_SHARE_INTAKE_TTL_MS,
} from '@kinloom/core';

export const DEFAULT_SHARE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface ShareIntakeRecord {
  readonly token: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly title: string;
  readonly text: string;
  readonly url: string;
  readonly files: readonly File[];
}

export interface ShareIntakePayload {
  readonly title: string;
  readonly text: string;
  readonly url: string;
  readonly files: readonly File[];
}

export type ConsumeShareIntakeResult =
  | { readonly status: 'ready'; readonly payload: ShareIntakePayload }
  | { readonly status: 'expired' }
  | { readonly status: 'missing' }
  | {
      readonly status: 'too_large';
      readonly maxUploadBytes: number;
      readonly fileName?: string | undefined;
      readonly fileSize?: number | undefined;
    }
  | { readonly status: 'server_fallback' }
  | { readonly status: 'unavailable' };

export interface ConsumeShareIntakeOptions {
  readonly maxUploadBytes?: number | undefined;
  readonly now?: number | undefined;
  readonly indexedDbFactory?: IDBFactory | null | undefined;
}

export interface PruneShareIntakeOptions {
  readonly now?: number | undefined;
  readonly indexedDbFactory?: IDBFactory | null | undefined;
}

export interface ClearShareIntakeOptions {
  readonly indexedDbFactory?: IDBFactory | null | undefined;
  readonly serviceWorker?: Pick<ServiceWorkerContainer, 'controller' | 'getRegistration'> | null | undefined;
}

function resolveIdbFactory(override?: IDBFactory | null): IDBFactory | null {
  if (override !== undefined) {
    return override;
  }
  return typeof indexedDB !== 'undefined' ? indexedDB : null;
}

function openShareIntakeDatabase(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(PWA_SHARE_INTAKE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PWA_SHARE_INTAKE_STORE_NAME)) {
        db.createObjectStore(PWA_SHARE_INTAKE_STORE_NAME, { keyPath: 'token' });
      }
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('Unable to open share intake store.'));
    };
  });
}

function isRecordExpired(record: ShareIntakeRecord, now: number): boolean {
  if (typeof record.expiresAt === 'number' && record.expiresAt <= now) {
    return true;
  }
  if (typeof record.createdAt === 'number' && now - record.createdAt >= PWA_SHARE_INTAKE_TTL_MS) {
    return true;
  }
  return false;
}

function pruneExpiredCursor(store: IDBObjectStore, now: number, excludeToken?: string): void {
  if (typeof store.openCursor !== 'function') {
    return;
  }
  const cursorReq = store.openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) {
      return;
    }
    const val = cursor.value as Partial<ShareIntakeRecord> | undefined;
    const key = typeof val?.token === 'string' ? val.token : String(cursor.key);
    if (
      key !== excludeToken &&
      (!val ||
        typeof val.expiresAt !== 'number' ||
        val.expiresAt <= now ||
        (typeof val.createdAt === 'number' && now - val.createdAt >= PWA_SHARE_INTAKE_TTL_MS))
    ) {
      cursor.delete();
    }
    cursor.continue();
  };
}

/**
 * Reads a single-use Web Share Target payload from IndexedDB (`kinloom-share-intake`),
 * immediately deletes it (and prunes any expired entries), and enforces `maxUploadBytes`.
 */
export async function consumeShareIntakePayload(
  token: string | null | undefined,
  options?: ConsumeShareIntakeOptions
): Promise<ConsumeShareIntakeResult> {
  const trimmed = token?.trim() ?? '';
  const maxUploadBytes =
    typeof options?.maxUploadBytes === 'number' && options.maxUploadBytes > 0
      ? options.maxUploadBytes
      : DEFAULT_SHARE_MAX_UPLOAD_BYTES;
  if (!trimmed) {
    return { status: 'missing' };
  }
  if (trimmed === 'server-fallback') {
    return { status: 'server_fallback' };
  }
  if (trimmed === 'unavailable') {
    return { status: 'unavailable' };
  }
  if (trimmed === 'too-large') {
    return { status: 'too_large', maxUploadBytes };
  }

  const idb = resolveIdbFactory(options?.indexedDbFactory);
  if (!idb) {
    return { status: 'unavailable' };
  }

  const now = options?.now ?? Date.now();

  let db: IDBDatabase | null = null;
  try {
    db = await openShareIntakeDatabase(idb);
    const activeDb = db;
    const record = await new Promise<ShareIntakeRecord | null>((resolve, reject) => {
      const tx = activeDb.transaction(PWA_SHARE_INTAKE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PWA_SHARE_INTAKE_STORE_NAME);
      let found: ShareIntakeRecord | null = null;

      const getReq = store.get(trimmed);
      getReq.onsuccess = () => {
        const raw = getReq.result as ShareIntakeRecord | undefined;
        found = raw ?? null;
        if (found) {
          store.delete(trimmed);
        }
        pruneExpiredCursor(store, now, trimmed);
      };
      getReq.onerror = () => {
        reject(getReq.error ?? new Error('Unable to read share intake payload.'));
      };
      tx.oncomplete = () => {
        resolve(found);
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('Share intake transaction failed.'));
      };
      tx.onabort = () => {
        reject(tx.error ?? new Error('Share intake transaction aborted.'));
      };
    });

    if (!record) {
      return { status: 'missing' };
    }

    if (isRecordExpired(record, now)) {
      return { status: 'expired' };
    }

    const files = Array.isArray(record.files) ? record.files : [];
    for (const file of files) {
      if (file.size > maxUploadBytes) {
        return {
          status: 'too_large',
          maxUploadBytes,
          fileName: file.name,
          fileSize: file.size,
        };
      }
    }

    return {
      status: 'ready',
      payload: {
        title: typeof record.title === 'string' ? record.title : '',
        text: typeof record.text === 'string' ? record.text : '',
        url: typeof record.url === 'string' ? record.url : '',
        files,
      },
    };
  } catch {
    return { status: 'unavailable' };
  } finally {
    db?.close();
  }
}

/**
 * Best-effort startup cleanup that prunes any expired entries in `kinloom-share-intake`
 * (for example, payloads abandoned behind `PrivateArchiveGate`).
 */
export async function pruneExpiredShareIntake(options?: PruneShareIntakeOptions): Promise<void> {
  const idb = resolveIdbFactory(options?.indexedDbFactory);
  if (!idb) {
    return;
  }
  const now = options?.now ?? Date.now();
  let db: IDBDatabase | null = null;
  try {
    db = await openShareIntakeDatabase(idb);
    const activeDb = db;
    await new Promise<void>((resolve, reject) => {
      const tx = activeDb.transaction(PWA_SHARE_INTAKE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PWA_SHARE_INTAKE_STORE_NAME);
      pruneExpiredCursor(store, now);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Unable to prune share intake store.'));
      tx.onabort = () => reject(tx.error ?? new Error('Share intake prune transaction aborted.'));
    });
  } catch {
    // Best-effort cleanup when IndexedDB is restricted.
  } finally {
    db?.close();
  }
}

/**
 * Purges all ephemeral share payloads from both the active Service Worker
 * (via `CLEAR_SHARE_INTAKE` message) and IndexedDB (`kinloom-share-intake`).
 */
export async function clearShareIntakeStore(options?: ClearShareIntakeOptions): Promise<void> {
  const swContainer =
    options?.serviceWorker !== undefined
      ? options.serviceWorker
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
        : null;

  if (swContainer) {
    try {
      swContainer.controller?.postMessage({ type: PWA_CLEAR_SHARE_INTAKE_MESSAGE });
    } catch {
      // Ignore postMessage errors if controller is detached.
    }
    if (!swContainer.controller && typeof swContainer.getRegistration === 'function') {
      try {
        const reg = await swContainer.getRegistration();
        reg?.active?.postMessage({ type: PWA_CLEAR_SHARE_INTAKE_MESSAGE });
      } catch {
        // Ignore registration lookup failures.
      }
    }
  }

  const idb = resolveIdbFactory(options?.indexedDbFactory);
  if (!idb) {
    return;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openShareIntakeDatabase(idb);
    const activeDb = db;
    await new Promise<void>((resolve, reject) => {
      const tx = activeDb.transaction(PWA_SHARE_INTAKE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PWA_SHARE_INTAKE_STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Unable to clear share intake store.'));
      tx.onabort = () => reject(tx.error ?? new Error('Share intake clear transaction aborted.'));
    });
  } catch {
    // Best-effort wipe when IndexedDB is restricted.
  } finally {
    db?.close();
  }
}
