import type { ChangeKind } from '@kinloom/core/changesets';

export const CONTINUATION_WINDOW_MS = 60 * 60 * 1000;

const STORAGE_KEY_PREFIX = 'kinloom:continuation:';

export interface ContinuationWindowEntry {
  readonly authorId: string;
  readonly primaryPersonId: string;
  readonly changeKind: ChangeKind;
  readonly sourceKey: string | null;
  readonly headline: string;
  readonly editCount: number;
  readonly lastSavedAtMs: number;
  readonly batchId: string;
}

export type ContinuationSplitReason = 'person' | 'change_kind' | 'source';

export interface ContinuationMatchResult {
  readonly status: 'none' | 'continue' | 'auto_split';
  readonly splitReason?: ContinuationSplitReason | undefined;
}

const memoryStore = new Map<string, ContinuationWindowEntry>();

function getStorageKey(authorId: string, primaryPersonId: string): string {
  return `${STORAGE_KEY_PREFIX}${authorId}::${primaryPersonId}`;
}

function getSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isValidEntry(candidate: unknown): candidate is ContinuationWindowEntry {
  if (typeof candidate !== 'object' || candidate === null) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj['authorId'] === 'string' &&
    typeof obj['primaryPersonId'] === 'string' &&
    typeof obj['changeKind'] === 'string' &&
    (obj['sourceKey'] === null || typeof obj['sourceKey'] === 'string') &&
    typeof obj['headline'] === 'string' &&
    typeof obj['editCount'] === 'number' &&
    typeof obj['lastSavedAtMs'] === 'number' &&
    typeof obj['batchId'] === 'string'
  );
}

function readRawFromStorage(key: string): ContinuationWindowEntry | null {
  const fromMemory = memoryStore.get(key);
  if (fromMemory) {
    return fromMemory;
  }
  const storage = getSessionStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (isValidEntry(parsed)) {
      memoryStore.set(key, parsed);
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function writeRawToStorage(key: string, entry: ContinuationWindowEntry): void {
  memoryStore.set(key, entry);
  const storage = getSessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(entry));
  } catch {
    // Ignore quota or privacy mode errors; in-memory store still works.
  }
}

function removeRawFromStorage(key: string): void {
  memoryStore.delete(key);
  const storage = getSessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

export function isContinuationWindowActive(
  entry: ContinuationWindowEntry | null,
  nowMs: number = Date.now()
): entry is ContinuationWindowEntry {
  if (!entry) {
    return false;
  }
  return nowMs - entry.lastSavedAtMs <= CONTINUATION_WINDOW_MS && nowMs >= entry.lastSavedAtMs - 60_000;
}

export function readContinuationWindow(
  authorId: string,
  primaryPersonId: string,
  nowMs: number = Date.now()
): ContinuationWindowEntry | null {
  if (!authorId || !primaryPersonId) {
    return null;
  }
  const key = getStorageKey(authorId, primaryPersonId);
  const entry = readRawFromStorage(key);
  if (!entry) {
    return null;
  }
  if (!isContinuationWindowActive(entry, nowMs)) {
    removeRawFromStorage(key);
    return null;
  }
  return entry;
}

export function readLatestAuthorContinuation(
  authorId: string,
  nowMs: number = Date.now()
): ContinuationWindowEntry | null {
  if (!authorId) {
    return null;
  }
  const prefix = `${STORAGE_KEY_PREFIX}${authorId}::`;
  const storage = getSessionStorage();
  if (storage) {
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key?.startsWith(prefix)) {
          readRawFromStorage(key);
        }
      }
    } catch {
      // Ignore storage iteration errors.
    }
  }

  let latest: ContinuationWindowEntry | null = null;
  for (const [key, entry] of memoryStore.entries()) {
    if (!key.startsWith(prefix)) {
      continue;
    }
    if (!isContinuationWindowActive(entry, nowMs)) {
      removeRawFromStorage(key);
      continue;
    }
    if (!latest || entry.lastSavedAtMs > latest.lastSavedAtMs) {
      latest = entry;
    }
  }
  return latest;
}

export function evaluateContinuationMatch(
  activeWindow: ContinuationWindowEntry | null,
  current: {
    readonly primaryPersonId: string;
    readonly changeKind: ChangeKind;
    readonly sourceKey: string | null;
  },
  nowMs: number = Date.now()
): ContinuationMatchResult {
  if (!isContinuationWindowActive(activeWindow, nowMs)) {
    return { status: 'none' };
  }
  if (activeWindow.primaryPersonId !== current.primaryPersonId) {
    return { status: 'auto_split', splitReason: 'person' };
  }
  if (activeWindow.changeKind !== current.changeKind) {
    return { status: 'auto_split', splitReason: 'change_kind' };
  }
  if ((activeWindow.sourceKey ?? null) !== (current.sourceKey ?? null)) {
    return { status: 'auto_split', splitReason: 'source' };
  }
  return { status: 'continue' };
}

export function recordContinuationSave(params: {
  readonly authorId: string;
  readonly primaryPersonId: string;
  readonly changeKind: ChangeKind;
  readonly sourceKey: string | null;
  readonly headline: string;
  readonly mode: 'continue' | 'separate';
  readonly previousWindow?: ContinuationWindowEntry | null | undefined;
  readonly nowMs?: number | undefined;
}): ContinuationWindowEntry {
  const nowMs = params.nowMs ?? Date.now();
  const key = getStorageKey(params.authorId, params.primaryPersonId);
  const existing =
    params.previousWindow ?? readContinuationWindow(params.authorId, params.primaryPersonId, nowMs);
  const canContinue = params.mode === 'continue' && isContinuationWindowActive(existing, nowMs);

  const nextEntry: ContinuationWindowEntry = canContinue
    ? {
        authorId: params.authorId,
        primaryPersonId: params.primaryPersonId,
        changeKind: params.changeKind,
        sourceKey: params.sourceKey,
        headline: params.headline.trim() || existing.headline,
        editCount: existing.editCount + 1,
        lastSavedAtMs: nowMs,
        batchId: existing.batchId,
      }
    : {
        authorId: params.authorId,
        primaryPersonId: params.primaryPersonId,
        changeKind: params.changeKind,
        sourceKey: params.sourceKey,
        headline: params.headline.trim(),
        editCount: 1,
        lastSavedAtMs: nowMs,
        batchId: `cont_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      };

  writeRawToStorage(key, nextEntry);
  return nextEntry;
}

export function formatContinuationElapsed(lastSavedAtMs: number, nowMs: number = Date.now()): string {
  const elapsedMinutes = Math.max(0, Math.floor((nowMs - lastSavedAtMs) / 60_000));
  if (elapsedMinutes < 1) {
    return 'moments ago';
  }
  return `${elapsedMinutes} min ago`;
}

export function clearContinuationWindows(): void {
  memoryStore.clear();
  const storage = getSessionStorage();
  if (!storage) {
    return;
  }
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(STORAGE_KEY_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage clear errors.
  }
}
