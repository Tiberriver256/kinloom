import {
  isValidMediaCalloutBbox,
  type MediaCallout,
  type MediaCalloutBbox,
  resolveMediaCalloutKey,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useOptionalArchiveUiState } from '../context/ArchiveUiContext.js';
import { cx } from '../lib/cx.js';
import {
  clampLightboxPan2D,
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  LIGHTBOX_SMART_ZOOM,
  type LightboxOpticalFilter,
  type LightboxPanOffset,
  type LightboxQuadrantSpec,
  type LightboxRotationDeg,
  measureContainedImageBounds,
  resolveCalloutViewportTransform,
  resolveLightboxSwipeDirection,
  resolveQuadrantPanOffset,
  rotateLightboxAngle,
  stepLightboxIndex,
  stepLightboxZoom,
} from '../lib/lightboxModel.js';
import styles from './ArchivalLightbox.module.css';
import { LightboxFolioDrawer } from './lightbox/LightboxFolioDrawer.js';
import {
  type ArchivalLightboxItem,
  dispatchLightboxKeyDown,
  hasHandwritingReading,
  LightboxFooter,
  LightboxHeader,
  LightboxStage,
  resolveLightboxTextMeta,
} from './lightbox/LightboxParts.js';
import { LightboxShareButton } from './lightbox/LightboxShareControls.js';
import {
  useLightboxDismiss,
  useLightboxModalSync,
  useLightboxScrollLock,
} from './lightbox/useLightboxDialog.js';
import type { ShareContentKind } from './shareHelpers.js';

export type { ArchivalLightboxItem };

function resolveLightboxShareKind(item: ArchivalLightboxItem): ShareContentKind {
  const normalizedKind = item.kind?.trim().toLowerCase();
  if (normalizedKind === 'portrait') {
    return 'portrait';
  }
  if (normalizedKind === 'document_scan' || normalizedKind === 'record_scan') {
    return 'document';
  }
  if (normalizedKind === 'family_photo' || normalizedKind === 'headstone' || normalizedKind === 'milestone') {
    return 'photo';
  }
  const normalizedLabel = item.kindLabel?.trim().toLowerCase() ?? '';
  if (normalizedLabel.includes('portrait')) {
    return 'portrait';
  }
  if (normalizedLabel.includes('document') || normalizedLabel.includes('record')) {
    return 'document';
  }
  return 'photo';
}

export interface LightboxInitialCallout {
  readonly key: string;
  readonly calloutIndex?: number | undefined;
  readonly calloutId?: string | undefined;
  readonly bbox?: MediaCalloutBbox | undefined;
}

export interface ArchivalLightboxProps {
  readonly items: readonly ArchivalLightboxItem[];
  readonly activeIndex: number | null;
  readonly onClose: () => void;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onChangeCallout?: ((calloutKey: string | null) => void) | undefined;
  readonly initialCallout?: LightboxInitialCallout | undefined;
  readonly shareIsLiving?: boolean | undefined;
  readonly dialogAriaLabel?: string;
  readonly thumbnailsAriaLabel?: string;
  readonly renderHeaderExtra?: ((activeItem: ArchivalLightboxItem) => React.ReactNode) | undefined;
  readonly renderStageOverlay?: ((activeItem: ArchivalLightboxItem) => React.ReactNode) | undefined;
  readonly renderDrawerExtra?: ((activeItem: ArchivalLightboxItem) => React.ReactNode) | undefined;
  readonly stageOverlayActive?: boolean | undefined;
  readonly drawerOpenSignal?: { readonly id: number; readonly open: boolean } | undefined;
}

interface DragState {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
  readonly originPan: LightboxPanOffset;
}

interface SwipeState {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
}

interface PinchState {
  readonly startDistance: number;
  readonly startZoom: number;
}

interface TapState {
  readonly timeMs: number;
  readonly x: number;
  readonly y: number;
}

const ZERO_PAN: LightboxPanOffset = { x: 0, y: 0 };

interface LightboxTransformState {
  readonly itemId: string | null;
  readonly appliedInitialKey: string | null;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
  readonly rotation: LightboxRotationDeg;
  readonly opticalFilter: LightboxOpticalFilter;
  readonly rulerOn: boolean;
  readonly rulerPct: number;
  readonly activeCalloutIndex: number | null;
  readonly customCallout: MediaCallout | null;
}

