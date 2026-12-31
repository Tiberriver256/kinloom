import type {
  ArchivalWallPrintPalette,
  ArchivalWallPrintPreset,
  ArchivalWallPrintSize,
  ArchiveBundle,
  BranchConfig,
  Person,
} from '@kinloom/core';
import { getArchivalWallPrintPresetMeta, preparePrintArchive, renderArchivalWallPrint } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useOptionalArchiveUiState } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import overlayStyles from '../styles/Overlays.module.css';
import styles from './ArchivalWallPrintModal.module.css';
import type { CanvasPanDirection } from './CanvasPanControls.js';
import { WallPrintFooter } from './wallPrint/WallPrintFooter.js';
import { WallPrintSidebar } from './wallPrint/WallPrintSidebar.js';
import { WALL_PRINT_ZOOM_STEPS, WallPrintStage } from './wallPrint/WallPrintStage.js';
import {
  openWallPrintPdfWindow,
  preloadWallPrintFonts,
  REDACTED_NAME_RE,
  rasterizeSvgToPng,
  resolveArchivalAssetUrl,
  triggerBlobDownload,
  useWallPrintMediaInlining,
  type WallPrintRenderResult,
  withWallPrintEmbeddedSvg,
} from './wallPrint/wallPrintExport.js';

export { resolveArchivalAssetUrl };

export interface ArchivalWallPrintModalProps {
  readonly open: boolean;
  readonly bundle: ArchiveBundle;
  readonly familyName?: string;
  readonly baseUrl?: string;
  readonly branches?: readonly BranchConfig[];
  readonly initialFocalPersonId?: string | null;
  readonly onClose: () => void;
}

const EMPTY_BRANCHES: readonly BranchConfig[] = [];
const PAN_KEY_STEP = 48;

const PAN_KEY_DIRECTION: Record<string, CanvasPanDirection> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const CANVAS_PAN_DELTA: Record<CanvasPanDirection, readonly [number, number]> = {
  left: [-PAN_KEY_STEP, 0],
  right: [PAN_KEY_STEP, 0],
  up: [0, -PAN_KEY_STEP],
  down: [0, PAN_KEY_STEP],
};

function clampOffset(value: number, maxOffset: number): number {
  return Math.max(-maxOffset, Math.min(maxOffset, value));
}

