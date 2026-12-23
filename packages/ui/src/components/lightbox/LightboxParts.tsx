import type { MediaCallout } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  formatLightboxZoomPercent,
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  LIGHTBOX_PAN_KEY_STEP_PX,
  LIGHTBOX_QUADRANTS,
  type LightboxOpticalFilter,
  type LightboxPanOffset,
  type LightboxQuadrantSpec,
  type LightboxRotationDeg,
  measureContainedImageBounds,
  type OverlayBoundsPx,
  stepLightboxZoom,
} from '../../lib/lightboxModel.js';
import styles from '../ArchivalLightbox.module.css';
import { ArchivalImage } from '../atoms/ArchivalImage.js';

export interface ArchivalLightboxItem {
  readonly id: string;
  readonly url: string;
  readonly thumbUrl?: string | undefined;
  readonly alt: string;
  readonly caption: string;
  readonly meta?: string | undefined;
  readonly kind?: string | undefined;
  readonly kindLabel?: string | undefined;
  readonly dateLabel?: string | undefined;
  readonly provenance?: string | undefined;
  readonly citation?: string | undefined;
  readonly downloadUrl?: string | undefined;
  readonly transcription?: string | undefined;
  readonly translation?: string | undefined;
  readonly callouts?: readonly MediaCallout[] | undefined;
  readonly zoomable?: boolean | undefined;
  readonly renderStage?: (() => React.ReactNode) | undefined;
  readonly footerAction?: React.ReactNode | undefined;
}

export function hasHandwritingReading(item: ArchivalLightboxItem | null | undefined): boolean {
  if (!item) {
    return false;
  }
  return Boolean(
    item.transcription?.trim() ||
      item.translation?.trim() ||
      (item.callouts !== undefined && item.callouts.length > 0)
  );
}

const PRESERVED_CAPTION_ABBREV =
  /\b(?:ca|n\.d|in|cm|mm|ft|U\.S|D\.C|Jr|Sr|Dr|St|p|pp|fol|no|vol|ed|rev|obv)\.$/;
const BANNED_ALT_LEAD_IN = /^(?:this\s+is\s+(?:an?\s+)?)?(?:image|photo|picture)\s+of\s+/i;

export function formatTombstoneCaption(raw: string): string {
  let text = raw
    .trim()
    .replace(/(\d)\s*[xX]\s*(\d)/g, '$1 × $2')
    .replace(/(\d)[“”]/g, '$1″')
    .replace(/(\d)[‘’]/g, '$1′');
  if (text.endsWith('.') && !PRESERVED_CAPTION_ABBREV.test(text) && !/\.\s+[A-Z]/.test(text.slice(0, -1))) {
    text = text.slice(0, -1);
  }
  return text;
}

export function sanitizeArchivalAltText(rawAlt: string, visibleCaption: string): string {
  const trimmed = rawAlt.trim();
  if (!trimmed) {
    return '';
  }
  const normalizedCaption = visibleCaption.trim().replace(/\.$/, '').toLowerCase();
  const normalizedAlt = trimmed.replace(/\.$/, '').toLowerCase();
  if (normalizedCaption && normalizedAlt === normalizedCaption) {
    return '';
  }
  let cleaned = trimmed.replace(BANNED_ALT_LEAD_IN, '').trim();
  if (!cleaned) {
    return '';
  }
  if (cleaned.length > 6 && cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned)) {
    cleaned = cleaned.charAt(0) + cleaned.slice(1).toLowerCase();
  } else {
    cleaned = cleaned.charAt(0) + cleaned.slice(1);
  }
  return cleaned;
}

export function resolveLightboxTextMeta(item: ArchivalLightboxItem): {
  headerTitle: string;
  distinctFooterCaption: string;
  imageAlt: string;
  footerMetaLine: string;
} {
  const headerTitle = formatTombstoneCaption(item.caption || item.alt);
  const distinctFooterCaption =
    item.caption.trim() && item.alt.trim() && item.alt.trim() !== headerTitle ? item.alt.trim() : '';
  const imageAlt = sanitizeArchivalAltText(item.alt, headerTitle);
  const metaParts: string[] = [];
  if (item.dateLabel) {
    metaParts.push(`Date: ${item.dateLabel}`);
  }
  if (item.provenance) {
    metaParts.push(item.provenance);
  } else if (item.meta) {
    metaParts.push(formatTombstoneCaption(item.meta));
  }
  const footerMetaLine = metaParts.join(' · ');
  return { headerTitle, distinctFooterCaption, imageAlt, footerMetaLine };
}

