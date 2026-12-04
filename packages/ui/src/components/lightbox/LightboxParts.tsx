import type React from 'react';
import { cx } from '../../lib/cx.js';
import {
  formatLightboxZoomPercent,
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  LIGHTBOX_PAN_KEY_STEP_PX,
  type LightboxPanOffset,
  stepLightboxZoom,
} from '../../lib/lightboxModel.js';
import styles from '../ArchivalLightbox.module.css';
import { ArchivalImage } from '../Atoms.js';

export interface ArchivalLightboxItem {
  readonly id: string;
  readonly url: string;
  readonly alt: string;
  readonly caption: string;
  readonly meta?: string;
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
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return cleaned;
}

export function resolveLightboxTextMeta(item: ArchivalLightboxItem): {
  headerTitle: string;
  distinctFooterCaption: string;
  imageAlt: string;
} {
  const headerTitle = formatTombstoneCaption(item.caption || item.alt);
  const distinctFooterCaption =
    item.caption.trim() && item.alt.trim() && item.alt.trim() !== headerTitle ? item.alt.trim() : '';
  const imageAlt = sanitizeArchivalAltText(item.alt, headerTitle);
  return { headerTitle, distinctFooterCaption, imageAlt };
}

const PAN_KEY_DELTAS: Record<string, LightboxPanOffset> = {
  ArrowLeft: { x: LIGHTBOX_PAN_KEY_STEP_PX, y: 0 },
  ArrowRight: { x: -LIGHTBOX_PAN_KEY_STEP_PX, y: 0 },
  ArrowUp: { x: 0, y: LIGHTBOX_PAN_KEY_STEP_PX },
  ArrowDown: { x: 0, y: -LIGHTBOX_PAN_KEY_STEP_PX },
};