const INITIAL_TRANSFORM: LightboxTransformState = {
  itemId: null,
  appliedInitialKey: null,
  zoom: LIGHTBOX_MIN_ZOOM,
  pan: ZERO_PAN,
  rotation: 0,
  opticalFilter: 'original',
  rulerOn: false,
  rulerPct: 48,
  activeCalloutIndex: null,
  customCallout: null,
};

function buildInitialTransformForItem(
  activeItem: ArchivalLightboxItem | null,
  initialCallout: LightboxInitialCallout | undefined
): LightboxTransformState {
  const itemId = activeItem?.id ?? null;
  const appliedInitialKey = initialCallout?.key ?? null;
  const base: LightboxTransformState = {
    ...INITIAL_TRANSFORM,
    itemId,
    appliedInitialKey,
  };
  if (!activeItem || !initialCallout || activeItem.zoomable === false) {
    return base;
  }

  const callouts = activeItem.callouts ?? [];
  let matchedIndex: number | null = null;
  let matchedCallout: MediaCallout | null = null;

  if (
    initialCallout.calloutIndex !== undefined &&
    initialCallout.calloutIndex >= 0 &&
    initialCallout.calloutIndex < callouts.length
  ) {
    matchedIndex = initialCallout.calloutIndex;
    matchedCallout = callouts[matchedIndex] ?? null;
  } else if (initialCallout.calloutId) {
    const idx = callouts.findIndex((c) => c.id?.trim() === initialCallout.calloutId);
    if (idx !== -1) {
      matchedIndex = idx;
      matchedCallout = callouts[idx] ?? null;
    }
  }

  const targetBbox =
    matchedCallout?.bbox ??
    (initialCallout.bbox && isValidMediaCalloutBbox(initialCallout.bbox) ? initialCallout.bbox : null);
  if (!targetBbox) {
    return base;
  }

  const viewport = resolveCalloutViewportTransform(targetBbox, 640, 480);
  return {
    ...base,
    zoom: viewport.zoom,
    pan: viewport.pan,
    activeCalloutIndex: matchedIndex,
    customCallout: matchedIndex === null ? { label: 'Selected excerpt', bbox: targetBbox } : null,
  };
}