const PAN_KEY_DELTAS: Record<string, LightboxPanOffset> = {
  ArrowLeft: { x: LIGHTBOX_PAN_KEY_STEP_PX, y: 0 },
  ArrowRight: { x: -LIGHTBOX_PAN_KEY_STEP_PX, y: 0 },
  ArrowUp: { x: 0, y: LIGHTBOX_PAN_KEY_STEP_PX },
  ArrowDown: { x: 0, y: -LIGHTBOX_PAN_KEY_STEP_PX },
};

const QUADRANT_BY_KEY = new Map<string, LightboxQuadrantSpec>(LIGHTBOX_QUADRANTS.map((q) => [q.key, q]));

export function dispatchLightboxKeyDown(params: {
  event: React.KeyboardEvent<HTMLDialogElement>;
  dialog: HTMLDialogElement | null;
  zoom: number;
  isZoomable: boolean;
  singleKeyShortcutsEnabled?: boolean;
  onClose: () => void;
  applyZoom: (nextZoom: number) => void;
  applyPan: (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => void;
  onResetAll: () => void;
  onRotate: () => void;
  onToggleDrawer: () => void;
  onToggleQuiet: () => void;
  onToggleRuler: () => void;
  onSelectQuadrant: (q: LightboxQuadrantSpec) => void;
  handlePrev: () => void;
  handleNext: () => void;
}): void {
  const {
    event,
    dialog,
    zoom,
    isZoomable,
    singleKeyShortcutsEnabled = true,
    onClose,
    applyZoom,
    applyPan,
    onResetAll,
    onRotate,
    onToggleDrawer,
    onToggleQuiet,
    onToggleRuler,
    onSelectQuadrant,
    handlePrev,
    handleNext,
  } = params;

  if (event.metaKey || event.ctrlKey || event.altKey) {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
  ) {
    return;
  }

  if (event.key === 'Escape') {
    if (isZoomable && zoom > LIGHTBOX_MIN_ZOOM) {
      event.preventDefault();
      applyZoom(LIGHTBOX_MIN_ZOOM);
      return;
    }
    if (dialog && typeof dialog.showModal !== 'function') {
      event.preventDefault();
      onClose();
    }
    return;
  }

  if (singleKeyShortcutsEnabled) {
    if (event.key === '[') {
      event.preventDefault();
      handlePrev();
      return;
    }
    if (event.key === ']') {
      event.preventDefault();
      handleNext();
      return;
    }
    if (event.key === 'i' || event.key === 'I') {
      event.preventDefault();
      onToggleDrawer();
      return;
    }
    if (event.key === 'l' || event.key === 'L') {
      event.preventDefault();
      onToggleQuiet();
      return;
    }
  }

  if (isZoomable) {
    if (singleKeyShortcutsEnabled) {
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        applyZoom(stepLightboxZoom(zoom, 'in'));
        return;
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        applyZoom(stepLightboxZoom(zoom, 'out'));
        return;
      }
      if (event.key === '0') {
        event.preventDefault();
        onResetAll();
        return;
      }
      if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        onRotate();
        return;
      }
      if (event.key === 'g' || event.key === 'G') {
        event.preventDefault();
        onToggleRuler();
        return;
      }
    }
    if (zoom > LIGHTBOX_MIN_ZOOM) {
      if (singleKeyShortcutsEnabled) {
        const quad = QUADRANT_BY_KEY.get(event.key);
        if (quad) {
          event.preventDefault();
          onSelectQuadrant(quad);
          return;
        }
      }
      const delta = PAN_KEY_DELTAS[event.key];
      if (delta) {
        event.preventDefault();
        applyPan((prev) => ({ x: prev.x + delta.x, y: prev.y + delta.y }));
      }
      return;
    }
  }

  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    handlePrev();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    handleNext();
  }
}

