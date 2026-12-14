import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KinshipLoomLabelPlacement, KinshipLoomLayout } from '../../lib/tree/kinshipLoomModel.js';
import {
  computeEffectiveHitRadius,
  computePinchDistance,
  computePinchZoomScale,
  getInitialLoomZoomMode,
  getIsCompactLoomViewport,
  LOOM_COMPACT_BREAKPOINT_PX,
  LOOM_MAX_ZOOM,
  LOOM_MIN_ZOOM,
  LOOM_ZOOM_STEP,
  type LoomZoomMode,
  scrollSelectedLoomNodeIntoView,
} from './treeKinshipLoomHelpers.js';

export interface KinshipLoomViewportState {
  readonly zoomMode: LoomZoomMode;
  readonly zoomScale: number;
  readonly isCompactViewport: boolean;
  readonly isFitMode: boolean;
  readonly hitRadius: number;
  readonly svgStyle: React.CSSProperties | undefined;
  readonly handleZoomIn: () => void;
  readonly handleZoomOut: () => void;
  readonly handleToggleFit: () => void;
  readonly handleTouchStart: (e: React.TouchEvent<HTMLDivElement>) => void;
  readonly handleTouchMove: (e: React.TouchEvent<HTMLDivElement>) => void;
  readonly handleTouchEnd: (e: React.TouchEvent<HTMLDivElement>) => void;
}

export function useKinshipLoomViewport(params: {
  readonly layout: KinshipLoomLayout;
  readonly selectedPersonId: string | null;
  readonly focusedPersonId?: string | null;
  readonly labelPlacementsRef?: React.RefObject<ReadonlyMap<string, KinshipLoomLabelPlacement>>;
  readonly scrollWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly svgRef: React.RefObject<SVGSVGElement | null>;
}): KinshipLoomViewportState {
  const {
    layout,
    selectedPersonId,
    focusedPersonId = null,
    labelPlacementsRef,
    scrollWrapRef,
    svgRef,
  } = params;
  const [zoomMode, setZoomMode] = useState<LoomZoomMode>(getInitialLoomZoomMode);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(getIsCompactLoomViewport);
  const [measuredSvgScale, setMeasuredSvgScale] = useState<number | null>(null);
  const pinchStateRef = useRef<{ initialDist: number; initialScale: number } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleResize = (): void => {
      setIsCompactViewport(window.innerWidth <= LOOM_COMPACT_BREAKPOINT_PX);
    };
    window.addEventListener('resize', handleResize);
    return (): void => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure rendered SVG scale when zoom changes
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || layout.width <= 0) {
      return undefined;
    }
    const syncScale = (): void => {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0) {
        setMeasuredSvgScale(rect.width / layout.width);
      }
    };
    syncScale();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(syncScale);
    observer.observe(svg);
    return (): void => {
      observer.disconnect();
    };
  }, [layout.width, zoomMode, zoomScale, svgRef]);

  useEffect(() => {
    scrollSelectedLoomNodeIntoView({
      selectedPersonId,
      focusedPersonId,
      labelPlacements: labelPlacementsRef?.current,
      wrap: scrollWrapRef.current,
      svg: svgRef.current,
      nodes: layout.nodes,
      layoutWidth: layout.width,
      layoutHeight: layout.height,
      zoomScale,
    });
  }, [
    selectedPersonId,
    focusedPersonId,
    labelPlacementsRef,
    layout.nodes,
    layout.width,
    layout.height,
    zoomScale,
    scrollWrapRef,
    svgRef,
  ]);

  const handleZoomIn = useCallback(() => {
    setZoomMode('custom');
    setZoomScale((prev) => Math.min(LOOM_MAX_ZOOM, Math.round(prev * LOOM_ZOOM_STEP * 100) / 100));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomMode('custom');
    setZoomScale((prev) => Math.max(LOOM_MIN_ZOOM, Math.round((prev / LOOM_ZOOM_STEP) * 100) / 100));
  }, []);

  const handleToggleFit = useCallback(() => {
    setZoomScale(1);
    setZoomMode((cur) => (cur === 'fit' ? 'auto' : 'fit'));
  }, []);

  const isFitMode = zoomMode === 'fit';
  const { effectiveRenderedScale, hitRadius } = computeEffectiveHitRadius({
    isFitMode,
    isCompactViewport,
    layoutWidth: layout.width,
    zoomScale,
    measuredSvgScale,
  });

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>): void => {
      const initialDist = computePinchDistance(e.touches);
      if (initialDist !== null) {
        pinchStateRef.current = { initialDist, initialScale: effectiveRenderedScale };
      }
    },
    [effectiveRenderedScale]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>): void => {
    const nextScale = computePinchZoomScale(pinchStateRef.current, e.touches);
    if (nextScale !== null) {
      setZoomMode('custom');
      setZoomScale(nextScale);
    }
  }, []);

  const handleTouchEnd = useCallback((e: React.TouchEvent<HTMLDivElement>): void => {
    if (e.touches.length < 2) {
      pinchStateRef.current = null;
    }
  }, []);

  const svgStyle: React.CSSProperties | undefined = isFitMode
    ? undefined
    : {
        width: `${Math.round(layout.width * zoomScale)}px`,
        height: `${Math.round(layout.height * zoomScale)}px`,
      };

  return {
    zoomMode,
    zoomScale,
    isCompactViewport,
    isFitMode,
    hitRadius,
    svgStyle,
    handleZoomIn,
    handleZoomOut,
    handleToggleFit,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  };
}