function useLightboxTransform(
  activeItem: ArchivalLightboxItem | null,
  initialCallout: LightboxInitialCallout | undefined,
  stageRef: React.RefObject<HTMLDivElement | null>
) {
  const activeItemId = activeItem?.id ?? null;
  const targetInitialKey = initialCallout?.key ?? null;
  const [transform, setTransform] = useState<LightboxTransformState>(INITIAL_TRANSFORM);

  const isCurrent = transform.itemId === activeItemId && transform.appliedInitialKey === targetInitialKey;
  const effective = isCurrent ? transform : buildInitialTransformForItem(activeItem, initialCallout);
  const { zoom, pan, rotation, opticalFilter, rulerOn, rulerPct, activeCalloutIndex, customCallout } =
    effective;

  const measureStage = useCallback((): { width: number; height: number } => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0
      ? { width: rect.width, height: rect.height }
      : { width: 640, height: 480 };
  }, [stageRef]);

  const measurePaintedImage = useCallback((): { width: number; height: number } | null => {
    const stage = stageRef.current;
    if (!stage) {
      return null;
    }
    const img = stage.querySelector<HTMLImageElement>('img');
    if (!img) {
      return null;
    }
    const wrapper = img.closest<HTMLElement>('[data-lightbox-media-frame="true"]') ?? stage;
    const bounds = measureContainedImageBounds(wrapper, img);
    return bounds ? { width: bounds.width, height: bounds.height } : null;
  }, [stageRef]);

  const resolveBase = useCallback(
    (prev: LightboxTransformState): LightboxTransformState =>
      prev.itemId === activeItemId && prev.appliedInitialKey === targetInitialKey
        ? prev
        : buildInitialTransformForItem(activeItem, initialCallout),
    [activeItem, activeItemId, initialCallout, targetInitialKey]
  );

  const applyZoom = useCallback(
    (nextZoom: number) => {
      const clampedZoom = Math.max(
        LIGHTBOX_MIN_ZOOM,
        Math.min(LIGHTBOX_MAX_ZOOM, Math.round(nextZoom * 100) / 100)
      );
      const { width, height } = measureStage();
      setTransform((prev) => {
        const base = resolveBase(prev);
        return {
          ...base,
          zoom: clampedZoom,
          pan: clampLightboxPan2D(base.pan, clampedZoom, width, height, base.rotation),
          activeCalloutIndex: clampedZoom <= LIGHTBOX_MIN_ZOOM ? null : base.activeCalloutIndex,
          customCallout: clampedZoom <= LIGHTBOX_MIN_ZOOM ? null : base.customCallout,
        };
      });
    },
    [measureStage, resolveBase]
  );

  const applyPan = useCallback(
    (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => {
      const { width, height } = measureStage();
      setTransform((prev) => {
        const base = resolveBase(prev);
        return {
          ...base,
          pan: clampLightboxPan2D(updater(base.pan), base.zoom, width, height, base.rotation),
        };
      });
    },
    [measureStage, resolveBase]
  );

  const applyRotate = useCallback(() => {
    const { width, height } = measureStage();
    setTransform((prev) => {
      const base = resolveBase(prev);
      const nextRot = rotateLightboxAngle(base.rotation, 'cw');
      return {
        ...base,
        rotation: nextRot,
        pan: clampLightboxPan2D(base.pan, base.zoom, width, height, nextRot),
      };
    });
  }, [measureStage, resolveBase]);

  const applyOpticalFilter = useCallback(
    (nextFilter: LightboxOpticalFilter) => {
      setTransform((prev) => {
        const base = resolveBase(prev);
        return { ...base, opticalFilter: nextFilter };
      });
    },
    [resolveBase]
  );

  const applyToggleRuler = useCallback(() => {
    setTransform((prev) => {
      const base = resolveBase(prev);
      return { ...base, rulerOn: !base.rulerOn };
    });
  }, [resolveBase]);

  const applyRulerPct = useCallback(
    (nextPct: number) => {
      setTransform((prev) => {
        const base = resolveBase(prev);
        return { ...base, rulerPct: nextPct };
      });
    },
    [resolveBase]
  );

  const applyQuadrant = useCallback(
    (q: LightboxQuadrantSpec) => {
      const { width, height } = measureStage();
      setTransform((prev) => {
        const base = resolveBase(prev);
        const targetZoom = base.zoom > LIGHTBOX_MIN_ZOOM ? base.zoom : LIGHTBOX_SMART_ZOOM;
        return {
          ...base,
          zoom: targetZoom,
          pan: resolveQuadrantPanOffset(q, targetZoom, width, height),
        };
      });
    },
    [measureStage, resolveBase]
  );

  const applyCallout = useCallback(
    (index: number, callout: MediaCallout) => {
      const { width, height } = measureStage();
      const painted = measurePaintedImage();
      const viewport = resolveCalloutViewportTransform(
        callout.bbox,
        width,
        height,
        painted?.width,
        painted?.height
      );
      setTransform((prev) => {
        const base = resolveBase(prev);
        return {
          ...base,
          zoom: viewport.zoom,
          pan: viewport.pan,
          rotation: 0,
          activeCalloutIndex: index,
          customCallout: null,
        };
      });
    },
    [measurePaintedImage, measureStage, resolveBase]
  );

  const resetAll = useCallback(() => {
    setTransform({ ...INITIAL_TRANSFORM, itemId: activeItemId, appliedInitialKey: targetInitialKey });
  }, [activeItemId, targetInitialKey]);

  return {
    zoom,
    pan,
    rotation,
    opticalFilter,
    rulerOn,
    rulerPct,
    activeCalloutIndex,
    customCallout,
    applyZoom,
    applyPan,
    applyRotate,
    applyOpticalFilter,
    applyToggleRuler,
    applyRulerPct,
    applyQuadrant,
    applyCallout,
    resetAll,
  };
}