export const LightboxHeader: React.FC<{
  readonly headingId: string;
  readonly headerTitle: string;
  readonly kindLabel?: string | undefined;
  readonly activeIndex: number;
  readonly totalItems: number;
  readonly isZoomable: boolean;
  readonly zoom: number;
  readonly isDefaultView: boolean;
  readonly drawerOpen: boolean;
  readonly quietMode: boolean;
  readonly shareControl?: React.ReactNode | undefined;
  readonly headerExtra?: React.ReactNode | undefined;
  readonly closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
  readonly onToggleDrawer: () => void;
  readonly onToggleQuiet: () => void;
  readonly onClose: () => void;
}> = ({
  headingId,
  headerTitle,
  kindLabel,
  activeIndex,
  totalItems,
  isZoomable,
  zoom,
  isDefaultView,
  drawerOpen,
  quietMode,
  shareControl,
  headerExtra,
  closeButtonRef,
  onZoomOut,
  onZoomIn,
  onReset,
  onToggleDrawer,
  onToggleQuiet,
  onClose,
}) => {
  const canZoomOut = zoom > LIGHTBOX_MIN_ZOOM;
  const canZoomIn = zoom < LIGHTBOX_MAX_ZOOM;

  return (
    <header className={cx(styles, 'archival-lightbox-header')}>
      <div className={cx(styles, 'archival-lightbox-heading-group')}>
        {kindLabel && <span className={cx(styles, 'archival-lightbox-kind-pill')}>{kindLabel}</span>}
        <h2 id={headingId} className={cx(styles, 'archival-lightbox-title')}>
          {headerTitle}
        </h2>
        {totalItems > 1 && (
          <span className={cx(styles, 'archival-lightbox-counter')}>
            {activeIndex + 1} / {totalItems}
          </span>
        )}
      </div>

      <div className={cx(styles, 'archival-lightbox-toolbar')}>
        {isZoomable && (
          <>
            <button
              type="button"
              className={cx(styles, 'archival-lightbox-btn')}
              aria-label="Zoom out"
              aria-disabled={!canZoomOut}
              onClick={() => {
                if (canZoomOut) {
                  onZoomOut();
                }
              }}
            >
              −
            </button>
            <span className={cx(styles, 'archival-lightbox-zoom-readout')}>
              {formatLightboxZoomPercent(zoom)}
            </span>
            <button
              type="button"
              className={cx(styles, 'archival-lightbox-btn')}
              aria-label="Zoom in"
              aria-disabled={!canZoomIn}
              onClick={() => {
                if (canZoomIn) {
                  onZoomIn();
                }
              }}
            >
              +
            </button>
            <button
              type="button"
              className={cx(styles, 'archival-lightbox-btn archival-lightbox-btn-reset')}
              data-zoomed={isDefaultView ? undefined : 'true'}
              aria-disabled={isDefaultView}
              onClick={() => {
                if (!isDefaultView) {
                  onReset();
                }
              }}
            >
              Reset
            </button>
          </>
        )}
        <button
          type="button"
          className={cx(
            styles,
            drawerOpen
              ? 'archival-lightbox-btn archival-lightbox-btn-active archival-lightbox-btn-details'
              : 'archival-lightbox-btn archival-lightbox-btn-details'
          )}
          aria-pressed={drawerOpen}
          aria-label={buildAccessibleName('Details', 'toggle archival details')}
          onClick={onToggleDrawer}
        >
          Details
        </button>
        <button
          type="button"
          className={cx(
            styles,
            quietMode
              ? 'archival-lightbox-btn archival-lightbox-btn-active archival-lightbox-btn-quiet'
              : 'archival-lightbox-btn archival-lightbox-btn-quiet'
          )}
          aria-pressed={quietMode}
          aria-label={
            quietMode
              ? buildAccessibleName('Chrome', 'show controls')
              : buildAccessibleName('Quiet', 'lights out')
          }
          onClick={onToggleQuiet}
        >
          {quietMode ? 'Chrome' : 'Quiet'}
        </button>
        {shareControl}
        {headerExtra}
        <button
          ref={closeButtonRef}
          type="button"
          className={cx(styles, 'archival-lightbox-btn archival-lightbox-btn-close')}
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </header>
  );
};

