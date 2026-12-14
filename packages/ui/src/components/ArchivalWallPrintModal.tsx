import type {
  ArchivalWallPrintPalette,
  ArchivalWallPrintPreset,
  ArchivalWallPrintSize,
  ArchiveBundle,
  BranchConfig,
} from '@kinloom/core';
import { getArchivalWallPrintPresetMeta, preparePrintArchive, renderArchivalWallPrint } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import overlayStyles from '../styles/Overlays.module.css';
import styles from './ArchivalWallPrintModal.module.css';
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

const PAN_DIRECTION_MAP: Record<string, readonly [number, number]> = {
  ArrowLeft: [-PAN_KEY_STEP, 0],
  ArrowRight: [PAN_KEY_STEP, 0],
  ArrowUp: [0, -PAN_KEY_STEP],
  ArrowDown: [0, PAN_KEY_STEP],
};

function clampOffset(value: number, maxOffset: number): number {
  return Math.max(-maxOffset, Math.min(maxOffset, value));
}

function useWallPrintViewport() {
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originPanX: number;
    readonly originPanY: number;
  } | null>(null);
  const [zoomIndex, setZoomIndex] = useState<number>(0);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const zoom = WALL_PRINT_ZOOM_STEPS[zoomIndex] ?? 1;

  const resetViewport = useCallback((): void => {
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleZoomOut = useCallback((): void => {
    const next = Math.max(0, zoomIndex - 1);
    setZoomIndex(next);
    if (next === 0) {
      setPan({ x: 0, y: 0 });
    }
  }, [zoomIndex]);

  const handleZoomIn = useCallback((): void => {
    setZoomIndex((prev) => Math.min(WALL_PRINT_ZOOM_STEPS.length - 1, prev + 1));
  }, []);

  const handleDialogKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDialogElement>): void => {
      if ((e.target as HTMLElement | null)?.closest('select, input, [role="radiogroup"]')) {
        return;
      }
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
        resetViewport();
        return;
      }
      const delta = zoom > 1 ? PAN_DIRECTION_MAP[e.key] : undefined;
      if (delta) {
        e.preventDefault();
        const maxOffset = 380 * (zoom - 1);
        setPan((prev) => ({
          x: clampOffset(prev.x + delta[0], maxOffset),
          y: clampOffset(prev.y + delta[1], maxOffset),
        }));
      }
    },
    [zoom, handleZoomIn, handleZoomOut, resetViewport]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (zoom <= 1) {
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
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
      setPan({
        x: clampOffset(origin.originPanX + (e.clientX - origin.startX), maxOffset),
        y: clampOffset(origin.originPanY + (e.clientY - origin.startY), maxOffset),
      });
    },
    [zoom]
  );

  const handlePointerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    if (dragOriginRef.current?.pointerId === e.pointerId) {
      dragOriginRef.current = null;
      setIsDragging(false);
    }
  }, []);

  return {
    zoomIndex,
    zoom,
    pan,
    isDragging,
    resetViewport,
    handleZoomOut,
    handleZoomIn,
    handleDialogKeyDown,
    handlePointerDown,
    handlePointerMove,
    handlePointerEnd,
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
  const [preset, setPreset] = useState<ArchivalWallPrintPreset>('spacetime-tapestry');
  const [palette, setPalette] = useState<ArchivalWallPrintPalette>('parchment');
  const [size, setSize] = useState<ArchivalWallPrintSize>('48x30');
  const [focalPersonId, setFocalPersonId] = useState<string>(initialFocalPersonId ?? '');
  const [includePortraits, setIncludePortraits] = useState<boolean>(true);
  const [includeEvents, setIncludeEvents] = useState<boolean>(true);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [exportingPng, setExportingPng] = useState<boolean>(false);

  const viewport = useWallPrintViewport();
  const dialogRef = useDialogFocusTrap({ open, onClose, initialFocusRef: closeBtnRef });

  const [prevOpen, setPrevOpen] = useState(open);
  const [prevInitialFocalPersonId, setPrevInitialFocalPersonId] = useState(initialFocalPersonId);
  if (open !== prevOpen || initialFocalPersonId !== prevInitialFocalPersonId) {
    setPrevOpen(open);
    setPrevInitialFocalPersonId(initialFocalPersonId);
    if (open) {
      setExportStatus('');
      viewport.resetViewport();
      if (initialFocalPersonId) {
        setFocalPersonId(initialFocalPersonId);
      }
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

  const branchLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of branches) {
      map[b.id.toLowerCase()] = b.label;
    }
    return map;
  }, [branches]);

  const eligibleFocalOptions = useMemo(
    () =>
      bundle.people
        .filter((p) => !p.is_living && !REDACTED_NAME_RE.test(p.full_name.trim()))
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [bundle.people]
  );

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
    (ext: 'svg' | 'png'): string => {
      if (!printResult) {
        return `kinloom-wall-print.${ext}`;
      }
      const paletteSuffix =
        printResult.palette === activePresetMeta.defaultPalette ? '' : `-${printResult.palette}`;
      return `kinloom-${printResult.preset}${paletteSuffix}-${printResult.physicalSize}.${ext}`;
    },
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
    setExportStatus('Rendering high-resolution PNG…');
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
            onResetZoom={viewport.resetViewport}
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