function useLightboxGestures(params: {
  zoom: number;
  pan: LightboxPanOffset;
  isZoomable: boolean;
  totalItems: number;
  applyZoom: (nextZoom: number) => void;
  applyPan: (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => void;
  onSmartZoomToggle: () => void;
  handlePrev: () => void;
  handleNext: () => void;
}) {
  const {
    zoom,
    pan,
    isZoomable,
    totalItems,
    applyZoom,
    applyPan,
    onSmartZoomToggle,
    handlePrev,
    handleNext,
  } = params;
  const dragRef = useRef<DragState | null>(null);
  const swipeRef = useRef<SwipeState | null>(null);
  const lastTapRef = useRef<TapState | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<PinchState | null>(null);
  const pendingMoveRef = useRef<
    | { readonly kind: 'zoom'; readonly nextZoom: number }
    | { readonly kind: 'pan'; readonly x: number; readonly y: number }
    | null
  >(null);
  const moveRafRef = useRef<number | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const cancelPendingMove = useCallback((): void => {
    if (moveRafRef.current !== null) {
      window.cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pendingMoveRef.current = null;
  }, []);

  const flushPendingMove = useCallback((): void => {
    if (moveRafRef.current !== null) {
      window.cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    const pending = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (!pending) {
      return;
    }
    if (pending.kind === 'zoom') {
      applyZoom(pending.nextZoom);
    } else {
      applyPan(() => ({ x: pending.x, y: pending.y }));
    }
  }, [applyZoom, applyPan]);

  useEffect(() => cancelPendingMove, [cancelPendingMove]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement | null)?.closest('button, a, input, video, audio, iframe')) {
      return;
    }
    if (event.pointerId !== undefined) {
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (isZoomable && activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot((pts[0]?.x ?? 0) - (pts[1]?.x ?? 0), (pts[0]?.y ?? 0) - (pts[1]?.y ?? 0));
      if (dist > 10) {
        pinchRef.current = { startDistance: dist, startZoom: zoom };
        dragRef.current = null;
        swipeRef.current = null;
        lastTapRef.current = null;
        setIsPanning(false);
        return;
      }
    }
    if (isZoomable && activePointersRef.current.size === 1) {
      const now = Date.now();
      const prevTap = lastTapRef.current;
      if (
        prevTap &&
        now - prevTap.timeMs < 320 &&
        Math.hypot(event.clientX - prevTap.x, event.clientY - prevTap.y) < 28
      ) {
        lastTapRef.current = null;
        swipeRef.current = null;
        dragRef.current = null;
        onSmartZoomToggle();
        return;
      }
      lastTapRef.current = { timeMs: now, x: event.clientX, y: event.clientY };
    }
    if (!isZoomable || zoom <= LIGHTBOX_MIN_ZOOM) {
      if (totalItems > 1) {
        swipeRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
      }
      return;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originPan: pan,
    };
    setIsPanning(true);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic or untracked pointers throw NotFoundError under strict Pointer Events.
    }
  };

  const scheduleMoveFlush = (): void => {
    if (moveRafRef.current === null) {
      moveRafRef.current = window.requestAnimationFrame(() => {
        moveRafRef.current = null;
        flushPendingMove();
      });
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.pointerId !== undefined && activePointersRef.current.has(event.pointerId)) {
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinchRef.current && activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot((pts[0]?.x ?? 0) - (pts[1]?.x ?? 0), (pts[0]?.y ?? 0) - (pts[1]?.y ?? 0));
      if (dist > 10) {
        pendingMoveRef.current = {
          kind: 'zoom',
          nextZoom: pinchRef.current.startZoom * (dist / pinchRef.current.startDistance),
        };
        scheduleMoveFlush();
      }
      return;
    }
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }
    pendingMoveRef.current = {
      kind: 'pan',
      x: drag.originPan.x + (event.clientX - drag.startX),
      y: drag.originPan.y + (event.clientY - drag.startY),
    };
    scheduleMoveFlush();
  };

  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.type === 'pointercancel') {
      cancelPendingMove();
    } else {
      flushPendingMove();
    }
    if (event.pointerId !== undefined) {
      activePointersRef.current.delete(event.pointerId);
    }
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (dragRef.current !== null && dragRef.current.pointerId === event.pointerId) {
      dragRef.current = null;
      setIsPanning(false);
    }
    const activeSwipe = swipeRef.current;
    if (activeSwipe === null || activeSwipe.pointerId !== event.pointerId) {
      return;
    }
    swipeRef.current = null;
    if (event.type === 'pointercancel') {
      return;
    }
    const direction = resolveLightboxSwipeDirection(
      event.clientX - activeSwipe.startX,
      event.clientY - activeSwipe.startY
    );
    if (direction === 'next') {
      handleNext();
    } else if (direction === 'prev') {
      handlePrev();
    }
  };

  return { isPanning, onPointerDown, onPointerMove, onPointerEnd };
}