function useWallPrintViewport(onResetAnnounce?: () => void, singleKeyShortcutsEnabled = true) {
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originPanX: number;
    readonly originPanY: number;
  } | null>(null);
  const pendingPanRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const [zoomIndex, setZoomIndex] = useState<number>(0);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const zoom = WALL_PRINT_ZOOM_STEPS[zoomIndex] ?? 1;

  const cancelPendingPan = useCallback((): void => {
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    pendingPanRef.current = null;
  }, []);

  const flushPendingPan = useCallback((): void => {
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    const next = pendingPanRef.current;
    pendingPanRef.current = null;
    if (next) {
      setPan(next);
    }
  }, []);

  useEffect(() => cancelPendingPan, [cancelPendingPan]);

  const resetViewport = useCallback((): void => {
    cancelPendingPan();
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
  }, [cancelPendingPan]);

  const handleResetZoom = useCallback((): void => {
    resetViewport();
    onResetAnnounce?.();
  }, [resetViewport, onResetAnnounce]);

  const handleZoomOut = useCallback((): void => {
    const next = Math.max(0, zoomIndex - 1);
    setZoomIndex(next);
    if (next === 0) {
      cancelPendingPan();
      setPan({ x: 0, y: 0 });
    }
  }, [zoomIndex, cancelPendingPan]);

  const handleZoomIn = useCallback((): void => {
    setZoomIndex((prev) => Math.min(WALL_PRINT_ZOOM_STEPS.length - 1, prev + 1));
  }, []);

  const handlePanStep = useCallback(
    (direction: CanvasPanDirection): void => {
      if (zoom <= 1) {
        return;
      }
      const [dx, dy] = CANVAS_PAN_DELTA[direction];
      const maxOffset = 380 * (zoom - 1);
      setPan((prev) => ({
        x: clampOffset(prev.x + dx, maxOffset),
        y: clampOffset(prev.y + dy, maxOffset),
      }));
    },
    [zoom]
  );

  const handleDialogKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDialogElement>): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if ((e.target as HTMLElement | null)?.closest('select, input, [role="radiogroup"]')) {
        return;
      }
      if (singleKeyShortcutsEnabled) {
        if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          handleZoomIn();
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          handleZoomOut();
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          handleResetZoom();
          return;
        }
      }
      const direction = zoom > 1 ? PAN_KEY_DIRECTION[e.key] : undefined;
      if (direction) {
        e.preventDefault();
        handlePanStep(direction);
      }
    },
    [zoom, singleKeyShortcutsEnabled, handleZoomIn, handleZoomOut, handleResetZoom, handlePanStep]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (zoom <= 1 || (e.target as HTMLElement | null)?.closest('button, [role="group"]')) {
        return;
      }
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic or untracked pointers throw NotFoundError under strict Pointer Events.
      }
      dragOriginRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: pan.x,
        originPanY: pan.y,
      };
      setIsDragging(true);
    },
    [zoom, pan.x, pan.y]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) {
        return;
      }
      const maxOffset = 380 * (zoom - 1);
      pendingPanRef.current = {
        x: clampOffset(origin.originPanX + (e.clientX - origin.startX), maxOffset),
        y: clampOffset(origin.originPanY + (e.clientY - origin.startY), maxOffset),
      };
      if (panRafRef.current === null) {
        panRafRef.current = window.requestAnimationFrame(() => {
          panRafRef.current = null;
          flushPendingPan();
        });
      }
    },
    [zoom, flushPendingPan]
  );

  const handlePointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (dragOriginRef.current?.pointerId === e.pointerId) {
        if (e.type === 'pointercancel') {
          cancelPendingPan();
        } else {
          flushPendingPan();
        }
        dragOriginRef.current = null;
        setIsDragging(false);
      }
    },
    [cancelPendingPan, flushPendingPan]
  );

  return {
    zoomIndex,
    zoom,
    pan,
    isDragging,
    resetViewport,
    handleResetZoom,
    handleZoomOut,
    handleZoomIn,
    handlePanStep,
    handleDialogKeyDown,
    handlePointerDown,
    handlePointerMove,
    handlePointerEnd,
  };
}

function isLivingWallPrintFocalPerson(bundle: ArchiveBundle, personId: string | null): boolean {
  if (!personId) {
    return false;
  }
  const person = bundle.people.find((p) => p.id === personId);
  return Boolean(person && (person.is_living || REDACTED_NAME_RE.test(person.full_name.trim())));
}

function formatWallPrintFilename(
  printResult: WallPrintRenderResult | null,
  defaultPalette: ArchivalWallPrintPalette,
  ext: 'svg' | 'png'
): string {
  if (!printResult) {
    return `kinloom-wall-print.${ext}`;
  }
  const paletteSuffix = printResult.palette === defaultPalette ? '' : `-${printResult.palette}`;
  return `kinloom-${printResult.preset}${paletteSuffix}-${printResult.physicalSize}.${ext}`;
}

function buildWallPrintBranchLabels(branches: readonly BranchConfig[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const b of branches) {
    map[b.id.toLowerCase()] = b.label;
  }
  return map;
}

