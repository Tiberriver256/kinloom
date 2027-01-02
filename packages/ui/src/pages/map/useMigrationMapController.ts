import type { ArchiveBundle, KinloomSiteConfig, MapJourneyState, MigrationStop, Place } from '@kinloom/core';
import { journeyNext, journeyPrev, journeyReset, journeyTick } from '@kinloom/core';
import { filterByDate } from '@openhistoricalmap/maplibre-gl-dates';
import type { FeatureCollection } from 'geojson';
import type {
  AttributionControl as AttributionControlType,
  ErrorEvent,
  Map as MapLibreMap,
  MapSourceDataEvent,
  StyleSpecification,
} from 'maplibre-gl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  activateOpenFreeMapVectorBackdrop,
  buildFastArchivalStyle,
  OPENFREEMAP_SOURCE_ID,
} from '../../browser/archivalBasemapStyle.js';
import { loadArchivalOhmStyle, OHM_STYLE_URL, OVERVIEW_REFERENCE_YEAR } from '../../browser/ohmStyle.js';
import { readResolvedDarkMode, subscribeResolvedDarkMode } from '../../hooks/useThemePreference.js';
import { getCachedMapLibre, loadMapLibre, type MapLibreModule } from './loadMapLibre.js';
import {
  applyMapThemeToLayers,
  ensureMapLibreConfigured,
  getFitOptions,
  setPeriodBasemap,
  syncFamilyOverlay,
  syncFamilyOverlayTransientState,
} from './mapLibreLayers.js';
import {
  computeAntimeridianSafeBounds,
  type HistoricalMapStatus,
  type MapBasemapStyle,
} from './mapOverlayData.js';

