export type MapLibreModule = typeof import('maplibre-gl');

export interface LoadedMapLibre {
  readonly maplibre: MapLibreModule;
  readonly workerUrl: string;
}

let cached: LoadedMapLibre | null = null;
let pendingLoad: Promise<LoadedMapLibre> | null = null;

export function getCachedMapLibre(): LoadedMapLibre | null {
  return cached;
}

/**
 * Dynamically loads MapLibre GL, its Web Worker URL, and its stylesheet on demand
 * so `/map` renders its archival shell immediately without blocking on ~1 MB of WebGL code.
 */
export async function loadMapLibre(): Promise<LoadedMapLibre> {
  if (cached) {
    return cached;
  }
  if (!pendingLoad) {
    pendingLoad = Promise.all([
      import('maplibre-gl'),
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url').catch(() => ({ default: '' })),
      import('maplibre-gl/dist/maplibre-gl.css').catch(() => undefined),
    ])
      .then(([maplibre, workerMod]) => {
        const resolved: LoadedMapLibre = {
          maplibre,
          workerUrl: typeof workerMod.default === 'string' ? workerMod.default : '',
        };
        cached = resolved;
        return resolved;
      })
      .catch((err: unknown) => {
        pendingLoad = null;
        throw err;
      });
  }
  return pendingLoad;
}