export function dispatchLightboxKeyDown(params: {
  event: React.KeyboardEvent<HTMLDialogElement>;
  dialog: HTMLDialogElement | null;
  zoom: number;
  onClose: () => void;
  applyZoom: (nextZoom: number) => void;
  applyPan: (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => void;
  handlePrev: () => void;
  handleNext: () => void;
}): void {
  const { event, dialog, zoom, onClose, applyZoom, applyPan, handlePrev, handleNext } = params;
  if (event.key === 'Escape') {
    if (dialog && typeof dialog.showModal !== 'function') {
      event.preventDefault();
      onClose();
    }
    return;
  }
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
    applyZoom(LIGHTBOX_MIN_ZOOM);
    return;
  }
  if (zoom > LIGHTBOX_MIN_ZOOM) {
    const delta = PAN_KEY_DELTAS[event.key];
    if (delta) {
      event.preventDefault();
      applyPan((prev) => ({ x: prev.x + delta.x, y: prev.y + delta.y }));
    }
    return;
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
  readonly activeIndex: number;
  readonly totalItems: number;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
  readonly closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}> = ({
  headingId,
  headerTitle,
  activeIndex,
  totalItems,
  zoom,
  pan,
  closeButtonRef,
  onZoomOut,
  onZoomIn,
  onReset,
  onClose,
}) => (
  <header className={cx(styles, 'archival-lightbox-header')}>
    <div className={cx(styles, 'archival-lightbox-heading-group')}>
      <h1 id={headingId} className={cx(styles, 'archival-lightbox-title')}>
        {headerTitle}
      </h1>
      {totalItems > 1 && (
        <span className={cx(styles, 'archival-lightbox-counter')}>
          {activeIndex + 1} / {totalItems}
        </span>
      )}
    </div>

    <div className={cx(styles, 'archival-lightbox-toolbar')}>
      <button
        type="button"
        className={cx(styles, 'archival-lightbox-btn')}
        aria-label="Zoom out"
        disabled={zoom <= LIGHTBOX_MIN_ZOOM}
        onClick={onZoomOut}
      >
        −
      </button>
      <span className={cx(styles, 'archival-lightbox-zoom-readout')} aria-live="polite">
        {formatLightboxZoomPercent(zoom)}
      </span>
      <button
        type="button"
        className={cx(styles, 'archival-lightbox-btn')}
        aria-label="Zoom in"
        disabled={zoom >= LIGHTBOX_MAX_ZOOM}
        onClick={onZoomIn}
      >
        +
      </button>
      <button
        type="button"
        className={cx(styles, 'archival-lightbox-btn')}
        disabled={zoom === LIGHTBOX_MIN_ZOOM && pan.x === 0 && pan.y === 0}
        onClick={onReset}
      >
        Reset
      </button>
      <button
        ref={closeButtonRef}
        type="button"
        className={cx(styles, 'archival-lightbox-btn')}
        onClick={onClose}
      >
        Close
      </button>
    </div>
  </header>
);

function getStageClassName(isPanning: boolean, zoom: number): string {
  if (isPanning) {
    return 'archival-lightbox-stage archival-lightbox-stage-panning';
  }
  if (zoom > LIGHTBOX_MIN_ZOOM) {
    return 'archival-lightbox-stage archival-lightbox-stage-pannable';
  }
  return 'archival-lightbox-stage';
}

export const LightboxStage: React.FC<{
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly activeItem: ArchivalLightboxItem;
  readonly headerTitle: string;
  readonly imageAlt: string;
  readonly hasMultipleItems: boolean;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
  readonly isPanning: boolean;
  readonly onWheelZoom: (direction: 'in' | 'out') => void;
  readonly onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerEnd: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}> = ({
  stageRef,
  activeItem,
  headerTitle,
  imageAlt,
  hasMultipleItems,
  zoom,
  pan,
  isPanning,
  onWheelZoom,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onPrev,
  onNext,
}) => (
  <div
    ref={stageRef}
    className={cx(styles, getStageClassName(isPanning, zoom))}
    onWheel={(event) => {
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

    <ArchivalImage
      src={activeItem.url}
      alt={imageAlt}
      loading="eager"
      allowOverflow
      draggable={false}
      fallbackCaption={headerTitle}
      className={cx(
        styles,
        isPanning ? 'archival-lightbox-image archival-lightbox-image-panning' : 'archival-lightbox-image'
      )}
      style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
    />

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

export const LightboxFooter: React.FC<{
  readonly items: readonly ArchivalLightboxItem[];
  readonly activeIndex: number;
  readonly distinctFooterCaption: string;
  readonly meta?: string | undefined;
  readonly thumbnailsAriaLabel: string;
  readonly onChangeIndex: (nextIndex: number) => void;
}> = ({ items, activeIndex, distinctFooterCaption, meta, thumbnailsAriaLabel, onChangeIndex }) => {
  if (!distinctFooterCaption && !meta && items.length <= 1) {
    return null;
  }
  return (
    <footer className={cx(styles, 'archival-lightbox-footer')}>
      {(distinctFooterCaption || meta) && (
        <div className={cx(styles, 'archival-lightbox-caption-row')}>
          {distinctFooterCaption && (
            <p className={cx(styles, 'archival-lightbox-caption')}>{distinctFooterCaption}</p>
          )}
          {meta && <p className={cx(styles, 'archival-lightbox-meta')}>{formatTombstoneCaption(meta)}</p>}
        </div>
      )}
      {items.length > 1 && (
        <nav className={cx(styles, 'archival-lightbox-thumbs')} aria-label={thumbnailsAriaLabel}>
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              aria-label={`View photo ${idx + 1}: ${formatTombstoneCaption(item.caption || item.alt)}`}
              aria-current={idx === activeIndex ? 'true' : undefined}
              className={cx(styles, 'archival-lightbox-thumb-btn')}
              onClick={() => {
                onChangeIndex(idx);
              }}
            >
              <ArchivalImage
                src={item.url}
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