export interface UseMigrationMapControllerParams {
  readonly loading: boolean;
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly placesBySlug: ReadonlyMap<string, Place>;
  readonly searchParams: URLSearchParams;
  readonly allStopsForPerson: readonly MigrationStop[];
  readonly stops: readonly MigrationStop[];
  readonly stopIds: readonly string[];
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly selectedStop: MigrationStop | null;
  readonly selectedStopId: string | null;
  readonly stepIndex: number;
  readonly playing: boolean;
  readonly drawerExpanded: boolean;
  readonly overlay: FeatureCollection;
  readonly segmentToStopIndex?: readonly number[] | undefined;
  readonly defaultBounds: [[number, number], [number, number]];
  readonly setSelectedPersonId: React.Dispatch<React.SetStateAction<string>>;
  readonly setSelectedStopId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setStepIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setDrawerExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  readonly applyJourney: (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => void;
  readonly onCanvasSelectStop?: ((stopId: string | null) => void) | undefined;
}

export const OHM_STYLE_RETRY_DELAYS_MS = [1500, 4000] as const;

export interface MigrationMapController {
  readonly mapHostRef: React.RefObject<(HTMLDivElement & { kinloomMigrationMap?: MapLibreMap }) | null>;
  readonly toolbarRef: React.RefObject<HTMLDivElement | null>;
  readonly cardRef: React.RefObject<HTMLDivElement | null>;
  readonly dockRef: React.RefObject<HTMLDivElement | null>;
  readonly basemapStyle: MapBasemapStyle;
  readonly historicalMap: HistoricalMapStatus;
  readonly cardSide: 'left' | 'right';
  readonly setBasemapStyle: (next: MapBasemapStyle) => void;
  readonly handlePan: (direction: 'up' | 'down' | 'left' | 'right') => void;
  readonly handleZoomIn: () => void;
  readonly handleZoomOut: () => void;
  readonly handleFitClick: () => void;
  readonly retryHistoricalMap: () => void;
}

function startJourneyPlaybackLoop(options: {
  readonly mapRef: React.RefObject<MapLibreMap | null>;
  readonly journeyRef: React.RefObject<MapJourneyState>;
  readonly stopIdsRef: React.RefObject<readonly string[]>;
  readonly applyJourney: (next: MapJourneyState, options?: { readonly replaceUrl?: boolean }) => void;
}): () => void {
  const { mapRef, journeyRef, stopIdsRef, applyJourney } = options;
  let cancelled = false;
  let tickTimer: number | undefined;
  let renderFallbackTimer: number | undefined;
  let activeRenderListener: (() => void) | null = null;

  const waitForNextTick = (): void => {
    if (cancelled) {
      return;
    }
    const scheduleAdvance = (): void => {
      if (cancelled) {
        return;
      }
      window.clearTimeout(tickTimer);
      tickTimer = window.setTimeout(() => {
        tickTimer = undefined;
        if (cancelled) {
          return;
        }
        const next = journeyTick(journeyRef.current, [...stopIdsRef.current]);
        applyJourney(next, { replaceUrl: true });
        if (next.playing) {
          waitForNextTick();
        }
      }, 950);
    };

    const map = mapRef.current;
    if (!map) {
      scheduleAdvance();
      return;
    }
    let fired = false;
    const onReady = (): void => {
      if (fired || cancelled) {
        return;
      }
      fired = true;
      activeRenderListener = null;
      window.clearTimeout(renderFallbackTimer);
      renderFallbackTimer = undefined;
      scheduleAdvance();
    };
    activeRenderListener = onReady;
    map.once('render', onReady);
    window.clearTimeout(renderFallbackTimer);
    renderFallbackTimer = window.setTimeout(onReady, 350);
  };

  waitForNextTick();
  return (): void => {
    cancelled = true;
    const map = mapRef.current;
    if (map && activeRenderListener) {
      map.off('render', activeRenderListener);
    }
    window.clearTimeout(tickTimer);
    window.clearTimeout(renderFallbackTimer);
  };
}

function scheduleDeferredTimeout(
  previousId: number | undefined,
  callback: () => void,
  delayMs: number
): number {
  window.clearTimeout(previousId);
  return window.setTimeout(callback, delayMs);
}
function attachMapListeners(
  map: MapLibreMap,
  onStyle: () => void,
  onSourceData: (event: MapSourceDataEvent) => void,
  onError: (event: ErrorEvent) => void,
  onUserCanvasInteract: (ev: { originalEvent?: unknown }) => void
): () => void {
  map.on('style.load', onStyle);
  map.on('sourcedata', onSourceData);
  map.on('error', onError);
  map.on('dragstart', onUserCanvasInteract);
  map.on('zoomstart', onUserCanvasInteract);
  return (): void => {
    map.off('style.load', onStyle);
    map.off('sourcedata', onSourceData);
    map.off('error', onError);
    map.off('dragstart', onUserCanvasInteract);
    map.off('zoomstart', onUserCanvasInteract);
  };
}
export function useMigrationMapController(params: UseMigrationMapControllerParams): MigrationMapController {
  const {
    loading,
    bundle,
    siteConfig,
    placesBySlug,
    searchParams,
    allStopsForPerson,
    stops,
    stopIds,
    selectedPersonId,
    selectedEraId,
    selectedStop,
    selectedStopId,
    stepIndex,
    playing,
    drawerExpanded,
    overlay,
    segmentToStopIndex,
    defaultBounds,
    setSelectedPersonId,
    setSelectedStopId,
    setPlaying,
    setStepIndex,
    setDrawerExpanded,
    applyJourney,
    onCanvasSelectStop,
  } = params;

  const mapHostRef = useRef<(HTMLDivElement & { kinloomMigrationMap?: MapLibreMap }) | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleLoadedRef = useRef(false);
  const usingOhmStyleRef = useRef(false);
  const historicalFailedRef = useRef(false);
  const hasLoadedOpenFreeMapTileRef = useRef(false);
  const openFreeMapBackdropActivatedRef = useRef(false);
  const pendingBoundsRef = useRef<[[number, number], [number, number]] | null>(null);
  const programmaticMoveRef = useRef(false);
  const lastHandledPersonParamRef = useRef<string | null>(null);
  const lastAppliedDateRef = useRef<string | null>(null);
  const prevFilterKeyRef = useRef(`${selectedPersonId}:${selectedEraId}`);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const lastToolbarBottomPxRef = useRef<number | null>(null);
  const lastDockHeightPxRef = useRef<number | null>(null);
  const retryTriggerRef = useRef<(() => void) | null>(null);
  const switchBasemapTriggerRef = useRef<((next: MapBasemapStyle) => void) | null>(null);
  const basemapStyleRef = useRef<MapBasemapStyle>('modern');
  const prevSelectedStopIdRef = useRef<string | null>(null);

  const [basemapStyle, setBasemapStyleState] = useState<MapBasemapStyle>('modern');
  const [historicalMap, setHistoricalMap] = useState<HistoricalMapStatus>({ kind: 'modern' });
  const [cardSide, setCardSide] = useState<'left' | 'right'>('right');

  const journey: MapJourneyState = { stepIndex, playing, selectedStopId };
  const journeyRef = useRef(journey);
  const stopIdsRef = useRef(stopIds);
  const selectStopCallbackRef = useRef<(id: string | null) => void>((id) => {
    if (onCanvasSelectStop) {
      onCanvasSelectStop(id);
    } else {
      setSelectedStopId(id);
    }
  });
  useEffect(() => {
    journeyRef.current = journey;
    stopIdsRef.current = stopIds;
    selectStopCallbackRef.current = (id) => {
      if (onCanvasSelectStop) {
        onCanvasSelectStop(id);
      } else {
        setSelectedStopId(id);
      }
    };
  });

  const latestSegmentIndex = (() => {
    if (stepIndex < 0 || !segmentToStopIndex || segmentToStopIndex.length === 0) {
      return -1;
    }
    let lastIdx = -1;
    for (let i = 0; i < segmentToStopIndex.length; i += 1) {
      if ((segmentToStopIndex[i] ?? Infinity) <= stepIndex) {
        lastIdx = i;
      }
    }
    return lastIdx;
  })();

  const overlayRef = useRef(overlay);
  const transientStateRef = useRef({
    selectedStopId: selectedStop?.id ?? null,
    stepIndex,
    latestSegmentIndex,
  });
  useLayoutEffect(() => {
    overlayRef.current = overlay;
    transientStateRef.current = {
      selectedStopId: selectedStop?.id ?? null,
      stepIndex,
      latestSegmentIndex,
    };
  });

  const eraYear = selectedStop?.year ?? (stepIndex >= 0 ? stops[stepIndex]?.year : null);

  const syncOverlayOffsets = useCallback((): void => {
    const pageEl = mapHostRef.current?.parentElement;
    if (!pageEl) {
      return;
    }
    const tbEl = toolbarRef.current;
    const dockEl = dockRef.current;

    // Batch all layout reads before CSS custom property writes to avoid read-write-read reflow.
    const pageRect = pageEl.getBoundingClientRect();
    const tbRect = tbEl ? tbEl.getBoundingClientRect() : null;
    const dockRect = dockEl ? dockEl.getBoundingClientRect() : null;

    if (tbRect && tbRect.height > 0) {
      const bottomOffset = Math.max(52, Math.ceil(tbRect.bottom - pageRect.top));
      if (lastToolbarBottomPxRef.current !== bottomOffset) {
        lastToolbarBottomPxRef.current = bottomOffset;
        pageEl.style.setProperty('--map-toolbar-bottom', `${bottomOffset}px`);
      }
    }
    if (dockRect && dockRect.height > 0) {
      const dockHeight = Math.ceil(dockRect.height);
      if (lastDockHeightPxRef.current !== dockHeight) {
        lastDockHeightPxRef.current = dockHeight;
        pageEl.style.setProperty('--map-dock-height', `${dockHeight}px`);
      }
    }
  }, []);

  const measureFitOptions = useCallback((hasSelectedStop: boolean, drawerBottomPx?: number) => {
    const hostRect = mapHostRef.current?.getBoundingClientRect();
    const viewportWidth =
      hostRect && hostRect.width > 0
        ? hostRect.width
        : typeof window !== 'undefined'
          ? window.innerWidth
          : 1280;
    const viewportHeight =
      hostRect && hostRect.height > 0
        ? hostRect.height
        : typeof window !== 'undefined'
          ? window.innerHeight
          : undefined;
    const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 0;

    let bottomDockHeight = 0;
    const dockEl = dockRef.current;
    if (dockEl) {
      const dockRect = dockEl.getBoundingClientRect();
      if (dockRect.height > 0) {
        bottomDockHeight = dockRect.height;
      } else {
        const playbackBar = dockEl.querySelector<HTMLElement>('[data-map-playback-bar="true"]');
        const barRect = playbackBar?.getBoundingClientRect();
        if (barRect && barRect.height > 0) {
          bottomDockHeight =
            hostRect && hostRect.bottom > barRect.top ? hostRect.bottom - barRect.top : barRect.height + 18;
        }
      }
    }

    return getFitOptions(hasSelectedStop, drawerBottomPx, {
      viewportWidth,
      viewportHeight,
      toolbarHeight: toolbarHeight > 0 ? toolbarHeight : undefined,
      bottomDockHeight: bottomDockHeight > 0 ? bottomDockHeight : undefined,
    });
  }, []);

  const fitCameraBounds = useCallback(
    (bounds: [[number, number], [number, number]], hasSelectedStop: boolean) => {
      const map = mapRef.current;
      if (!map) {
        pendingBoundsRef.current = bounds;
        return;
      }
      pendingBoundsRef.current = null;
      programmaticMoveRef.current = true;
      map.fitBounds(bounds, measureFitOptions(hasSelectedStop));
      window.setTimeout(() => {
        programmaticMoveRef.current = false;
      }, 60);
    },
    [measureFitOptions]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure dock/toolbar offsets synchronously whenever stop selection or drawer state changes
  useLayoutEffect(() => {
    if (loading || !bundle) {
      return;
    }
    syncOverlayOffsets();
  }, [loading, bundle, selectedStop, drawerExpanded, stops.length, syncOverlayOffsets]);

  useEffect(() => {
    if (loading || !bundle) {
      return undefined;
    }
    const host = mapHostRef.current;
    const toolbar = toolbarRef.current;
    if (!host && !toolbar) {
      return undefined;
    }

    syncOverlayOffsets();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    let lastHostWidth = host ? host.clientWidth : 0;
    let lastHostHeight = host ? host.clientHeight : 0;
    const observer = new ResizeObserver((entries) => {
      syncOverlayOffsets();
      if (!host) {
        return;
      }
      const hostEntry = entries.find((entry) => entry.target === host);
      if (!hostEntry) {
        return;
      }
      const nextWidth = Math.round(hostEntry.contentRect?.width ?? host.clientWidth);
      const nextHeight = Math.round(hostEntry.contentRect?.height ?? host.clientHeight);
      if (nextWidth === lastHostWidth && nextHeight === lastHostHeight) {
        return;
      }
      lastHostWidth = nextWidth;
      lastHostHeight = nextHeight;
      const active = mapRef.current;
      if (active && typeof active.resize === 'function') {
        active.resize();
      }
    });
    if (host) {
      observer.observe(host);
    }
    if (toolbar) {
      observer.observe(toolbar);
    }
    const dock = dockRef.current;
    if (dock) {
      observer.observe(dock);
    }
    return (): void => {
      observer.disconnect();
    };
  }, [loading, bundle, syncOverlayOffsets]);

  const defaultBoundsRef = useRef(defaultBounds);
  useLayoutEffect(() => {
    defaultBoundsRef.current = defaultBounds;
  });

  useEffect(() => {
    if (loading || !bundle) {
      return undefined;
    }
    const host = mapHostRef.current;
    if (!host) {
      return undefined;
    }

    let cancelled = false;
    styleLoadedRef.current = false;
    usingOhmStyleRef.current = false;
    historicalFailedRef.current = false;
    hasLoadedOpenFreeMapTileRef.current = false;
    openFreeMapBackdropActivatedRef.current = false;
    lastAppliedDateRef.current = null;
    let activeAttribution: AttributionControlType | null = null;
    let loadedMapLibre: MapLibreModule | null = null;
    let errorFallbackTimer: number | undefined;
    let pendingMoveTimer: number | undefined;
    let retryTimer: number | undefined;
    let loadGeneration = 0;
    let mountedMap: MapLibreMap | null = null;
    let detachMapListeners: (() => void) | null = null;

    const boundFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

    const buildAttributionControl = (
      maplibre: MapLibreModule,
      mode: MapBasemapStyle
    ): AttributionControlType =>
      new maplibre.AttributionControl({
        compact: true,
        customAttribution:
          mode === 'historical'
            ? [
                '<a href="https://www.openhistoricalmap.org/" target="_blank" rel="noopener noreferrer">OpenHistoricalMap</a>',
                '<a href="https://maplibre.org/" target="_blank" rel="noopener noreferrer">MapLibre</a>',
              ]
            : ['<a href="https://maplibre.org/" target="_blank" rel="noopener noreferrer">MapLibre</a>'],
      });

    const replaceAttribution = (map: MapLibreMap, mode: MapBasemapStyle): void => {
      if (!loadedMapLibre) {
        return;
      }
      if (activeAttribution && typeof map.removeControl === 'function') {
        map.removeControl(activeAttribution);
      }
      activeAttribution = buildAttributionControl(loadedMapLibre, mode);
      map.addControl(activeAttribution, 'bottom-left');
      // MapLibre v5 defaults compact AttributionControl to expanded (`open` + `maplibregl-compact-show`)
      // until the first map move; start collapsed so mobile viewports do not flash and snap shut on first touch.
      const attribEl = host.querySelector<HTMLElement>('.maplibregl-ctrl-attrib.maplibregl-compact');
      if (attribEl) {
        attribEl.removeAttribute('open');
        attribEl.classList.remove('maplibregl-compact-show');
      }
    };

    const initialIsDark = readResolvedDarkMode();
    const unsubscribeTheme = subscribeResolvedDarkMode((isDark) => {
      const map = mapRef.current;
      if (map && styleLoadedRef.current) {
        applyMapThemeToLayers(map, isDark);
      }
    });

    const startOhmLoad = (mapInstance: MapLibreMap, retryIndex: number, generation: number): void => {
      if (
        cancelled ||
        mapRef.current !== mapInstance ||
        generation !== loadGeneration ||
        basemapStyleRef.current !== 'historical'
      ) {
        return;
      }
      const darkAtStart = readResolvedDarkMode();
      void loadArchivalOhmStyle(OVERVIEW_REFERENCE_YEAR, boundFetch, darkAtStart)
        .then(async (archivalStyle) => {
          if (
            cancelled ||
            mapRef.current !== mapInstance ||
            generation !== loadGeneration ||
            basemapStyleRef.current !== 'historical'
          ) {
            return;
          }
          const darkNow = readResolvedDarkMode();
          const resolvedStyle =
            darkNow === darkAtStart
              ? archivalStyle
              : await loadArchivalOhmStyle(OVERVIEW_REFERENCE_YEAR, boundFetch, darkNow);
          if (
            cancelled ||
            mapRef.current !== mapInstance ||
            generation !== loadGeneration ||
            basemapStyleRef.current !== 'historical'
          ) {
            return;
          }
          usingOhmStyleRef.current = true;
          historicalFailedRef.current = false;
          styleLoadedRef.current = false;
          replaceAttribution(mapInstance, 'historical');
          mapInstance.setStyle(resolvedStyle);
        })
        .catch(() => {
          if (
            cancelled ||
            mapRef.current !== mapInstance ||
            generation !== loadGeneration ||
            basemapStyleRef.current !== 'historical'
          ) {
            return;
          }
          usingOhmStyleRef.current = false;
          const nextDelay = OHM_STYLE_RETRY_DELAYS_MS[retryIndex];
          if (nextDelay !== undefined) {
            historicalFailedRef.current = false;
            setHistoricalMap({ kind: 'retrying' });
            retryTimer = scheduleDeferredTimeout(
              retryTimer,
              () => {
                retryTimer = undefined;
                startOhmLoad(mapInstance, retryIndex + 1, generation);
              },
              nextDelay
            );
            return;
          }
          historicalFailedRef.current = true;
          setHistoricalMap({ kind: 'failed' });
        });
    };

    const triggerFreshOhmLoad = (mapInstance: MapLibreMap): void => {
      if (cancelled || mapRef.current !== mapInstance) {
        return;
      }
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      window.clearTimeout(errorFallbackTimer);
      errorFallbackTimer = undefined;
      loadGeneration += 1;
      historicalFailedRef.current = false;
      setHistoricalMap({ kind: 'pending' });
      startOhmLoad(mapInstance, 0, loadGeneration);
    };

    const switchToModernStyle = (mapInstance: MapLibreMap): void => {
      if (cancelled || mapRef.current !== mapInstance) {
        return;
      }
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      window.clearTimeout(errorFallbackTimer);
      errorFallbackTimer = undefined;
      loadGeneration += 1;
      historicalFailedRef.current = false;
      lastAppliedDateRef.current = null;
      setHistoricalMap({ kind: 'modern' });
      if (!usingOhmStyleRef.current) {
        return;
      }
      usingOhmStyleRef.current = false;
      hasLoadedOpenFreeMapTileRef.current = false;
      openFreeMapBackdropActivatedRef.current = false;
      styleLoadedRef.current = false;
      replaceAttribution(mapInstance, 'modern');
      mapInstance.setStyle(buildFastArchivalStyle(readResolvedDarkMode()));
    };

    retryTriggerRef.current = () => {
      if (mountedMap && basemapStyleRef.current === 'historical') {
        triggerFreshOhmLoad(mountedMap);
      }
    };

    switchBasemapTriggerRef.current = (next: MapBasemapStyle) => {
      if (!mountedMap) {
        if (next === 'modern') {
          setHistoricalMap({ kind: 'modern' });
        } else {
          setHistoricalMap({ kind: 'pending' });
        }
        return;
      }
      if (next === 'historical') {
        if (usingOhmStyleRef.current && styleLoadedRef.current && !historicalFailedRef.current) {
          setHistoricalMap({ kind: 'ready' });
          return;
        }
        triggerFreshOhmLoad(mountedMap);
      } else {
        switchToModernStyle(mountedMap);
      }
    };

    const onOnline = (): void => {
      if (cancelled || !mountedMap || usingOhmStyleRef.current || basemapStyleRef.current !== 'historical') {
        return;
      }
      if (historicalFailedRef.current || retryTimer !== undefined) {
        triggerFreshOhmLoad(mountedMap);
      }
    };
    window.addEventListener('online', onOnline);

    const mountMap = (maplibre: MapLibreModule, workerUrl: string): void => {
      if (cancelled) {
        return;
      }
      loadedMapLibre = maplibre;
      ensureMapLibreConfigured(maplibre, workerUrl);

      const initialStyle: StyleSpecification = buildFastArchivalStyle(initialIsDark);
      let mapInstance: MapLibreMap;
      try {
        mapInstance = new maplibre.Map({
          container: host,
          style: initialStyle,
          bounds: defaultBoundsRef.current,
          fitBoundsOptions: measureFitOptions(false),
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          maxPitch: 0,
          minZoom: 0.6,
          maxZoom: 12,
          maxTileCacheSize: 240,
          renderWorldCopies: true,
          fadeDuration: 0,
        });
      } catch {
        historicalFailedRef.current = true;
        setHistoricalMap({ kind: 'failed' });
        return;
      }

      mountedMap = mapInstance;
      replaceAttribution(mapInstance, 'modern');
      mapRef.current = mapInstance;
      host.kinloomMigrationMap = mapInstance;
      mapInstance
        .getCanvas()
        .setAttribute(
          'aria-label',
          siteConfig.site.familyName ? `${siteConfig.site.familyName} migration map` : 'Migration map'
        );

      const onStyle = (): void => {
        if (cancelled) {
          return;
        }
        styleLoadedRef.current = true;
        const darkNow = readResolvedDarkMode();
        if (typeof mapInstance.resize === 'function') {
          const canvas = typeof mapInstance.getCanvas === 'function' ? mapInstance.getCanvas() : null;
          const hostW = host.clientWidth;
          const hostH = host.clientHeight;
          const needsResize =
            hostW > 0 &&
            hostH > 0 &&
            (!canvas ||
              canvas.width === 0 ||
              canvas.height === 0 ||
              Math.round(canvas.clientWidth) !== hostW ||
              Math.round(canvas.clientHeight) !== hostH);
          if (needsResize) {
            mapInstance.resize();
          }
        }
        if (usingOhmStyleRef.current) {
          setPeriodBasemap(mapInstance, darkNow);
          if (!historicalFailedRef.current) {
            lastAppliedDateRef.current = OVERVIEW_REFERENCE_YEAR;
            setHistoricalMap({ kind: 'ready' });
          } else {
            setHistoricalMap({ kind: 'failed' });
          }
        } else if (basemapStyleRef.current === 'modern') {
          setHistoricalMap({ kind: 'modern' });
        } else if (historicalFailedRef.current) {
          setHistoricalMap({ kind: 'failed' });
        }
        syncFamilyOverlay(
          mapInstance,
          overlayRef.current,
          (id) => {
            if (!cancelled) {
              selectStopCallbackRef.current(id);
            }
          },
          darkNow
        );
        const transientNow = transientStateRef.current;
        syncFamilyOverlayTransientState(mapInstance, {
          prevSelectedStopId: null,
          selectedStopId: transientNow.selectedStopId,
          stepIndex: transientNow.stepIndex,
          latestSegmentIndex: transientNow.latestSegmentIndex,
        });
        prevSelectedStopIdRef.current = transientNow.selectedStopId;
        applyMapThemeToLayers(mapInstance, darkNow);
      };

      const onSourceData = (event: MapSourceDataEvent): void => {
        if (
          cancelled ||
          usingOhmStyleRef.current ||
          openFreeMapBackdropActivatedRef.current ||
          event.sourceId !== OPENFREEMAP_SOURCE_ID
        ) {
          return;
        }
        const tileState = (event.tile as { readonly state?: unknown } | undefined)?.state;
        if (event.tile && (tileState === 'loaded' || tileState === undefined)) {
          hasLoadedOpenFreeMapTileRef.current = true;
        }
        if (hasLoadedOpenFreeMapTileRef.current && event.isSourceLoaded) {
          openFreeMapBackdropActivatedRef.current = true;
          activateOpenFreeMapVectorBackdrop(mapInstance, readResolvedDarkMode());
        }
      };

      const onError = (event: ErrorEvent): void => {
        if (cancelled || historicalFailedRef.current || !usingOhmStyleRef.current) {
          return;
        }
        if (!event.error?.message?.includes(OHM_STYLE_URL)) {
          return;
        }
        historicalFailedRef.current = true;
        usingOhmStyleRef.current = false;
        hasLoadedOpenFreeMapTileRef.current = false;
        openFreeMapBackdropActivatedRef.current = false;
        setHistoricalMap({ kind: 'failed' });
        replaceAttribution(mapInstance, 'modern');
        errorFallbackTimer = scheduleDeferredTimeout(
          errorFallbackTimer,
          () => {
            errorFallbackTimer = undefined;
            if (cancelled || mapRef.current !== mapInstance) {
              return;
            }
            styleLoadedRef.current = false;
            mapInstance.setStyle(buildFastArchivalStyle(readResolvedDarkMode()));
          },
          0
        );
      };

      const onUserCanvasInteract = (ev: { originalEvent?: unknown }): void => {
        if (ev.originalEvent && !programmaticMoveRef.current) {
          window.dispatchEvent(new CustomEvent('kinloom:canvas-interact'));
        }
      };

      detachMapListeners = attachMapListeners(
        mapInstance,
        onStyle,
        onSourceData,
        onError,
        onUserCanvasInteract
      );

      if (pendingBoundsRef.current) {
        const bounds = pendingBoundsRef.current;
        pendingBoundsRef.current = null;
        programmaticMoveRef.current = true;
        mapInstance.fitBounds(bounds, measureFitOptions(false));
        pendingMoveTimer = scheduleDeferredTimeout(
          pendingMoveTimer,
          () => {
            pendingMoveTimer = undefined;
            programmaticMoveRef.current = false;
          },
          60
        );
      }

      if (basemapStyleRef.current === 'historical') {
        triggerFreshOhmLoad(mapInstance);
      }
    };

    const cached = getCachedMapLibre();
    if (cached) {
      mountMap(cached.maplibre, cached.workerUrl);
    } else {
      void loadMapLibre()
        .then(({ maplibre, workerUrl }) => {
          mountMap(maplibre, workerUrl);
        })
        .catch(() => {
          if (!cancelled) {
            historicalFailedRef.current = true;
            setHistoricalMap({ kind: 'failed' });
          }
        });
    }

    return (): void => {
      cancelled = true;
      retryTriggerRef.current = null;
      switchBasemapTriggerRef.current = null;
      window.removeEventListener('online', onOnline);
      unsubscribeTheme();
      window.clearTimeout(errorFallbackTimer);
      window.clearTimeout(pendingMoveTimer);
      window.clearTimeout(retryTimer);
      detachMapListeners?.();
      styleLoadedRef.current = false;
      usingOhmStyleRef.current = false;
      historicalFailedRef.current = false;
      hasLoadedOpenFreeMapTileRef.current = false;
      openFreeMapBackdropActivatedRef.current = false;
      lastAppliedDateRef.current = null;
      delete host.kinloomMigrationMap;
      mountedMap?.remove();
      mapRef.current = null;
    };
  }, [loading, bundle, siteConfig.site.familyName, measureFitOptions]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) {
      return;
    }
    syncFamilyOverlay(
      map,
      overlay,
      (id) => {
        selectStopCallbackRef.current(id);
      },
      readResolvedDarkMode()
    );
    const transientNow = transientStateRef.current;
    syncFamilyOverlayTransientState(map, {
      prevSelectedStopId: null,
      selectedStopId: transientNow.selectedStopId,
      stepIndex: transientNow.stepIndex,
      latestSegmentIndex: transientNow.latestSegmentIndex,
    });
    prevSelectedStopIdRef.current = transientNow.selectedStopId;
  }, [overlay]);