function getActiveItem(
  items: readonly ArchivalLightboxItem[],
  activeIndex: number | null
): ArchivalLightboxItem | null {
  if (activeIndex === null || activeIndex < 0 || activeIndex >= items.length) {
    return null;
  }
  return items[activeIndex] ?? null;
}

function isDefaultTransform(t: {
  zoom: number;
  pan: LightboxPanOffset;
  rotation: LightboxRotationDeg;
  opticalFilter: LightboxOpticalFilter;
  activeCalloutIndex: number | null;
  customCallout: MediaCallout | null;
}): boolean {
  return (
    t.zoom === LIGHTBOX_MIN_ZOOM &&
    t.pan.x === 0 &&
    t.pan.y === 0 &&
    t.rotation === 0 &&
    t.opticalFilter === 'original' &&
    t.activeCalloutIndex === null &&
    t.customCallout === null
  );
}

function resolveLightboxOverlayProps(
  activeItem: ArchivalLightboxItem,
  stageOverlayActive: boolean,
  gestures: ReturnType<typeof useLightboxGestures>,
  renderStageOverlay: ((item: ArchivalLightboxItem) => React.ReactNode) | undefined,
  renderDrawerExtra: ((item: ArchivalLightboxItem) => React.ReactNode) | undefined
) {
  return {
    onPointerDown: stageOverlayActive ? undefined : gestures.onPointerDown,
    onPointerMove: stageOverlayActive ? undefined : gestures.onPointerMove,
    onPointerEnd: stageOverlayActive ? undefined : gestures.onPointerEnd,
    stageOverlay: renderStageOverlay ? renderStageOverlay(activeItem) : undefined,
    drawerExtra: renderDrawerExtra ? renderDrawerExtra(activeItem) : undefined,
  };
}

function resolveDefaultDrawerOpen(activeItem: ArchivalLightboxItem | null): boolean {
  if (hasHandwritingReading(activeItem)) {
    return true;
  }
  const isWideViewport = typeof window === 'undefined' || window.innerWidth >= 900;
  return Boolean(activeItem && activeItem.kind === 'record_scan' && isWideViewport);
}

function useLightboxDrawerState(
  activeItem: ArchivalLightboxItem | null,
  drawerOpenSignal: { readonly id: number; readonly open: boolean } | undefined,
  setLiveStatus: (status: string) => void
): { readonly drawerOpen: boolean; readonly toggleDrawer: () => void } {
  const [drawerOverride, setDrawerOverride] = useState<{ itemId: string; open: boolean } | null>(null);
  const [appliedDrawerSignalId, setAppliedDrawerSignalId] = useState<number>(0);

  if (drawerOpenSignal && drawerOpenSignal.id !== appliedDrawerSignalId && activeItem) {
    setAppliedDrawerSignalId(drawerOpenSignal.id);
    setDrawerOverride({ itemId: activeItem.id, open: drawerOpenSignal.open });
  }

  const drawerOpen =
    activeItem && drawerOverride?.itemId === activeItem.id
      ? drawerOverride.open
      : resolveDefaultDrawerOpen(activeItem);

  const toggleDrawer = useCallback(() => {
    if (!activeItem) {
      return;
    }
    const nextOpen = !drawerOpen;
    setDrawerOverride({ itemId: activeItem.id, open: nextOpen });
    setLiveStatus(nextOpen ? 'Archival details opened' : 'Archival details closed');
  }, [activeItem, drawerOpen, setLiveStatus]);

  return { drawerOpen, toggleDrawer };
}

/**
 * Canonical native top-layer `<dialog>` archival viewer implementing Quiet Folio + Smart Document Mode:
 * 1×–4× zoom, 2-finger pinch & double-tap smart zoom, pointer/keyboard pan, 3×3 loupe quadrant pad,
 * 90° rotation, Invert/Faded-Ink optical filters, draggable Census Reading Ruler, collapsible
 * Reverse-Side Folio drawer, Quiet/Lights-Out mode, and multi-photo keyboard & swipe navigation.
 */