function selectEligibleFocalOptions(bundle: ArchiveBundle): readonly Person[] {
  return bundle.people
    .filter((p) => !p.is_living && !REDACTED_NAME_RE.test(p.full_name.trim()))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

function resolveInitialFocalReset(
  initialFocalPersonId: string | null,
  initialFocalIsLiving: boolean
): { readonly focalPersonId: string | null; readonly status: string } {
  if (initialFocalIsLiving) {
    return {
      focalPersonId: '',
      status: 'Living relatives are excluded from wall prints; using auto focal person.',
    };
  }
  return {
    focalPersonId: initialFocalPersonId,
    status: '',
  };
}

export const ArchivalWallPrintModal: React.FC<ArchivalWallPrintModalProps> = ({
  open,
  bundle,
  familyName,
  baseUrl,
  branches = EMPTY_BRANCHES,
  initialFocalPersonId = null,
  onClose,
}) => {
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const initialFocalIsLiving = isLivingWallPrintFocalPerson(bundle, initialFocalPersonId);

  const [preset, setPreset] = useState<ArchivalWallPrintPreset>('spacetime-tapestry');
  const [palette, setPalette] = useState<ArchivalWallPrintPalette>('parchment');
  const [size, setSize] = useState<ArchivalWallPrintSize>('48x30');
  const [focalPersonId, setFocalPersonId] = useState<string>(
    initialFocalPersonId && !initialFocalIsLiving ? initialFocalPersonId : ''
  );
  const [includePortraits, setIncludePortraits] = useState<boolean>(true);
  const [includeEvents, setIncludeEvents] = useState<boolean>(true);
  const [exportStatus, setExportStatus] = useState<string>(
    open && initialFocalIsLiving
      ? 'Living relatives are excluded from wall prints; using auto focal person.'
      : ''
  );
  const [exportingPng, setExportingPng] = useState<boolean>(false);

  const singleKeyShortcutsEnabled = useOptionalArchiveUiState()?.singleKeyShortcutsEnabled ?? true;

  const announceViewportReset = useCallback((): void => {
    setExportStatus('Preview zoom and pan reset.');
  }, []);

  const viewport = useWallPrintViewport(announceViewportReset, singleKeyShortcutsEnabled);
  const dialogRef = useDialogFocusTrap({ open, onClose, initialFocusRef: closeBtnRef });

  const [prevOpen, setPrevOpen] = useState(open);
  const [prevInitialFocalPersonId, setPrevInitialFocalPersonId] = useState(initialFocalPersonId);
  if (open !== prevOpen || initialFocalPersonId !== prevInitialFocalPersonId) {
    setPrevOpen(open);
    setPrevInitialFocalPersonId(initialFocalPersonId);
    if (open) {
      viewport.resetViewport();
      const reset = resolveInitialFocalReset(initialFocalPersonId, initialFocalIsLiving);
      if (reset.focalPersonId !== null) {
        setFocalPersonId(reset.focalPersonId);
      }
      setExportStatus(reset.status);
    }
  }

  const { portraitDataUris, placePhotoDataUris, inliningMedia } = useWallPrintMediaInlining({
    open,
    includePortraits,
    bundle,
    baseUrl,
  });

  useEffect(() => {
    if (open) {
      preloadWallPrintFonts();
    }
  }, [open]);

  const branchLabels = useMemo(() => buildWallPrintBranchLabels(branches), [branches]);
  const eligibleFocalOptions = useMemo(() => selectEligibleFocalOptions(bundle), [bundle]);
  const activePresetMeta = useMemo(() => getArchivalWallPrintPresetMeta(preset), [preset]);

  const preparedArchive = useMemo(() => {
    if (!open) {
      return null;
    }
    return preparePrintArchive(bundle, {
      focalPersonId: focalPersonId || undefined,
      archiveTitle: familyName ? `The ${familyName} Archive` : undefined,
      includePortraits,
      includeEvents,
      mediaBaseUrl: baseUrl,
      portraitDataUris,
      placePhotoDataUris,
      branchLabels,
    });
  }, [
    open,
    bundle,
    focalPersonId,
    familyName,
    includePortraits,
    includeEvents,
    baseUrl,
    portraitDataUris,
    placePhotoDataUris,
    branchLabels,
  ]);

  const printResult = useMemo(() => {
    if (!open || !preparedArchive) {
      return null;
    }
    return renderArchivalWallPrint(bundle, { preset, palette, size, preparedArchive });
  }, [open, bundle, preset, palette, size, preparedArchive]);

  const handleSelectPreset = useCallback(
    (nextPreset: ArchivalWallPrintPreset): void => {
      const meta = getArchivalWallPrintPresetMeta(nextPreset);
      setPreset(nextPreset);
      setSize(meta.recommendedSize);
      setPalette(meta.defaultPalette);
      viewport.resetViewport();
      setExportStatus('');
    },
    [viewport.resetViewport]
  );

  const buildExportFilename = useCallback(
    (ext: 'svg' | 'png'): string =>
      formatWallPrintFilename(printResult, activePresetMeta.defaultPalette, ext),
    [printResult, activePresetMeta.defaultPalette]
  );

  const handleDownloadSvg = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const filename = buildExportFilename('svg');
    const physicalSizeLabel = printResult.physicalSizeLabel;
    withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
      triggerBlobDownload(new Blob([embeddedSvg], { type: 'image/svg+xml;charset=utf-8' }), filename);
      setExportStatus(`Downloaded ${filename} (${physicalSizeLabel}).`);
    });
  }, [printResult, buildExportFilename]);

  const handleDownloadPng = useCallback((): void => {
    if (!printResult || exportingPng) {
      return;
    }
    setExportingPng(true);
    setExportStatus(`Rendering PNG (${printResult.widthPx} × ${printResult.heightPx}\u00A0px)…`);
    const { widthPx, heightPx } = printResult;
    const filename = buildExportFilename('png');
    withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
      rasterizeSvgToPng({
        svg: embeddedSvg,
        widthPx,
        heightPx,
        filename,
        onFinish: (status) => {
          setExportingPng(false);
          setExportStatus(status);
        },
      });
    });
  }, [printResult, exportingPng, buildExportFilename]);

  const handlePrintPdf = useCallback((): void => {
    if (printResult) {
      setExportStatus(openWallPrintPdfWindow(printResult));
    }
  }, [printResult]);

  if (!open || !printResult) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      open
      className={`${cx(overlayStyles, 'lightbox-backdrop')} ${cx(styles, 'wall-print-backdrop')}`}
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={viewport.handleDialogKeyDown}
    >
      <button
        type="button"
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close archival wall prints dialog"
        onClick={onClose}
      />

      <div className={cx(styles, 'wall-print-card')}>
        <div className={cx(styles, 'wall-print-header')}>
          <div className={cx(styles, 'wall-print-header-copy')}>
            <span className={cx(styles, 'wall-print-eyebrow')}>
              Archival Wall Prints
              <span className={cx(styles, 'wall-print-eyebrow-inspiration')}>
                {' '}
                · {activePresetMeta.historicalInspiration}
              </span>
            </span>
            <h2 id={titleId} className={cx(styles, 'wall-print-title')}>
              {activePresetMeta.title}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(styles, 'wall-print-close-btn')}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className={cx(styles, 'wall-print-body')}>
          <WallPrintSidebar
            preset={preset}
            palette={palette}
            size={size}
            focalPersonId={focalPersonId}
            eligibleFocalOptions={eligibleFocalOptions}
            includePortraits={includePortraits}
            includeEvents={includeEvents}
            onSelectPreset={handleSelectPreset}
            onSelectPalette={(nextPalette) => {
              setPalette(nextPalette);
              setExportStatus('');
            }}
            onSelectSize={(nextSize) => {
              setSize(nextSize);
              setExportStatus('');
            }}
            onSelectFocalPerson={(nextId) => {
              setFocalPersonId(nextId);
              setExportStatus('');
            }}
            onTogglePortraits={setIncludePortraits}
            onToggleEvents={setIncludeEvents}
          />

          <WallPrintStage
            printResult={printResult}
            zoomIndex={viewport.zoomIndex}
            zoom={viewport.zoom}
            pan={viewport.pan}
            isDragging={viewport.isDragging}
            onZoomOut={viewport.handleZoomOut}
            onZoomIn={viewport.handleZoomIn}
            onResetZoom={viewport.handleResetZoom}
            onPan={viewport.handlePanStep}
            onPointerDown={viewport.handlePointerDown}
            onPointerMove={viewport.handlePointerMove}
            onPointerEnd={viewport.handlePointerEnd}
          />
        </div>

        <WallPrintFooter
          exportStatus={exportStatus}
          inliningMedia={inliningMedia}
          exportingPng={exportingPng}
          printResult={printResult}
          onDownloadSvg={handleDownloadSvg}
          onDownloadPng={handleDownloadPng}
          onPrintPdf={handlePrintPdf}
        />
      </div>
    </dialog>
  );
};