  const effectiveSelectedStopId = selectedStop?.id ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) {
      return;
    }
    syncFamilyOverlayTransientState(map, {
      prevSelectedStopId: prevSelectedStopIdRef.current,
      selectedStopId: effectiveSelectedStopId,
      stepIndex,
      latestSegmentIndex,
    });
    prevSelectedStopIdRef.current = effectiveSelectedStopId;
  }, [effectiveSelectedStopId, stepIndex, latestSegmentIndex]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || historicalMap.kind !== 'ready') {
      return;
    }
    setPeriodBasemap(map, readResolvedDarkMode());
    let targetDate = OVERVIEW_REFERENCE_YEAR;
    if (eraYear !== null && eraYear !== undefined) {
      targetDate = playing ? String(Math.floor(eraYear / 10) * 10) : String(eraYear);
    }
    if (lastAppliedDateRef.current === targetDate) {
      return;
    }
    lastAppliedDateRef.current = targetDate;
    filterByDate(map, targetDate);
  }, [eraYear, playing, historicalMap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedStop || !styleLoadedRef.current) {
      return undefined;
    }
    const canvas = map.getCanvas().getBoundingClientRect();
    if (canvas.width === 0 || canvas.height === 0) {
      return undefined;
    }
    const point = map.project([selectedStop.place.lng, selectedStop.place.lat]);
    const isMobile = window.innerWidth <= 767;
    const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 0;
    const dockHeight = isMobile ? (dockRef.current?.getBoundingClientRect().height ?? 0) : 0;
    const marginTop =
      toolbarHeight > 0 ? Math.ceil(toolbarHeight) + (isMobile ? 24 : 32) : isMobile ? 124 : 76;
    const marginBottom = isMobile ? Math.max(drawerExpanded ? 320 : 196, Math.ceil(dockHeight) + 72) : 108;
    const marginLeft = isMobile ? 64 : 28;
    const marginRight = isMobile ? 68 : 56;
    const outOfView =
      point.x < marginLeft ||
      point.x > canvas.width - marginRight ||
      point.y < marginTop ||
      point.y > canvas.height - marginBottom;
    if (!outOfView) {
      return undefined;
    }
    programmaticMoveRef.current = true;
    map.easeTo({
      center: [selectedStop.place.lng, selectedStop.place.lat],
      padding: measureFitOptions(true, marginBottom).padding,
      duration: playing ? 360 : 220,
    });
    const moveTimer = window.setTimeout(() => {
      programmaticMoveRef.current = false;
    }, 420);
    return (): void => {
      window.clearTimeout(moveTimer);
    };
  }, [selectedStop, playing, drawerExpanded, measureFitOptions]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure map layout when historicalMap toggles
  useLayoutEffect(() => {
    const map = mapRef.current;
    const card = cardRef.current;
    if (!selectedStop) {
      setCardSide('right');
      return;
    }
    if (window.innerWidth <= 767) {
      return;
    }
    if (!map || !card || !styleLoadedRef.current) {
      return;
    }
    const point = map.project([selectedStop.place.lng, selectedStop.place.lat]);
    const canvas = map.getCanvas().getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const x = canvas.left + point.x;
    const y = canvas.top + point.y;
    const covered = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    if (!covered) {
      return;
    }
    setCardSide((side) => (side === 'right' ? 'left' : 'right'));
  }, [selectedStop, historicalMap]);

  const personParam = searchParams.get('person');
  const placeSlug = searchParams.get('place');

  useEffect(() => {
    if (!bundle) {
      return;
    }
    if (personParam !== lastHandledPersonParamRef.current) {
      lastHandledPersonParamRef.current = personParam;
      const targetPerson = personParam
        ? bundle.people.find(
            (person) =>
              (person.slug === personParam || person.id === personParam) &&
              (!person.is_living || person.full_name !== 'Living')
          )
        : undefined;
      if (targetPerson && selectedPersonId !== targetPerson.id) {
        setSelectedPersonId(targetPerson.id);
        return;
      }
    }
    const targetPlace = placeSlug ? placesBySlug.get(placeSlug) : undefined;
    if (targetPlace) {
      const match = allStopsForPerson.find((stop) => stop.place.id === targetPlace.id);
      if (match) {
        setSelectedStopId(match.id);
      }
      const span = Math.max(1.5, siteConfig.mapDefaults.minSpanDeg);
      fitCameraBounds(
        [
          [targetPlace.lng - span, targetPlace.lat - span],
          [targetPlace.lng + span, targetPlace.lat + span],
        ],
        match !== undefined
      );
      return;
    }
    const hasScopedStops = selectedPersonId !== 'all' || selectedEraId !== 'all';
    const bounds = hasScopedStops
      ? (computeAntimeridianSafeBounds(stops, siteConfig.mapDefaults) ?? defaultBounds)
      : defaultBounds;
    fitCameraBounds(bounds, journeyRef.current.selectedStopId !== null);
  }, [
    bundle,
    fitCameraBounds,
    allStopsForPerson,
    stops,
    selectedPersonId,
    selectedEraId,
    personParam,
    placeSlug,
    placesBySlug,
    defaultBounds,
    siteConfig.mapDefaults,
    setSelectedPersonId,
    setSelectedStopId,
  ]);

  useEffect(() => {
    const key = `${selectedPersonId}:${selectedEraId}`;
    if (prevFilterKeyRef.current === key) {
      return;
    }
    prevFilterKeyRef.current = key;
    if (!onCanvasSelectStop) {
      const nextStopId =
        selectedPersonId === 'all' && selectedEraId === 'all' ? null : (stops[0]?.id ?? null);
      setPlaying(false);
      setStepIndex(-1);
      setDrawerExpanded(false);
      setSelectedStopId(nextStopId);
      const bounds = computeAntimeridianSafeBounds(stops, siteConfig.mapDefaults) ?? defaultBounds;
      fitCameraBounds(bounds, nextStopId !== null);
      return;
    }
    const bounds = computeAntimeridianSafeBounds(stops, siteConfig.mapDefaults) ?? defaultBounds;
    fitCameraBounds(bounds, selectedStopId !== null);
  }, [
    selectedPersonId,
    selectedEraId,
    onCanvasSelectStop,
    stops,
    setPlaying,
    setStepIndex,
    setDrawerExpanded,
    setSelectedStopId,
    siteConfig.mapDefaults,
    defaultBounds,
    fitCameraBounds,
    selectedStopId,
  ]);

  useEffect(() => {
    if (!playing || stops.length === 0) {
      return undefined;
    }
    return startJourneyPlaybackLoop({ mapRef, journeyRef, stopIdsRef, applyJourney });
  }, [playing, stops.length, applyJourney]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (event.key === 'Escape' && selectedStopId) {
        setDrawerExpanded(false);
        if (journeyRef.current.stepIndex >= 0) {
          applyJourney(journeyReset(journeyRef.current));
        } else {
          setPlaying(false);
          selectStopCallbackRef.current(null);
        }
        return;
      }
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
        return;
      }
      const targetEl = target instanceof Element ? target : null;
      if (targetEl) {
        if (
          mapHostRef.current?.contains(targetEl) ||
          targetEl.closest('.maplibregl-canvas, .maplibregl-canvas-container')
        ) {
          return;
        }
        const inBottomDock = Boolean(
          dockRef.current?.contains(targetEl) || targetEl.closest('.map-bottom-dock')
        );
        const isInteractiveControl = Boolean(
          targetEl.closest(
            'button, a, select, input, textarea, [role="button"], [role="slider"], [role="tab"], [contenteditable="true"]'
          )
        );
        if (isInteractiveControl && !inBottomDock) {
          return;
        }
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        applyJourney(journeyNext(journeyRef.current, [...stopIdsRef.current]));
      } else {
        event.preventDefault();
        applyJourney(journeyPrev(journeyRef.current, [...stopIdsRef.current]));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedStopId, applyJourney, setPlaying, setDrawerExpanded]);

  const handlePan = useCallback((direction: 'up' | 'down' | 'left' | 'right') => {
    const step = 120;
    const offset: [number, number] =
      direction === 'up'
        ? [0, -step]
        : direction === 'down'
          ? [0, step]
          : direction === 'left'
            ? [-step, 0]
            : [step, 0];
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    mapRef.current?.panBy(offset, { duration: prefersReducedMotion ? 0 : 180 });
  }, []);

  const handleZoomIn = useCallback(() => {
    mapRef.current?.zoomIn({ duration: 180 });
  }, []);

  const handleZoomOut = useCallback(() => {
    mapRef.current?.zoomOut({ duration: 180 });
  }, []);

  const handleFitClick = useCallback(() => {
    const bounds = computeAntimeridianSafeBounds(stops, siteConfig.mapDefaults) ?? defaultBounds;
    fitCameraBounds(bounds, selectedStopId !== null);
  }, [stops, siteConfig.mapDefaults, defaultBounds, fitCameraBounds, selectedStopId]);

  const setBasemapStyle = useCallback((next: MapBasemapStyle) => {
    basemapStyleRef.current = next;
    setBasemapStyleState(next);
    switchBasemapTriggerRef.current?.(next);
  }, []);

  const retryHistoricalMap = useCallback(() => {
    retryTriggerRef.current?.();
  }, []);

  return {
    mapHostRef,
    toolbarRef,
    cardRef,
    dockRef,
    basemapStyle,
    historicalMap,
    cardSide,
    setBasemapStyle,
    handlePan,
    handleZoomIn,
    handleZoomOut,
    handleFitClick,
    retryHistoricalMap,
  };
}