function resolveActiveLightboxCallout(
  activeItem: ArchivalLightboxItem,
  activeCalloutIndex: number | null,
  customCallout: MediaCallout | null
): { readonly activeCallout: MediaCallout | null; readonly activeCalloutKey: string | null } {
  const indexedCallout =
    activeCalloutIndex !== null ? (activeItem.callouts?.[activeCalloutIndex] ?? null) : null;
  return {
    activeCallout: indexedCallout ?? customCallout,
    activeCalloutKey:
      indexedCallout && activeCalloutIndex !== null
        ? resolveMediaCalloutKey(indexedCallout, activeCalloutIndex)
        : null,
  };
}

function createLightboxStatusActions(
  transform: ReturnType<typeof useLightboxTransform>,
  setLiveStatus: React.Dispatch<React.SetStateAction<string>>,
  onChangeCallout?: (calloutKey: string | null) => void
) {
  return {
    applyZoomWithStatus: (z: number): void => {
      transform.applyZoom(z);
      if (z <= LIGHTBOX_MIN_ZOOM && transform.activeCalloutIndex !== null) {
        onChangeCallout?.(null);
      }
      setLiveStatus(`Zoom ${Math.round(z * 100)}%`);
    },
    resetWithStatus: (): void => {
      transform.resetAll();
      if (transform.activeCalloutIndex !== null) {
        onChangeCallout?.(null);
      }
      setLiveStatus('View reset');
    },
    rotateWithStatus: (): void => {
      transform.applyRotate();
      setLiveStatus('Rotated 90 degrees');
    },
    toggleRulerWithStatus: (): void => {
      const nextOn = !transform.rulerOn;
      transform.applyToggleRuler();
      setLiveStatus(nextOn ? 'Reading ruler shown' : 'Reading ruler hidden');
    },
    updateRulerPctWithStatus: (nextPct: number, announce = true): void => {
      transform.applyRulerPct(nextPct);
      if (announce) {
        setLiveStatus(`Reading ruler at ${nextPct}%`);
      }
    },
    selectQuadrantWithStatus: (q: LightboxQuadrantSpec): void => {
      transform.applyQuadrant(q);
      setLiveStatus(`Loupe centered on ${q.ariaLabel}`);
    },
    selectCalloutWithStatus: (index: number, callout: MediaCallout): void => {
      transform.applyCallout(index, callout);
      onChangeCallout?.(resolveMediaCalloutKey(callout, index));
      setLiveStatus(`Zoomed to ${callout.label}`);
    },
  };
}

