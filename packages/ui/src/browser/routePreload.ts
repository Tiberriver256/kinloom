import { trackedImport } from '../lib/trackedImport.js';

type RouteLoader = () => Promise<unknown>;

const routeLoaders = new Map<string, RouteLoader>();
const preloadedRoutes = new Set<string>();
let idleWarmScheduled = false;

interface NetworkConnectionHint {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}

function shouldSkipSpeculativePrefetch(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const conn = (navigator as Navigator & { readonly connection?: NetworkConnectionHint }).connection;
  if (!conn) {
    return false;
  }
  return Boolean(conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g');
}

function normalizeRouteKey(to: string): string {
  const pathOnly = to.split(/[?#]/, 1)[0] ?? '/';
  if (pathOnly === '/' || pathOnly === '' || pathOnly === '/people') {
    return '/';
  }
  if (pathOnly.startsWith('/person/')) {
    return '/person/';
  }
  if (pathOnly.startsWith('/place/')) {
    return '/place/';
  }
  if (pathOnly.startsWith('/places')) {
    return '/places';
  }
  if (pathOnly.startsWith('/time')) {
    return '/time';
  }
  if (pathOnly.startsWith('/tree')) {
    return '/tree';
  }
  if (pathOnly.startsWith('/map')) {
    return '/map';
  }
  if (pathOnly.startsWith('/evidence')) {
    return '/evidence';
  }
  if (pathOnly.startsWith('/kinship')) {
    return '/kinship';
  }
  if (pathOnly.startsWith('/changes')) {
    return '/changes';
  }
  if (pathOnly.startsWith('/research')) {
    return '/research';
  }
  if (pathOnly.startsWith('/admin')) {
    return '/admin';
  }
  return pathOnly;
}

/**
 * Registers lazy route-chunk loaders from the top-level app shell (`KinloomApp`)
 * so navigation chrome can trigger intent-based prefetching without importing `pages/*`.
 */
export function registerRoutePreloaders(loaders: Readonly<Record<string, RouteLoader>>): void {
  for (const [key, loader] of Object.entries(loaders)) {
    routeLoaders.set(key, loader);
  }
}

/**
 * Prefetches the JS/CSS route chunk for a destination path on user intent
 * (`pointerdown`, `mouseenter`, `focus`) so clicking a top-bar tab renders
 * synchronously without triggering a Suspense loading flash.
 */
export function preloadRouteChunk(to: string): void {
  const key = normalizeRouteKey(to);
  if (preloadedRoutes.has(key)) {
    return;
  }
  const loader = routeLoaders.get(key);
  if (!loader) {
    return;
  }
  preloadedRoutes.add(key);
  void trackedImport(loader).catch(() => {
    preloadedRoutes.delete(key);
  });
}

const PRIMARY_IDLE_ROUTES: readonly string[] = ['/', '/places', '/time', '/tree', '/evidence', '/person/'];

/**
 * Warms primary navigation route chunks during browser idle time after initial
 * paint, respecting `Save-Data` and slow (`2g` / `slow-2g`) connections.
 * Excludes `/map` (which loads MapLibre on intent) so background prefetch stays lightweight.
 * Returns a cleanup callback that cancels pending idle/timeout scheduling on unmount.
 */
export function schedulePrimaryRoutePrefetch(): () => void {
  if (idleWarmScheduled || typeof window === 'undefined' || shouldSkipSpeculativePrefetch()) {
    return () => {};
  }
  idleWarmScheduled = true;
  let fired = false;
  const runWarm = (): void => {
    fired = true;
    if (shouldSkipSpeculativePrefetch()) {
      return;
    }
    for (const route of PRIMARY_IDLE_ROUTES) {
      preloadRouteChunk(route);
    }
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof win.requestIdleCallback === 'function') {
    const idleId = win.requestIdleCallback(runWarm, { timeout: 2000 });
    return () => {
      if (!fired) {
        idleWarmScheduled = false;
        win.cancelIdleCallback?.(idleId);
      }
    };
  }
  const timerId = window.setTimeout(runWarm, 600);
  return () => {
    if (!fired) {
      idleWarmScheduled = false;
      window.clearTimeout(timerId);
    }
  };
}
