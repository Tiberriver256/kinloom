export const PENDING_DYNAMIC_IMPORTS_KEY = Symbol.for('kinloom.pendingDynamicImports');

type GlobalWithPendingImports = typeof globalThis & {
  [PENDING_DYNAMIC_IMPORTS_KEY]?: Set<Promise<unknown>>;
};

function getPendingDynamicImports(): Set<Promise<unknown>> {
  const host = globalThis as GlobalWithPendingImports;
  let pending = host[PENDING_DYNAMIC_IMPORTS_KEY];
  if (!pending) {
    pending = new Set<Promise<unknown>>();
    host[PENDING_DYNAMIC_IMPORTS_KEY] = pending;
  }
  return pending;
}

/**
 * Track an in-flight dynamic import so jsdom teardown can drain unsettled
 * module loads before Vitest closes the shared worker environment.
 */
export function trackedImport<T>(loader: () => Promise<T>): Promise<T> {
  const pending = getPendingDynamicImports();
  const promise = loader();
  pending.add(promise);
  const cleanup = (): void => {
    pending.delete(promise);
  };
  promise.then(cleanup, cleanup);
  return promise;
}
