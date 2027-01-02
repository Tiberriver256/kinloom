import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SafeViewportInsets } from '../../components/tree/safeViewportFocus.js';
import {
  computeMinimalSafeViewportDelta,
  FOCUS_RING_CLEARANCE_PX,
  measureSafeViewportInsets,
  prefersReducedMotion,
} from '../../components/tree/safeViewportFocus.js';
import type {
  ArchivalDiagramLayout,
  DiagramGenBand,
  SemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import {
  ARCHIVAL_NODE_H,
  ARCHIVAL_NODE_W,
  MOBILE_TREE_BREAKPOINT_PX,
  resolveSemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import type { CanvasTransform } from '../../lib/treeGestures.js';
import { clampPan, computeZoomAroundPoint, stepInertia } from '../../lib/treeGestures.js';
import { INITIAL_TREE_TRANSFORM } from './treePageHelpers.js';

export const LARGE_TREE_PEOPLE_THRESHOLD = 40;
export const LARGE_TREE_GENERATION_THRESHOLD = 8;
export const MIN_READABLE_INITIAL_ZOOM = 0.75;
export const MIN_MOBILE_INITIAL_ZOOM = 0.64;
export const MOBILE_ZOOM_CONTROLS_COLUMN_PX = 58;
export const MIN_FIT_ZOOM = 0.02;
const INITIAL_SEMANTIC_ZOOM: SemanticZoomLevel = resolveSemanticZoomLevel(INITIAL_TREE_TRANSFORM.zoom);

export interface ContainerOffsetRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly ts: number;
}

export type { SafeViewportInsets };

export interface DiagramFocusRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportSnapshot {
  readonly pan: { readonly x: number; readonly y: number };
  readonly zoom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface InitialViewportRequest {
  readonly pivotPersonId: string | null;
  readonly totalVisibleCount: number;
  readonly generationCount: number;
}

export interface TreeViewportTransformEngine {
  readonly semanticZoom: SemanticZoomLevel;
  readonly transformRef: React.RefObject<CanvasTransform>;
  readonly animationTargetRef: React.RefObject<CanvasTransform | null>;
  readonly inertiaSpeedRef: React.RefObject<number>;
  readonly containerRectRef: React.RefObject<ContainerOffsetRect>;
  readonly markZooming: () => void;
  readonly cancelMotion: () => void;
  readonly scheduleTransform: (next: CanvasTransform) => void;
  readonly readContainerOffset: (forceRefresh: boolean) => ContainerOffsetRect;
  readonly measureSafeInsets: (options?: { readonly includeDrawer?: boolean }) => SafeViewportInsets;
  readonly clampTransform: (next: CanvasTransform) => CanvasTransform;
  readonly animateToTransform: (target: CanvasTransform, durationMs?: number) => void;
  readonly ensureDiagramRectInSafeViewport: (rect: DiagramFocusRect) => boolean;
  readonly startInertia: (initialVx: number, initialVy: number) => void;
  readonly computeFitTransform: () => CanvasTransform;
  readonly computeInitialTransform: (req: InitialViewportRequest) => CanvasTransform;
  readonly applyInitialViewport: (req: InitialViewportRequest) => void;
  readonly fitToViewport: () => void;
  readonly animateFitToViewport: () => void;
  readonly centerDiagramOnPoint: (graphX: number, graphY: number, animate?: boolean) => void;
  readonly centerDiagramOnPerson: (personId: string, animate: boolean) => boolean;
  readonly handleDiagramZoomBy: (factor: number) => void;
  readonly handleDiagramResetZoom: () => void;
  readonly getZoom?: (() => number) | undefined;
  readonly getViewportSnapshot: () => ViewportSnapshot;
  readonly subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void;
}

function resolveToolbarSafePanY(params: {
  readonly initialPanY: number;
  readonly zoom: number;
  readonly focalTopGraphY: number;
  readonly focalBottomGraphY: number;
  readonly insets: SafeViewportInsets;
  readonly genBands: readonly DiagramGenBand[];
}): number {
  const { initialPanY, zoom, focalTopGraphY, focalBottomGraphY, insets, genBands } = params;
  const toolbarClearY = Math.max(56, insets.top);
  let panY = initialPanY;

  const minFocalPanY = Math.ceil(toolbarClearY - focalTopGraphY * zoom);
  if (panY < minFocalPanY) {
    panY = minFocalPanY;
  }

  if (genBands.length === 0) {
    return panY;
  }

  const countTopViolations = (candidatePanY: number): number => {
    let count = 0;
    for (const band of genBands) {
      const bTop = band.y * zoom + candidatePanY;
      const bBottom = (band.y + ARCHIVAL_NODE_H) * zoom + candidatePanY;
      if (bTop < toolbarClearY && bBottom > -2) {
        count += 1;
      }
    }
    return count;
  };

  if (countTopViolations(panY) === 0) {
    return panY;
  }

  const candidates = new Set<number>();
  for (const band of genBands) {
    const bTop = band.y * zoom + panY;
    const bBottom = (band.y + ARCHIVAL_NODE_H) * zoom + panY;
    if (bTop < toolbarClearY && bBottom > -2) {
      candidates.add(Math.ceil(toolbarClearY - band.y * zoom));
      candidates.add(Math.floor(-4 - (band.y + ARCHIVAL_NODE_H) * zoom));
    }
  }

  let bestPanY = panY;
  let bestViolations = countTopViolations(panY);
  let bestDelta = Number.POSITIVE_INFINITY;
  const maxVisibleBottom = insets.viewportHeight - insets.bottom;

  for (const cand of candidates) {
    const focalTop = focalTopGraphY * zoom + cand;
    const focalBottom = focalBottomGraphY * zoom + cand;
    if (focalTop < toolbarClearY || focalBottom > maxVisibleBottom) {
      continue;
    }
    const v = countTopViolations(cand);
    const delta = Math.abs(cand - panY);
    if (v < bestViolations || (v === bestViolations && delta < bestDelta)) {
      bestViolations = v;
      bestDelta = delta;
      bestPanY = cand;
    }
  }

  return bestPanY;
}

export function useTreeViewportTransform(params: {
  readonly diagramLayout: ArchivalDiagramLayout;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly toolbarRef?: React.RefObject<HTMLDivElement | null>;
  readonly controlsRef?: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef?: React.RefObject<HTMLElement | null>;
}): TreeViewportTransformEngine {
  const { diagramLayout, containerRef, stageRef, toolbarRef, controlsRef, minimapRef } = params;
  const [semanticZoom, setSemanticZoom] = useState<SemanticZoomLevel>(INITIAL_SEMANTIC_ZOOM);

  const semanticZoomRef = useRef<SemanticZoomLevel>(semanticZoom);
  const transformRef = useRef<CanvasTransform>(INITIAL_TREE_TRANSFORM);
  const animationTargetRef = useRef<CanvasTransform | null>(null);
  const pendingTransformRef = useRef<CanvasTransform | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const motionRafRef = useRef<number | null>(null);
  const inertiaSpeedRef = useRef(0);
  const zoomSettleTimerRef = useRef<number | null>(null);
  const listenersRef = useRef<Set<(snapshot: ViewportSnapshot) => void>>(new Set());
  const viewportSizeRef = useRef<{ readonly width: number; readonly height: number } | null>(null);
  const [initialWindowSize] = useState<{ readonly width: number; readonly height: number }>(() => ({
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1200,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 760,
  }));
  const windowSizeRef = useRef<{ readonly width: number; readonly height: number }>(initialWindowSize);
  const pendingInitialViewportRef = useRef<InitialViewportRequest | null>(null);
  const safeInsetsCacheRef = useRef<{
    readonly insets: SafeViewportInsets;
    readonly includeDrawer: boolean;
    readonly ts: number;
  } | null>(null);
  const containerRectRef = useRef<ContainerOffsetRect>({
    left: 0,
    top: 0,
    width: 1200,
    height: 760,
    ts: 0,
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const onResize = (): void => {
      safeInsetsCacheRef.current = null;
      if (window.innerWidth > 0 && window.innerHeight > 0) {
        windowSizeRef.current = { width: window.innerWidth, height: window.innerHeight };
      }
    };
    window.addEventListener('resize', onResize, { passive: true });
    return (): void => {
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const getWindowFallbackSize = useCallback((): { width: number; height: number } => {
    if (typeof ResizeObserver !== 'undefined') {
      return windowSizeRef.current;
    }
    const width = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1200;
    const height = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 760;
    return { width, height };
  }, []);

  const getCachedViewportSize = useCallback((): { width: number; height: number } => {
    const cached = viewportSizeRef.current;
    if (cached) {
      return cached;
    }
    if (typeof ResizeObserver !== 'undefined') {
      return getWindowFallbackSize();
    }
    const el = containerRef.current;
    const fallback = getWindowFallbackSize();
    return {
      width: el && el.clientWidth > 0 ? el.clientWidth : fallback.width,
      height: el && el.clientHeight > 0 ? el.clientHeight : fallback.height,
    };
  }, [containerRef, getWindowFallbackSize]);

  const getViewportSize = useCallback((): { width: number; height: number } => {
    const cached = viewportSizeRef.current;
    if (cached) {
      return cached;
    }
    const el = containerRef.current;
    const fallback = getWindowFallbackSize();
    const width = el && el.clientWidth > 0 ? el.clientWidth : fallback.width;
    const height = el && el.clientHeight > 0 ? el.clientHeight : fallback.height;
    return { width, height };
  }, [containerRef, getWindowFallbackSize]);

  const getZoom = useCallback((): number => transformRef.current.zoom, []);

  const getViewportSnapshot = useCallback((): ViewportSnapshot => {
    const { width, height } = getCachedViewportSize();
    const { current } = transformRef;
    return {
      pan: { x: current.pan.x, y: current.pan.y },
      zoom: current.zoom,
      viewportWidth: width,
      viewportHeight: height,
    };
  }, [getCachedViewportSize]);

  const notifySubscribers = useCallback(
    (next: CanvasTransform): void => {
      if (listenersRef.current.size === 0) {
        return;
      }
      const { width, height } = getCachedViewportSize();
      const snapshot: ViewportSnapshot = {
        pan: { x: next.pan.x, y: next.pan.y },
        zoom: next.zoom,
        viewportWidth: width,
        viewportHeight: height,
      };
      for (const listener of listenersRef.current) {
        listener(snapshot);
      }
    },
    [getCachedViewportSize]
  );

  const subscribeTransform = useCallback((listener: (snapshot: ViewportSnapshot) => void): (() => void) => {
    listenersRef.current.add(listener);
    return (): void => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const syncSemanticZoom = useCallback((zoom: number): void => {
    const nextLevel = resolveSemanticZoomLevel(zoom);
    if (nextLevel !== semanticZoomRef.current) {
      semanticZoomRef.current = nextLevel;
      setSemanticZoom(nextLevel);
    }
  }, []);

  const markZooming = useCallback((): void => {
    stageRef.current?.classList.add('is-zooming');
    if (zoomSettleTimerRef.current !== null) {
      window.clearTimeout(zoomSettleTimerRef.current);
    }
    zoomSettleTimerRef.current = window.setTimeout(() => {
      zoomSettleTimerRef.current = null;
      stageRef.current?.classList.remove('is-zooming');
    }, 150);
  }, [stageRef]);

  const cancelMotion = useCallback((): void => {
    if (motionRafRef.current !== null) {
      window.cancelAnimationFrame(motionRafRef.current);
      motionRafRef.current = null;
    }
    animationTargetRef.current = null;
    inertiaSpeedRef.current = 0;
  }, []);

  const writeTransformToDom = useCallback(
    (next: CanvasTransform): void => {
      const stage = stageRef.current;
      if (stage) {
        stage.style.transform = `translate3d(${next.pan.x}px, ${next.pan.y}px, 0) scale(${next.zoom})`;
      }
      const container = containerRef.current;
      if (container) {
        container.dataset['zoom'] = String(next.zoom);
        container.dataset['panX'] = String(next.pan.x);
        container.dataset['panY'] = String(next.pan.y);
      }
      syncSemanticZoom(next.zoom);
      notifySubscribers(next);
    },
    [containerRef, notifySubscribers, stageRef, syncSemanticZoom]
  );

  const applyTransformNow = useCallback(
    (next: CanvasTransform): void => {
      cancelMotion();
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingTransformRef.current = null;
      transformRef.current = next;
      writeTransformToDom(next);
    },
    [cancelMotion, writeTransformToDom]
  );

  const scheduleTransform = useCallback(
    (next: CanvasTransform): void => {
      transformRef.current = next;
      pendingTransformRef.current = next;
      if (rafIdRef.current !== null) {
        return;
      }
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        const latest = pendingTransformRef.current;
        if (latest) {
          pendingTransformRef.current = null;
          writeTransformToDom(latest);
        }
      });
    },
    [writeTransformToDom]
  );

  useEffect(
    () => (): void => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (motionRafRef.current !== null) {
        window.cancelAnimationFrame(motionRafRef.current);
        motionRafRef.current = null;
      }
      if (zoomSettleTimerRef.current !== null) {
        window.clearTimeout(zoomSettleTimerRef.current);
        zoomSettleTimerRef.current = null;
      }
    },
    []
  );

  const readContainerOffset = useCallback(
    (forceRefresh: boolean): ContainerOffsetRect => {
      const now = performance.now();
      if (!forceRefresh && now - containerRectRef.current.ts < 250) {
        return containerRectRef.current;
      }
      const rect = containerRef.current?.getBoundingClientRect();
      const next: ContainerOffsetRect = {
        left: rect?.left ?? 0,
        top: rect?.top ?? 0,
        width: rect?.width || 1200,
        height: rect?.height || 760,
        ts: now,
      };
      containerRectRef.current = next;
      if (rect && rect.width > 0 && rect.height > 0) {
        viewportSizeRef.current = { width: Math.round(rect.width), height: Math.round(rect.height) };
      }
      return next;
    },
    [containerRef]
  );

  const measureSafeInsets = useCallback(
    (options?: { readonly includeDrawer?: boolean; readonly useCached?: boolean }): SafeViewportInsets => {
      const includeDrawer = options?.includeDrawer ?? false;
      const container = containerRef.current;
      const { width: vw, height: vh } = getViewportSize();
      const now = performance.now();
      const cached = safeInsetsCacheRef.current;
      if (
        options?.useCached &&
        cached !== null &&
        cached.includeDrawer === includeDrawer &&
        cached.insets.viewportWidth === vw &&
        cached.insets.viewportHeight === vh &&
        now - cached.ts < 250
      ) {
        return cached.insets;
      }
      const insets = measureSafeViewportInsets({
        container,
        viewportWidth: vw,
        viewportHeight: vh,
        toolbarEl: toolbarRef?.current ?? null,
        controlsEl: controlsRef?.current ?? null,
        minimapEl: minimapRef?.current ?? null,
        includeDrawer,
      });
      safeInsetsCacheRef.current = { insets, includeDrawer, ts: now };
      return insets;
    },
    [containerRef, controlsRef, getViewportSize, minimapRef, toolbarRef]
  );

  const computeFitTransformForInsets = useCallback(
    (insets: SafeViewportInsets): CanvasTransform => {
      const safeW = Math.max(120, insets.viewportWidth - insets.left - insets.right);
      const safeH = Math.max(120, insets.viewportHeight - insets.top - insets.bottom);
      const gw = Math.max(1, diagramLayout.bounds.maxX - diagramLayout.bounds.minX);
      const gh = Math.max(1, diagramLayout.bounds.maxY - diagramLayout.bounds.minY);
      const rawZoom = Math.min(safeW / gw, safeH / gh);
      const nextZoom = Math.max(MIN_FIT_ZOOM, Math.min(1, Math.floor(rawZoom * 1000) / 1000));
      const nextX = insets.left + (safeW - gw * nextZoom) / 2 - diagramLayout.bounds.minX * nextZoom;
      const nextY = insets.top + (safeH - gh * nextZoom) / 2 - diagramLayout.bounds.minY * nextZoom;
      return {
        zoom: Number(nextZoom.toFixed(3)),
        pan: { x: Math.round(nextX), y: Math.round(nextY) },
      };
    },
    [
      diagramLayout.bounds.maxX,
      diagramLayout.bounds.minX,
      diagramLayout.bounds.maxY,
      diagramLayout.bounds.minY,
    ]
  );

  const computeInitialTransformForInsets = useCallback(
    (req: InitialViewportRequest, insets: SafeViewportInsets): CanvasTransform => {
      const fit = computeFitTransformForInsets(insets);
      const isNarrow = insets.viewportWidth < MOBILE_TREE_BREAKPOINT_PX;
      const minReadableZoom = isNarrow ? MIN_MOBILE_INITIAL_ZOOM : MIN_READABLE_INITIAL_ZOOM;
      const needsReadableFocus =
        req.totalVisibleCount > LARGE_TREE_PEOPLE_THRESHOLD ||
        req.generationCount > LARGE_TREE_GENERATION_THRESHOLD ||
        fit.zoom < minReadableZoom;

      if (!needsReadableFocus) {
        return fit;
      }

      const focalNode =
        (req.pivotPersonId ? diagramLayout.byId.get(req.pivotPersonId) : undefined) ??
        diagramLayout.nodes.find((n) => n.isDirect) ??
        diagramLayout.nodes[0];
      if (!focalNode) {
        return fit;
      }

      const targetZoom = isNarrow ? MIN_MOBILE_INITIAL_ZOOM : 0.9;
      const effectiveRight = isNarrow ? Math.max(MOBILE_ZOOM_CONTROLS_COLUMN_PX, insets.right) : insets.right;
      const safeW = Math.max(120, insets.viewportWidth - insets.left - effectiveRight);
      const safeH = Math.max(120, insets.viewportHeight - insets.top - insets.bottom);
      const focalX = insets.left + safeW / 2;
      const focalY = insets.top + safeH * 0.42;

      const cx = focalNode.x + focalNode.width / 2;
      const cy = focalNode.y + focalNode.height / 2;
      let panX = Math.round(focalX - cx * targetZoom);
      if (isNarrow) {
        const rightClearX = insets.viewportWidth - effectiveRight;
        const focalRightScreen = (focalNode.x + focalNode.width) * targetZoom + panX;
        if (focalRightScreen > rightClearX) {
          panX -= Math.ceil(focalRightScreen - rightClearX);
        }
        const focalLeftScreen = focalNode.x * targetZoom + panX;
        if (focalLeftScreen < insets.left) {
          panX += Math.ceil(insets.left - focalLeftScreen);
        }
      }
      let panY = Math.round(focalY - cy * targetZoom);
      const firstBandY = diagramLayout.genBands[0]?.y;
      if (firstBandY !== undefined && focalNode.gen === diagramLayout.genBands[0]?.gen) {
        const minPanYForG1 = Math.ceil(insets.top - firstBandY * targetZoom);
        if (panY < minPanYForG1) {
          panY = minPanYForG1;
        }
      } else if (diagramLayout.genBands.length > 0) {
        panY = resolveToolbarSafePanY({
          initialPanY: panY,
          zoom: targetZoom,
          focalTopGraphY: focalNode.y,
          focalBottomGraphY: focalNode.y + focalNode.height,
          insets,
          genBands: diagramLayout.genBands,
        });
      }

      return {
        zoom: targetZoom,
        pan: clampPan({ x: panX, y: panY }, targetZoom, diagramLayout.bounds, {
          width: insets.viewportWidth,
          height: insets.viewportHeight,
        }),
      };
    },
    [
      computeFitTransformForInsets,
      diagramLayout.bounds,
      diagramLayout.byId,
      diagramLayout.genBands,
      diagramLayout.nodes,
    ]
  );

  // Keep top generation cards clear of the toolbar when responsive toolbar wrapping changes its height.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const container = containerRef.current;
    const toolbarEl =
      toolbarRef?.current ?? container?.querySelector<HTMLElement>('.tree-toolbar-shell') ?? null;
    if (!toolbarEl) {
      return undefined;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === container && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          viewportSizeRef.current = {
            width: Math.round(entry.contentRect.width),
            height: Math.round(entry.contentRect.height),
          };
        }
      }
      containerRectRef.current = { ...containerRectRef.current, ts: 0 };

      const current = transformRef.current;
      const isInteracting =
        Boolean(
          container &&
            (container.classList.contains('is-dragging') || container.classList.contains('is-panning'))
        ) || motionRafRef.current !== null;
      if (isInteracting) {
        notifySubscribers(current);
        return;
      }

      const pendingReq = pendingInitialViewportRef.current;
      if (pendingReq !== null && entries.length > 0) {
        pendingInitialViewportRef.current = null;
        const insets = measureSafeInsets();
        applyTransformNow(computeInitialTransformForInsets(pendingReq, insets));
        return;
      }

      const firstBandY = diagramLayout.genBands[0]?.y;
      if (firstBandY !== undefined && current.pan.y >= 0) {
        const insets = measureSafeInsets();
        const renderedFirstBandTop = firstBandY * current.zoom + current.pan.y;
        if (renderedFirstBandTop < insets.top && current.pan.y < insets.top) {
          const shiftedY = Math.ceil(insets.top - firstBandY * current.zoom);
          if (shiftedY > current.pan.y) {
            applyTransformNow({
              zoom: current.zoom,
              pan: { x: current.pan.x, y: shiftedY },
            });
            return;
          }
        }
      }
      notifySubscribers(current);
    });
    observer.observe(toolbarEl);
    const minimapEl = minimapRef?.current ?? container?.querySelector<HTMLElement>('.tree-minimap') ?? null;
    if (minimapEl) {
      observer.observe(minimapEl);
    }
    const ctrlEl = controlsRef?.current ?? container?.querySelector<HTMLElement>('.tree-controls') ?? null;
    if (ctrlEl) {
      observer.observe(ctrlEl);
    }
    if (container) {
      observer.observe(container);
    }
    return (): void => {
      observer.disconnect();
    };
  }, [
    applyTransformNow,
    computeInitialTransformForInsets,
    containerRef,
    controlsRef,
    diagramLayout.genBands,
    measureSafeInsets,
    minimapRef,
    notifySubscribers,
    toolbarRef,
  ]);

  const clampTransform = useCallback(
    (next: CanvasTransform): CanvasTransform => {
      const viewport = getCachedViewportSize();
      return {
        zoom: next.zoom,
        pan: clampPan(next.pan, next.zoom, diagramLayout.bounds, viewport),
      };
    },
    [diagramLayout.bounds, getCachedViewportSize]
  );

  const animateToTransform = useCallback(
    (target: CanvasTransform, durationMs = 200): void => {
      const clampedTarget = clampTransform(target);
      if (durationMs <= 0 || prefersReducedMotion()) {
        applyTransformNow(clampedTarget);
        return;
      }
      cancelMotion();
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingTransformRef.current = null;

      const { current: start } = transformRef;
      animationTargetRef.current = clampedTarget;
      const startTime = performance.now();
      const isScaleChanging = Math.abs(clampedTarget.zoom - start.zoom) > 0.001;
      if (isScaleChanging) {
        markZooming();
      }

      const tick = (now: number): void => {
        const progress = Math.min(1, (now - startTime) / durationMs);
        const eased = 1 - (1 - progress) ** 3;
        const frame: CanvasTransform = {
          zoom: Number((start.zoom + (clampedTarget.zoom - start.zoom) * eased).toFixed(3)),
          pan: {
            x: Number((start.pan.x + (clampedTarget.pan.x - start.pan.x) * eased).toFixed(2)),
            y: Number((start.pan.y + (clampedTarget.pan.y - start.pan.y) * eased).toFixed(2)),
          },
        };
        transformRef.current = frame;
        writeTransformToDom(frame);
        if (isScaleChanging) {
          markZooming();
        }
        if (progress < 1) {
          motionRafRef.current = window.requestAnimationFrame(tick);
        } else {
          motionRafRef.current = null;
          animationTargetRef.current = null;
          transformRef.current = clampedTarget;
          writeTransformToDom(clampedTarget);
        }
      };
      motionRafRef.current = window.requestAnimationFrame(tick);
    },
    [applyTransformNow, cancelMotion, clampTransform, markZooming, writeTransformToDom]
  );

  const startInertia = useCallback(
    (initialVx: number, initialVy: number): void => {
      cancelMotion();
      let vx = initialVx;
      let vy = initialVy;
      let lastTime = performance.now();
      inertiaSpeedRef.current = Math.hypot(vx, vy);

      const tick = (now: number): void => {
        const dt = now - lastTime;
        lastTime = now;
        const { current } = transformRef;
        const { next, done } = stepInertia({ pan: current.pan, vx, vy }, dt);
        const clamped = clampTransform({ zoom: current.zoom, pan: next.pan });

        vx = Math.abs(clamped.pan.x - next.pan.x) > 0.5 ? 0 : next.vx;
        vy = Math.abs(clamped.pan.y - next.pan.y) > 0.5 ? 0 : next.vy;
        const speed = Math.hypot(vx, vy);
        inertiaSpeedRef.current = speed;

        transformRef.current = clamped;
        writeTransformToDom(clamped);

        if (done || speed < 0.025) {
          motionRafRef.current = null;
          inertiaSpeedRef.current = 0;
        } else {
          motionRafRef.current = window.requestAnimationFrame(tick);
        }
      };
      motionRafRef.current = window.requestAnimationFrame(tick);
    },
    [cancelMotion, clampTransform, writeTransformToDom]
  );

  const computeFitTransform = useCallback(
    (): CanvasTransform => computeFitTransformForInsets(measureSafeInsets()),
    [computeFitTransformForInsets, measureSafeInsets]
  );

  const computeInitialTransform = useCallback(
    (req: InitialViewportRequest): CanvasTransform =>
      computeInitialTransformForInsets(req, measureSafeInsets()),
    [computeInitialTransformForInsets, measureSafeInsets]
  );

  const applyInitialViewport = useCallback(
    (req: InitialViewportRequest) => {
      // Defer DOM geometry measurement to the first ResizeObserver tick before paint when available
      // so initial mount never triggers a synchronous forced reflow in useLayoutEffect.
      if (typeof ResizeObserver !== 'undefined' && viewportSizeRef.current === null) {
        const { width, height } = getWindowFallbackSize();
        const isNarrow = width < MOBILE_TREE_BREAKPOINT_PX;
        const estimatedInsets: SafeViewportInsets = {
          top: isNarrow ? 116 : 68,
          right: isNarrow ? MOBILE_ZOOM_CONTROLS_COLUMN_PX : 138,
          bottom: isNarrow ? 60 : 68,
          left: isNarrow ? 12 : 20,
          viewportWidth: width,
          viewportHeight: height,
        };
        pendingInitialViewportRef.current = req;
        applyTransformNow(computeInitialTransformForInsets(req, estimatedInsets));
        return;
      }
      pendingInitialViewportRef.current = null;
      applyTransformNow(computeInitialTransform(req));
    },
    [applyTransformNow, computeInitialTransform, computeInitialTransformForInsets, getWindowFallbackSize]
  );

  const fitToViewport = useCallback(() => {
    applyTransformNow(computeFitTransform());
  }, [applyTransformNow, computeFitTransform]);

  const animateFitToViewport = useCallback(() => {
    animateToTransform(computeFitTransform(), 210);
  }, [animateToTransform, computeFitTransform]);

  const ensureDiagramRectInSafeViewport = useCallback(
    (rect: DiagramFocusRect): boolean => {
      const container = containerRef.current;
      if (
        container &&
        (container.classList.contains('is-dragging') || container.classList.contains('is-panning'))
      ) {
        return false;
      }
      const insets = measureSafeInsets({ includeDrawer: true });
      const base = animationTargetRef.current ?? transformRef.current;
      const screenRect = {
        left: rect.x * base.zoom + base.pan.x - FOCUS_RING_CLEARANCE_PX,
        right: (rect.x + rect.width) * base.zoom + base.pan.x + FOCUS_RING_CLEARANCE_PX,
        top: rect.y * base.zoom + base.pan.y - FOCUS_RING_CLEARANCE_PX,
        bottom: (rect.y + rect.height) * base.zoom + base.pan.y + FOCUS_RING_CLEARANCE_PX,
      };
      const { dx, dy } = computeMinimalSafeViewportDelta(screenRect, insets);
      if (dx === 0 && dy === 0) {
        return false;
      }
      animateToTransform(
        {
          zoom: base.zoom,
          pan: {
            x: Math.round(base.pan.x + dx),
            y: Math.round(base.pan.y + dy),
          },
        },
        180
      );
      return true;
    },
    [animateToTransform, containerRef, measureSafeInsets]
  );

  const centerDiagramOnPoint = useCallback(
    (graphX: number, graphY: number, animate = false): void => {
      const insets = measureSafeInsets({ useCached: !animate });
      const safeW = Math.max(120, insets.viewportWidth - insets.left - insets.right);
      const safeH = Math.max(120, insets.viewportHeight - insets.top - insets.bottom);
      const currentZoom = transformRef.current.zoom;
      const target: CanvasTransform = {
        zoom: currentZoom,
        pan: {
          x: Math.round(insets.left + safeW / 2 - graphX * currentZoom),
          y: Math.round(insets.top + safeH / 2 - graphY * currentZoom),
        },
      };
      if (animate) {
        animateToTransform(target, 180);
      } else {
        applyTransformNow(clampTransform(target));
      }
    },
    [animateToTransform, applyTransformNow, clampTransform, measureSafeInsets]
  );

  const centerDiagramOnPerson = useCallback(
    (personId: string, animate: boolean): boolean => {
      let cx: number | null = null;
      let cy: number | null = null;
      let itemLeftX = 0;
      let itemRightX = 0;
      let itemTopY = 0;
      let itemBottomY = 0;
      const targetNode = diagramLayout.byId.get(personId);
      if (targetNode) {
        cx = targetNode.x + ARCHIVAL_NODE_W / 2;
        cy = targetNode.y + ARCHIVAL_NODE_H / 2;
        itemLeftX = targetNode.x;
        itemRightX = targetNode.x + ARCHIVAL_NODE_W;
        itemTopY = targetNode.y;
        itemBottomY = targetNode.y + ARCHIVAL_NODE_H;
      } else {
        for (const strip of diagramLayout.earlyLossStrips) {
          const chip = strip.chips.find((c) => c.person.id === personId);
          if (chip) {
            cx = chip.x + chip.width / 2;
            cy = chip.y + chip.height / 2;
            itemLeftX = chip.x;
            itemRightX = chip.x + chip.width;
            itemTopY = chip.y;
            itemBottomY = chip.y + chip.height;
            break;
          }
        }
      }
      if (cx === null || cy === null) {
        return false;
      }
      const insets = measureSafeInsets();
      const vw = insets.viewportWidth;
      const vh = insets.viewportHeight;
      const isCompact = vw < MOBILE_TREE_BREAKPOINT_PX;
      const targetZoom = isCompact
        ? 0.88
        : Number(Math.max(0.92, Math.min(1.05, transformRef.current.zoom)).toFixed(2));
      const effectiveRight = isCompact
        ? Math.max(MOBILE_ZOOM_CONTROLS_COLUMN_PX, insets.right)
        : insets.right;
      const safeW = Math.max(120, vw - insets.left - effectiveRight);
      const focalX = isCompact ? insets.left + safeW / 2 : Math.max(vw * 0.36, (vw - 320) / 2);
      const safeH = Math.max(120, vh - insets.top - insets.bottom);
      const focalY = insets.top + safeH * (isCompact ? 0.36 : 0.44);
      let panX = Math.round(focalX - cx * targetZoom);
      if (isCompact) {
        const rightClearX = vw - effectiveRight;
        const itemRightScreen = itemRightX * targetZoom + panX;
        if (itemRightScreen > rightClearX) {
          panX -= Math.ceil(itemRightScreen - rightClearX);
        }
        const itemLeftScreen = itemLeftX * targetZoom + panX;
        if (itemLeftScreen < insets.left) {
          panX += Math.ceil(insets.left - itemLeftScreen);
        }
      }
      let panY = Math.round(focalY - cy * targetZoom);
      if (!isCompact) {
        panY = resolveToolbarSafePanY({
          initialPanY: panY,
          zoom: targetZoom,
          focalTopGraphY: itemTopY,
          focalBottomGraphY: itemBottomY,
          insets,
          genBands: diagramLayout.genBands,
        });
      } else {
        const minCompactPanY = Math.ceil(insets.top - itemTopY * targetZoom);
        if (panY < minCompactPanY) {
          panY = minCompactPanY;
        }
      }
      const targetTransform: CanvasTransform = {
        zoom: targetZoom,
        pan: {
          x: panX,
          y: panY,
        },
      };
      if (animate) {
        animateToTransform(targetTransform, 240);
      } else {
        applyTransformNow(clampTransform(targetTransform));
      }
      return true;
    },
    [
      animateToTransform,
      applyTransformNow,
      clampTransform,
      diagramLayout.byId,
      diagramLayout.earlyLossStrips,
      diagramLayout.genBands,
      measureSafeInsets,
    ]
  );

  const handleDiagramZoomBy = useCallback(
    (factor: number): void => {
      const { width, height } = getViewportSize();
      const focal = { x: width / 2, y: height / 2 };
      const base = animationTargetRef.current ?? transformRef.current;
      const minZoom = Math.min(0.22, computeFitTransform().zoom);
      animateToTransform(
        computeZoomAroundPoint({
          currentPan: base.pan,
          currentZoom: base.zoom,
          targetZoom: base.zoom * factor,
          focalPoint: focal,
          minZoom,
        }),
        180
      );
    },
    [animateToTransform, computeFitTransform, getViewportSize]
  );

  const handleDiagramResetZoom = useCallback((): void => {
    const { width, height } = getViewportSize();
    const focal = { x: width / 2, y: height / 2 };
    const base = animationTargetRef.current ?? transformRef.current;
    animateToTransform(
      computeZoomAroundPoint({
        currentPan: base.pan,
        currentZoom: base.zoom,
        targetZoom: 1,
        focalPoint: focal,
      }),
      180
    );
  }, [animateToTransform, getViewportSize]);

  return {
    semanticZoom,
    transformRef,
    animationTargetRef,
    inertiaSpeedRef,
    containerRectRef,
    markZooming,
    cancelMotion,
    scheduleTransform,
    readContainerOffset,
    measureSafeInsets,
    clampTransform,
    animateToTransform,
    ensureDiagramRectInSafeViewport,
    startInertia,
    computeFitTransform,
    computeInitialTransform,
    applyInitialViewport,
    fitToViewport,
    animateFitToViewport,
    centerDiagramOnPoint,
    centerDiagramOnPerson,
    handleDiagramZoomBy,
    handleDiagramResetZoom,
    getZoom,
    getViewportSnapshot,
    subscribeTransform,
  };
}
