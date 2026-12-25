import type { ArchiveBundle, BranchConfig } from '@kinloom/core';
import { getArchivalWallPrintPresetMeta, preparePrintArchive, renderArchivalWallPrint } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type SetURLSearchParams, useInRouterContext, useLocation, useSearchParams } from 'react-router-dom';
import { useOptionalArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalArchiveUiState } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { buildWallPrintDeepLinkPath } from '../lib/wallPrintUrlSync.js';
import overlayStyles from '../styles/Overlays.module.css';
import styles from './ArchivalWallPrintModal.module.css';
import type { CanvasPanDirection } from './CanvasPanControls.js';
import { ShareInviteModal } from './ShareInviteModal.js';
import { useWallPrintConfigState } from './wallPrint/useWallPrintConfigState.js';
import { useWallPrintExportActions } from './wallPrint/useWallPrintExportActions.js';
import { WallPrintFooter } from './wallPrint/WallPrintFooter.js';
import { WallPrintSidebar } from './wallPrint/WallPrintSidebar.js';
import { WALL_PRINT_ZOOM_STEPS, WallPrintStage } from './wallPrint/WallPrintStage.js';
import {
  preloadWallPrintFonts,
  REDACTED_NAME_RE,
  resolveArchivalAssetUrl,
  useWallPrintMediaInlining,
} from './wallPrint/wallPrintExport.js';

export { resolveArchivalAssetUrl };

export interface ArchivalWallPrintModalProps {
  readonly open: boolean;
  readonly bundle: ArchiveBundle;
  readonly familyName?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly branches?: readonly BranchConfig[] | undefined;
  readonly initialFocalPersonId?: string | null | undefined;
  readonly shareIsLiving?: boolean | undefined;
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
  const [zoomIndex, setZoomIndex] = useState<number>(0);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const zoom = WALL_PRINT_ZOOM_STEPS[zoomIndex] ?? 1;

  const resetViewport = useCallback((): void => {
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleResetZoom = useCallback((): void => {
    resetViewport();
    onResetAnnounce?.();
  }, [resetViewport, onResetAnnounce]);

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

interface ArchivalWallPrintModalInnerProps extends ArchivalWallPrintModalProps {
  readonly searchParams?: URLSearchParams | undefined;
  readonly setSearchParams?: SetURLSearchParams | undefined;
  readonly pathname?: string | undefined;
}

const ArchivalWallPrintModalInner: React.FC<ArchivalWallPrintModalInnerProps> = ({
  open,
  bundle,
  familyName,
  baseUrl,
  branches = EMPTY_BRANCHES,
  initialFocalPersonId = null,
  shareIsLiving = false,
  searchParams,
  setSearchParams,
  pathname,
  onClose,
}) => {
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const archiveData = useOptionalArchiveData();
  const [shareLinkOpen, setShareLinkOpen] = useState<boolean>(false);

  const singleKeyShortcutsEnabled = useOptionalArchiveUiState()?.singleKeyShortcutsEnabled ?? true;

  const eligibleFocalOptions = useMemo(
    () =>
      bundle.people
        .filter((p) => !p.is_living && !REDACTED_NAME_RE.test(p.full_name.trim()))
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [bundle.people]
  );

  const eligibleFocalIds = useMemo(
    () => new Set(eligibleFocalOptions.map((person) => person.id)),
    [eligibleFocalOptions]
  );

  const branchLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of branches) {
      map[b.id.toLowerCase()] = b.label;
    }
    return map;
  }, [branches]);

  const setExportStatusRef = useRef<((status: string) => void) | null>(null);
  const announceViewportReset = useCallback((): void => {
    setExportStatusRef.current?.('Preview zoom and pan reset.');
  }, []);

  const clearFeedback = useCallback((): void => {
    setExportStatusRef.current?.('');
    setShareLinkOpen(false);
  }, []);

  const viewport = useWallPrintViewport(announceViewportReset, singleKeyShortcutsEnabled);
  const dialogRef = useDialogFocusTrap({ open, onClose, initialFocusRef: closeBtnRef });

  const {
    config,
    selectPreset,
    selectPalette,
    selectSize,
    selectFocalPerson,
    togglePortraits,
    toggleEvents,
  } = useWallPrintConfigState({
    open,
    eligibleFocalIds,
    initialFocalPersonId,
    searchParams,
    setSearchParams,
    onResetFeedback: clearFeedback,
    onResetViewport: viewport.resetViewport,
  });

  const { preset, palette, size, focalPersonId, includePortraits, includeEvents } = config;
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

  const exports = useWallPrintExportActions({ printResult, activePresetMeta, familyName });
  useEffect(() => {
    setExportStatusRef.current = exports.setExportStatus;
  }, [exports.setExportStatus]);

  const handleOpenShareStudioLink = useCallback((): void => {
    setShareLinkOpen(true);
  }, []);

  const shareTargetPath = useMemo(() => {
    const resolvedPathname = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/tree');
    const resolvedSearch =
      searchParams !== undefined
        ? searchParams.toString()
        : typeof window !== 'undefined'
          ? window.location.search
          : '';
    return buildWallPrintDeepLinkPath(resolvedPathname, resolvedSearch, config);
  }, [pathname, searchParams, config]);

  if (!open || !printResult) {
    return null;
  }

  return (
    <>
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
              onSelectPreset={selectPreset}
              onSelectPalette={selectPalette}
              onSelectSize={selectSize}
              onSelectFocalPerson={selectFocalPerson}
              onTogglePortraits={togglePortraits}
              onToggleEvents={toggleEvents}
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
            exportStatus={exports.exportStatus}
            inliningMedia={inliningMedia}
            exportingPng={exports.exportingPng}
            sharingPng={exports.sharingPng}
            printResult={printResult}
            onSharePosterImage={exports.handleSharePosterImage}
            onShareStudioLink={archiveData ? handleOpenShareStudioLink : undefined}
            onDownloadSvg={exports.handleDownloadSvg}
            onDownloadPng={exports.handleDownloadPng}
            onPrintPdf={exports.handlePrintPdf}
          />
        </div>
      </dialog>

      {archiveData && (
        <ShareInviteModal
          open={shareLinkOpen}
          onClose={() => {
            setShareLinkOpen(false);
          }}
          mode="page"
          shareKind="print"
          targetPath={shareTargetPath}
          pageTitle={shareIsLiving ? undefined : activePresetMeta.title}
          isLiving={shareIsLiving}
          portalToBody={true}
        />
      )}
    </>
  );
};

const ArchivalWallPrintModalWithRouter: React.FC<ArchivalWallPrintModalProps> = (props) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  return (
    <ArchivalWallPrintModalInner
      {...props}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
      pathname={location.pathname}
    />
  );
};

export const ArchivalWallPrintModal: React.FC<ArchivalWallPrintModalProps> = (props) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <ArchivalWallPrintModalWithRouter {...props} />;
  }
  return <ArchivalWallPrintModalInner {...props} />;
};