export const ArchivalLightbox: React.FC<ArchivalLightboxProps> = ({
  items,
  activeIndex,
  onClose,
  onChangeIndex,
  onChangeCallout,
  initialCallout,
  shareIsLiving = false,
  dialogAriaLabel,
  thumbnailsAriaLabel = 'Archival photo thumbnails',
  renderHeaderExtra,
  renderStageOverlay,
  renderDrawerExtra,
  stageOverlayActive = false,
  drawerOpenSignal,
}) => {
  const headingId = useId();
  const archiveUiState = useOptionalArchiveUiState();
  const singleKeyShortcutsEnabled = archiveUiState?.singleKeyShortcutsEnabled ?? true;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [quietMode, setQuietMode] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');

  const activeItem = getActiveItem(items, activeIndex);
  const { drawerOpen, toggleDrawer } = useLightboxDrawerState(activeItem, drawerOpenSignal, setLiveStatus);
  const isOpen = activeItem !== null;
  const isZoomable = activeItem ? activeItem.zoomable !== false : false;

  const transform = useLightboxTransform(activeItem, initialCallout, stageRef);

  useLightboxScrollLock(isOpen);
  useLightboxModalSync(dialogRef, closeButtonRef, isOpen);
  useLightboxDismiss(dialogRef, isOpen, onClose);

  const handleCloseButton = (): void => {
    const dialog = dialogRef.current;
    if (dialog && typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
      return;
    }
    onClose();
  };

  const handlePrev = useCallback(() => {
    if (activeIndex !== null && items.length > 1) {
      const next = stepLightboxIndex(activeIndex, items.length, 'prev');
      onChangeIndex(next);
      setLiveStatus(`Showing item ${next + 1} of ${items.length}`);
    }
  }, [activeIndex, items.length, onChangeIndex]);

  const handleNext = useCallback(() => {
    if (activeIndex !== null && items.length > 1) {
      const next = stepLightboxIndex(activeIndex, items.length, 'next');
      onChangeIndex(next);
      setLiveStatus(`Showing item ${next + 1} of ${items.length}`);
    }
  }, [activeIndex, items.length, onChangeIndex]);

  const toggleQuiet = useCallback(() => {
    const next = !quietMode;
    setQuietMode(next);
    setLiveStatus(next ? 'Lights out mode enabled' : 'Chrome restored');
    if (next) {
      closeButtonRef.current?.focus();
    }
  }, [quietMode]);

  const handleSmartZoomToggle = useCallback(() => {
    if (!isZoomable) {
      return;
    }
    const nextZoom = transform.zoom > LIGHTBOX_MIN_ZOOM ? LIGHTBOX_MIN_ZOOM : LIGHTBOX_SMART_ZOOM;
    transform.applyZoom(nextZoom);
    setLiveStatus(`Zoom ${Math.round(nextZoom * 100)}%`);
  }, [isZoomable, transform]);

  const gestures = useLightboxGestures({
    zoom: transform.zoom,
    pan: transform.pan,
    isZoomable,
    totalItems: items.length,
    applyZoom: transform.applyZoom,
    applyPan: transform.applyPan,
    onSmartZoomToggle: handleSmartZoomToggle,
    handlePrev,
    handleNext,
  });

  if (!activeItem || activeIndex === null) {
    return null;
  }

  const { headerTitle, distinctFooterCaption, imageAlt, footerMetaLine } =
    resolveLightboxTextMeta(activeItem);
  const resolvedDialogAriaLabel = dialogAriaLabel ?? headerTitle;
  const resolvedThumbnailsAriaLabel =
    thumbnailsAriaLabel === resolvedDialogAriaLabel ? 'Lightbox thumbnails' : thumbnailsAriaLabel;
  const {
    applyZoomWithStatus,
    resetWithStatus,
    rotateWithStatus,
    toggleRulerWithStatus,
    updateRulerPctWithStatus,
    selectQuadrantWithStatus,
    selectCalloutWithStatus,
  } = createLightboxStatusActions(transform, setLiveStatus, onChangeCallout);
  const { activeCallout, activeCalloutKey } = resolveActiveLightboxCallout(
    activeItem,
    transform.activeCalloutIndex,
    transform.customCallout
  );

  const overlayProps = resolveLightboxOverlayProps(
    activeItem,
    stageOverlayActive,
    gestures,
    renderStageOverlay,
    renderDrawerExtra
  );

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-label={resolvedDialogAriaLabel}
      aria-labelledby={dialogAriaLabel ? undefined : headingId}
      className={cx(
        styles,
        quietMode ? 'archival-lightbox-dialog archival-lightbox-quiet' : 'archival-lightbox-dialog'
      )}
      onCancel={(event) => {
        if (
          isZoomable &&
          (transform.zoom > LIGHTBOX_MIN_ZOOM ||
            transform.activeCalloutIndex !== null ||
            transform.customCallout !== null)
        ) {
          event.preventDefault();
          applyZoomWithStatus(LIGHTBOX_MIN_ZOOM);
        }
      }}
      onKeyDown={(event) => {
        dispatchLightboxKeyDown({
          event,
          dialog: dialogRef.current,
          zoom: transform.zoom,
          isZoomable,
          singleKeyShortcutsEnabled,
          onClose,
          applyZoom: applyZoomWithStatus,
          applyPan: transform.applyPan,
          onResetAll: resetWithStatus,
          onRotate: rotateWithStatus,
          onToggleDrawer: toggleDrawer,
          onToggleQuiet: toggleQuiet,
          onToggleRuler: toggleRulerWithStatus,
          onSelectQuadrant: selectQuadrantWithStatus,
          handlePrev,
          handleNext,
        });
      }}
    >
      <span className={cx(styles, 'archival-lightbox-sr-only')} aria-live="polite">
        {liveStatus}
      </span>

      <LightboxHeader
        headingId={headingId}
        headerTitle={headerTitle}
        kindLabel={activeItem.kindLabel}
        activeIndex={activeIndex}
        totalItems={items.length}
        isZoomable={isZoomable}
        zoom={transform.zoom}
        isDefaultView={isDefaultTransform(transform)}
        drawerOpen={drawerOpen}
        quietMode={quietMode}
        shareControl={
          <LightboxShareButton
            itemId={activeItem.id}
            calloutKey={activeCalloutKey}
            shareKind={resolveLightboxShareKind(activeItem)}
            pageTitle={headerTitle}
            isLiving={shareIsLiving}
            className={cx(styles, 'archival-lightbox-btn')}
            testId="lightbox-header-share-btn"
          />
        }
        headerExtra={renderHeaderExtra ? renderHeaderExtra(activeItem) : undefined}
        closeButtonRef={closeButtonRef}
        onZoomOut={() => {
          applyZoomWithStatus(stepLightboxZoom(transform.zoom, 'out'));
        }}
        onZoomIn={() => {
          applyZoomWithStatus(stepLightboxZoom(transform.zoom, 'in'));
        }}
        onReset={resetWithStatus}
        onToggleDrawer={toggleDrawer}
        onToggleQuiet={toggleQuiet}
        onClose={handleCloseButton}
      />

      <div
        className={cx(
          styles,
          drawerOpen ? 'archival-lightbox-body archival-lightbox-body-with-drawer' : 'archival-lightbox-body'
        )}
      >
        <LightboxStage
          stageRef={stageRef}
          activeItem={activeItem}
          headerTitle={headerTitle}
          imageAlt={imageAlt}
          hasMultipleItems={items.length > 1}
          isZoomable={isZoomable}
          zoom={transform.zoom}
          pan={transform.pan}
          rotation={transform.rotation}
          opticalFilter={transform.opticalFilter}
          rulerOn={transform.rulerOn}
          rulerPct={transform.rulerPct}
          isPanning={gestures.isPanning}
          activeCallout={activeCallout}
          onWheelZoom={(direction) => {
            applyZoomWithStatus(stepLightboxZoom(transform.zoom, direction));
          }}
          onPointerDown={overlayProps.onPointerDown}
          onPointerMove={overlayProps.onPointerMove}
          onPointerEnd={overlayProps.onPointerEnd}
          stageOverlay={overlayProps.stageOverlay}
          onRulerDragPct={updateRulerPctWithStatus}
          onPrev={handlePrev}
          onNext={handleNext}
        />

        <LightboxFolioDrawer
          item={activeItem}
          headerTitle={headerTitle}
          isOpen={drawerOpen}
          isZoomable={isZoomable}
          zoom={transform.zoom}
          rotation={transform.rotation}
          opticalFilter={transform.opticalFilter}
          rulerOn={transform.rulerOn}
          activeCalloutIndex={transform.activeCalloutIndex}
          singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
          onToggleOpen={toggleDrawer}
          onClose={handleCloseButton}
          onRotate={rotateWithStatus}
          onSetFilter={(filter) => {
            transform.applyOpticalFilter(filter);
            setLiveStatus(`Optical filter: ${filter}`);
          }}
          onToggleRuler={toggleRulerWithStatus}
          onSelectQuadrant={selectQuadrantWithStatus}
          onSelectCallout={selectCalloutWithStatus}
          onResetView={resetWithStatus}
          shareControl={
            <LightboxShareButton
              itemId={activeItem.id}
              calloutKey={activeCalloutKey}
              shareKind={resolveLightboxShareKind(activeItem)}
              pageTitle={headerTitle}
              isLiving={shareIsLiving}
              className={cx(styles, 'archival-lightbox-btn')}
              testId="lightbox-drawer-share-btn"
            />
          }
          shareIsLiving={shareIsLiving}
          onCalloutLinkCopied={(label) => {
            setLiveStatus(`Copied link to ${label}`);
          }}
          extraContent={overlayProps.drawerExtra}
        />
      </div>

      <LightboxFooter
        items={items}
        activeIndex={activeIndex}
        distinctFooterCaption={distinctFooterCaption}
        footerMetaLine={footerMetaLine}
        footerAction={activeItem.footerAction}
        thumbnailsAriaLabel={resolvedThumbnailsAriaLabel}
        onChangeIndex={onChangeIndex}
      />
    </dialog>
  );
};