function getStageClassName(isPanning: boolean, zoom: number, isZoomable: boolean): string {
  if (!isZoomable) {
    return 'archival-lightbox-stage archival-lightbox-stage-media';
  }
  if (isPanning) {
    return 'archival-lightbox-stage archival-lightbox-stage-panning';
  }
  if (zoom > LIGHTBOX_MIN_ZOOM) {
    return 'archival-lightbox-stage archival-lightbox-stage-pannable';
  }
  return 'archival-lightbox-stage';
}

function getOpticalFilterCss(filter: LightboxOpticalFilter): string | undefined {
  if (filter === 'invert') {
    return 'invert(1) contrast(1.12)';
  }
  if (filter === 'pencil') {
    return 'grayscale(1) contrast(1.45) brightness(1.06)';
  }
  return undefined;
}

const RULER_MIN_PCT = 8;
const RULER_MAX_PCT = 92;
const RULER_STEP_PCT = 3;

const LightboxRuler: React.FC<{
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly rulerPct: number;
  readonly onRulerDragPct: (nextPct: number, announce?: boolean) => void;
}> = ({ stageRef, rulerPct, onRulerDragPct }) => {
  const stepRuler = (delta: number): void => {
    const nextPct = Math.max(RULER_MIN_PCT, Math.min(RULER_MAX_PCT, rulerPct + delta));
    onRulerDragPct(nextPct, true);
  };

  const handleRulerPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      return;
    }
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (!stageRect || stageRect.height <= 0) {
      return;
    }
    const pct = Math.max(
      RULER_MIN_PCT,
      Math.min(RULER_MAX_PCT, ((event.clientY - stageRect.top) / stageRect.height) * 100)
    );
    onRulerDragPct(Math.round(pct), false);
  };

  const handleRulerPointerRelease = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // Ignore release errors when the pointer is no longer captured.
    }
  };

  const stopNudgePointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
  };

  return (
    <div
      className={cx(styles, 'archival-lightbox-ruler')}
      style={{ top: `${rulerPct}%` }}
      role="group"
      aria-label="Census reading ruler"
    >
      <div
        className={cx(styles, 'archival-lightbox-ruler-slider')}
        role="slider"
        tabIndex={0}
        aria-label="Census reading ruler position"
        aria-valuemin={RULER_MIN_PCT}
        aria-valuemax={RULER_MAX_PCT}
        aria-valuenow={rulerPct}
        onPointerDown={(event) => {
          event.stopPropagation();
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            // Synthetic or untracked pointers throw NotFoundError under strict Pointer Events.
          }
        }}
        onPointerMove={handleRulerPointerMove}
        onPointerUp={handleRulerPointerRelease}
        onPointerCancel={handleRulerPointerRelease}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            stepRuler(-RULER_STEP_PCT);
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            stepRuler(RULER_STEP_PCT);
          }
        }}
      >
        <span className={cx(styles, 'archival-lightbox-ruler-handle')}>Reading Ruler</span>
      </div>
      <div className={cx(styles, 'archival-lightbox-ruler-controls')}>
        <button
          type="button"
          className={cx(styles, 'archival-lightbox-ruler-btn')}
          aria-label="Move ruler up"
          title="Move ruler up"
          disabled={rulerPct <= RULER_MIN_PCT}
          onPointerDown={stopNudgePointerDown}
          onClick={(event) => {
            event.stopPropagation();
            stepRuler(-RULER_STEP_PCT);
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M12 6L6 13H18L12 6Z" />
          </svg>
        </button>
        <button
          type="button"
          className={cx(styles, 'archival-lightbox-ruler-btn')}
          aria-label="Move ruler down"
          title="Move ruler down"
          disabled={rulerPct >= RULER_MAX_PCT}
          onPointerDown={stopNudgePointerDown}
          onClick={(event) => {
            event.stopPropagation();
            stepRuler(RULER_STEP_PCT);
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M12 18L6 11H18L12 18Z" />
          </svg>
        </button>
      </div>
    </div>
  );
};

const LightboxCalloutOverlay: React.FC<{
  readonly callout: MediaCallout;
  readonly mediaId: string;
}> = ({ callout, mediaId }) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [imageBounds, setImageBounds] = useState<OverlayBoundsPx | null>(null);

  useEffect(() => {
    const layer = layerRef.current;
    const wrapper = layer?.parentElement ?? null;
    if (!wrapper) {
      return undefined;
    }

    const syncBounds = (): void => {
      const img = wrapper.querySelector<HTMLImageElement>('img');
      if (!img) {
        setImageBounds(null);
        return;
      }
      const next = measureContainedImageBounds(wrapper, img);
      setImageBounds((prev) => {
        if (
          prev &&
          next &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    };

    syncBounds();
    const img = wrapper.querySelector<HTMLImageElement>('img');
    img?.addEventListener('load', syncBounds);
    window.addEventListener('resize', syncBounds);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncBounds);
      observer.observe(wrapper);
      if (img) {
        observer.observe(img);
      }
    }

    return () => {
      img?.removeEventListener('load', syncBounds);
      window.removeEventListener('resize', syncBounds);
      observer?.disconnect();
    };
  }, [mediaId]);

  const [x, y, width, height] = callout.bbox;
  const layerStyle: React.CSSProperties | undefined = imageBounds
    ? {
        left: `${imageBounds.left}px`,
        top: `${imageBounds.top}px`,
        width: `${imageBounds.width}px`,
        height: `${imageBounds.height}px`,
      }
    : undefined;

  return (
    <div
      ref={layerRef}
      className={cx(styles, 'archival-lightbox-callout-layer')}
      style={layerStyle}
      aria-hidden="true"
    >
      <div
        className={cx(styles, 'archival-lightbox-callout-frame')}
        data-testid="lightbox-callout-highlight"
        style={{
          left: `${x * 100}%`,
          top: `${y * 100}%`,
          width: `${width * 100}%`,
          height: `${height * 100}%`,
        }}
      />
    </div>
  );
};

const LightboxStageMedia: React.FC<{
  readonly activeItem: ArchivalLightboxItem;
  readonly headerTitle: string;
  readonly imageAlt: string;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
  readonly rotation: LightboxRotationDeg;
  readonly filterCss: string | undefined;
  readonly isPanning: boolean;
  readonly activeCallout?: MediaCallout | null | undefined;
  readonly stageOverlay?: React.ReactNode | undefined;
}> = ({
  activeItem,
  headerTitle,
  imageAlt,
  zoom,
  pan,
  rotation,
  filterCss,
  isPanning,
  activeCallout,
  stageOverlay,
}) => {
  if (activeItem.renderStage) {
    return <div className={cx(styles, 'archival-lightbox-custom-stage')}>{activeItem.renderStage()}</div>;
  }
  const transformCss = `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`;
  const imgClass = cx(
    styles,
    isPanning ? 'archival-lightbox-image archival-lightbox-image-panning' : 'archival-lightbox-image'
  );
  if (stageOverlay || activeCallout) {
    const wrapClass = cx(
      styles,
      isPanning
        ? 'archival-lightbox-image-wrap archival-lightbox-image-panning'
        : 'archival-lightbox-image-wrap'
    );
    return (
      <div className={wrapClass} data-lightbox-media-frame="true" style={{ transform: transformCss }}>
        <ArchivalImage
          src={activeItem.url}
          alt={imageAlt}
          loading="eager"
          allowOverflow
          hideLoadingGlyph
          draggable={false}
          fallbackCaption={headerTitle}
          frameClassName={cx(styles, 'archival-lightbox-image-frame')}
          className={imgClass}
          style={{ filter: filterCss }}
        />
        {activeCallout && <LightboxCalloutOverlay callout={activeCallout} mediaId={activeItem.id} />}
        {stageOverlay}
      </div>
    );
  }
  return (
    <ArchivalImage
      src={activeItem.url}
      alt={imageAlt}
      loading="eager"
      allowOverflow
      hideLoadingGlyph
      draggable={false}
      fallbackCaption={headerTitle}
      className={imgClass}
      style={{ transform: transformCss, filter: filterCss }}
    />
  );
};

export const LightboxStage: React.FC<{
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly activeItem: ArchivalLightboxItem;
  readonly headerTitle: string;
  readonly imageAlt: string;
  readonly hasMultipleItems: boolean;
  readonly isZoomable: boolean;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
  readonly rotation: LightboxRotationDeg;
  readonly opticalFilter: LightboxOpticalFilter;
  readonly rulerOn: boolean;
  readonly rulerPct: number;
  readonly isPanning: boolean;
  readonly activeCallout?: MediaCallout | null | undefined;
  readonly onWheelZoom: (direction: 'in' | 'out') => void;
  readonly onPointerDown?: ((event: React.PointerEvent<HTMLDivElement>) => void) | undefined;
  readonly onPointerMove?: ((event: React.PointerEvent<HTMLDivElement>) => void) | undefined;
  readonly onPointerEnd?: ((event: React.PointerEvent<HTMLDivElement>) => void) | undefined;
  readonly stageOverlay?: React.ReactNode | undefined;
  readonly onRulerDragPct: (nextPct: number, announce?: boolean) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}> = ({
  stageRef,
  activeItem,
  headerTitle,
  imageAlt,
  hasMultipleItems,
  isZoomable,
  zoom,
  pan,
  rotation,
  opticalFilter,
  rulerOn,
  rulerPct,
  isPanning,
  activeCallout,
  onWheelZoom,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  stageOverlay,
  onRulerDragPct,
  onPrev,
  onNext,
}) => {
  const filterCss = getOpticalFilterCss(opticalFilter);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !isZoomable) {
      return undefined;
    }
    // Consume touchmove on zoomable stages so Chromium does not start an invisible
    // compositor fling whose TapSuppressionController swallows immediate header taps.
    const handleTouchMove = (event: TouchEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('button, a, input, video, audio, iframe')) {
        return;
      }
      if (event.cancelable) {
        event.preventDefault();
      }
    };
    stage.addEventListener('touchmove', handleTouchMove, { passive: false });
    return (): void => {
      stage.removeEventListener('touchmove', handleTouchMove);
    };
  }, [stageRef, isZoomable]);

  return (
    <div
      ref={stageRef}
      className={cx(styles, getStageClassName(isPanning, zoom, isZoomable))}
      onWheel={(event) => {
        if (!isZoomable) {
          return;
        }
        event.preventDefault();
        onWheelZoom(event.deltaY < 0 ? 'in' : 'out');
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      {hasMultipleItems && (
        <button
          type="button"
          className={cx(styles, 'archival-lightbox-nav archival-lightbox-nav-prev')}
          aria-label="Previous photo"
          onClick={onPrev}
        >
          ←
        </button>
      )}

      <LightboxStageMedia
        activeItem={activeItem}
        headerTitle={headerTitle}
        imageAlt={imageAlt}
        zoom={zoom}
        pan={pan}
        rotation={rotation}
        filterCss={filterCss}
        isPanning={isPanning}
        activeCallout={activeCallout}
        stageOverlay={stageOverlay}
      />

      {isZoomable && rulerOn && (
        <LightboxRuler stageRef={stageRef} rulerPct={rulerPct} onRulerDragPct={onRulerDragPct} />
      )}

      {hasMultipleItems && (
        <button
          type="button"
          className={cx(styles, 'archival-lightbox-nav archival-lightbox-nav-next')}
          aria-label="Next photo"
          onClick={onNext}
        >
          →
        </button>
      )}
    </div>
  );
};

export const LightboxFooter: React.FC<{
  readonly items: readonly ArchivalLightboxItem[];
  readonly activeIndex: number;
  readonly distinctFooterCaption: string;
  readonly footerMetaLine: string;
  readonly footerAction?: React.ReactNode | undefined;
  readonly thumbnailsAriaLabel: string;
  readonly onChangeIndex: (nextIndex: number) => void;
}> = ({
  items,
  activeIndex,
  distinctFooterCaption,
  footerMetaLine,
  footerAction,
  thumbnailsAriaLabel,
  onChangeIndex,
}) => {
  const navRef = useRef<HTMLElement | null>(null);
  const thumbRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (items.length <= 1) {
      return;
    }
    const nav = navRef.current;
    const activeThumb = thumbRefs.current.get(activeIndex);
    if (!nav || !activeThumb) {
      return;
    }
    // Clear stale focus ring from previously focused non-active thumbnail when navigating via swipe/keyboard.
    const focused = typeof document !== 'undefined' ? document.activeElement : null;
    if (focused instanceof HTMLElement && focused !== activeThumb && nav.contains(focused)) {
      focused.blur();
    }
    if (nav.scrollWidth <= nav.clientWidth) {
      return;
    }
    const navRect = nav.getBoundingClientRect();
    const thumbRect = activeThumb.getBoundingClientRect();
    const hasLayoutRects = thumbRect.width > 0 && navRect.width > 0;
    const thumbLeftInContent = hasLayoutRects
      ? thumbRect.left - navRect.left + nav.scrollLeft
      : activeThumb.offsetLeft;
    const thumbWidth = hasLayoutRects ? thumbRect.width : activeThumb.offsetWidth;
    const maxScrollLeft = Math.max(0, nav.scrollWidth - nav.clientWidth);
    const targetLeft = Math.max(
      0,
      Math.min(Math.round(thumbLeftInContent - (nav.clientWidth - thumbWidth) / 2), maxScrollLeft)
    );
    if (Math.abs(nav.scrollLeft - targetLeft) <= 2) {
      return;
    }
    // Sync filmstrip scroll immediately with the active slide so rapid touch taps
    // after a swipe are never swallowed by a lingering compositor smooth-scroll animation.
    nav.scrollLeft = targetLeft;
  }, [activeIndex, items.length]);

  if (!distinctFooterCaption && !footerMetaLine && !footerAction && items.length <= 1) {
    return null;
  }
  return (
    <footer className={cx(styles, 'archival-lightbox-footer')}>
      {(distinctFooterCaption || footerMetaLine || footerAction) && (
        <div className={cx(styles, 'archival-lightbox-caption-row')}>
          <div className={cx(styles, 'archival-lightbox-caption-stack')}>
            {distinctFooterCaption && (
              <p className={cx(styles, 'archival-lightbox-caption')}>{distinctFooterCaption}</p>
            )}
            {footerMetaLine && <p className={cx(styles, 'archival-lightbox-meta')}>{footerMetaLine}</p>}
          </div>
          {footerAction && (
            <div className={cx(styles, 'archival-lightbox-footer-action')}>{footerAction}</div>
          )}
        </div>
      )}
      {items.length > 1 && (
        <nav ref={navRef} className={cx(styles, 'archival-lightbox-thumbs')} aria-label={thumbnailsAriaLabel}>
          {items.map((item, idx) => (
            <button
              key={item.id}
              ref={(el) => {
                if (el) {
                  thumbRefs.current.set(idx, el);
                } else {
                  thumbRefs.current.delete(idx);
                }
              }}
              type="button"
              aria-label={`View photo ${idx + 1}: ${formatTombstoneCaption(item.caption || item.alt)}`}
              aria-current={idx === activeIndex ? 'true' : undefined}
              className={cx(styles, 'archival-lightbox-thumb-btn')}
              onClick={() => {
                onChangeIndex(idx);
              }}
            >
              <ArchivalImage
                src={item.thumbUrl ?? item.url}
                alt=""
                frameClassName={cx(styles, 'archival-lightbox-thumb-img')}
                className={cx(styles, 'archival-lightbox-thumb-img')}
                loading="lazy"
                fallbackCompact
              />
            </button>
          ))}
        </nav>
      )}
    </footer>
  );
};
