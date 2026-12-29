export const PENDING_OBJECT_URL_REVOCATIONS_KEY = Symbol.for('kinloom.pendingObjectUrlRevocations');

type GlobalWithPendingObjectUrlRevocations = typeof globalThis & {
  [PENDING_OBJECT_URL_REVOCATIONS_KEY]?: Set<number>;
};

function getPendingObjectUrlRevocations(): Set<number> {
  const host = globalThis as GlobalWithPendingObjectUrlRevocations;
  let pending = host[PENDING_OBJECT_URL_REVOCATIONS_KEY];
  if (!pending) {
    pending = new Set<number>();
    host[PENDING_OBJECT_URL_REVOCATIONS_KEY] = pending;
  }
  return pending;
}

/**
 * Schedule deferred revocation of a temporary Blob object URL and track the
 * timer handle on the shared global symbol so jsdom teardown cancels pending
 * revocations consistently without pulling download/export helpers into startup.
 */
export function scheduleObjectUrlRevocation(url: string, delayMs = 1000): void {
  const pending = getPendingObjectUrlRevocations();
  const timerId = window.setTimeout(() => {
    pending.delete(timerId);
    URL.revokeObjectURL(url);
  }, delayMs);
  pending.add(timerId);
}
