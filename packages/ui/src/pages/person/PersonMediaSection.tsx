import type { MediaItem } from '@kinloom/core';
import { formatPublicProvenance } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import { resolveLightboxSwipeDirection, stepLightboxIndex } from '../../lib/lightboxModel.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import type { PersonLightboxState } from './personViewModel.js';

export interface PersonMediaSectionProps {
  readonly personMedia: readonly MediaItem[];
  readonly baseUrl?: string;
  readonly showAllMedia: boolean;
  readonly onToggleShowAll: () => void;
  readonly onOpenGalleryIndex: (index: number) => void;
}

function isZoomableImageMedia(media: MediaItem): boolean {
  if (media.kind === 'video_story' || media.kind === 'audio_oral_history') {
    return false;
  }
  return !media.file.trim().toLowerCase().endsWith('.pdf');
}

function formatMediaDateEdtf(raw: string): string {
  return raw.trim().replace(/\//g, '–');
}

export const PersonMediaSection: React.FC<PersonMediaSectionProps> = ({
  personMedia,
  baseUrl,
  showAllMedia,
  onToggleShowAll,
  onOpenGalleryIndex,
}) => {
  if (personMedia.length === 0) {
    return null;
  }

  return (
    <section
      id="person-media"
      className={cx(mediaGalleryStyles, 'person-media-section')}
      aria-label={KINLOOM_VOCABULARY.person.photosAndDocumentsAria}
      style={{ scrollMarginTop: 'calc(var(--shell-chrome-offset, var(--topbar-height)) + 16px)' }}
    >
      <div className={cx(mediaGalleryStyles, 'person-media-header')}>
        <h2 style={{ textWrap: 'balance' }}>{KINLOOM_VOCABULARY.person.photosAndDocumentsHeading}</h2>
        {personMedia.length > 8 && (
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn print-hide')}
            style={{ touchAction: 'manipulation', fontVariantNumeric: 'tabular-nums' }}
            onClick={onToggleShowAll}
          >
            {showAllMedia ? 'Show Fewer' : `Show All ${personMedia.length}`}
          </button>
        )}
      </div>
      <div className={cx(mediaGalleryStyles, 'person-media-grid')}>
        {(showAllMedia ? personMedia : personMedia.slice(0, 8)).map((item, idx) => (
          <button
            key={item.id}
            type="button"
            className={cx(mediaGalleryStyles, 'person-media-card')}
            style={{ touchAction: 'manipulation' }}
            onClick={() => {
              onOpenGalleryIndex(idx);
            }}
          >
            <div className={cx(mediaGalleryStyles, 'person-media-thumb-wrap')}>
              <MediaPlayer media={item} baseUrl={baseUrl} variant="preview" />
            </div>
            <span className={cx(mediaGalleryStyles, 'person-media-caption')}>{item.caption}</span>
          </button>
        ))}
      </div>
    </section>
  );
};

export interface PersonMediaLightboxProps {
  readonly lightbox: PersonLightboxState;
  readonly personMedia: readonly MediaItem[];
  readonly baseUrl?: string;
  readonly onSetLightbox: React.Dispatch<React.SetStateAction<PersonLightboxState>>;
}

interface SwipeOrigin {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
}

export const PersonMediaLightbox: React.FC<PersonMediaLightboxProps> = ({
  lightbox,
  personMedia,
  baseUrl,
  onSetLightbox,
}) => {
  const lightboxCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const swipeOriginRef = useRef<SwipeOrigin | null>(null);
  const [zoomedMediaId, setZoomedMediaId] = useState<string | null>(null);

  const isOpen = lightbox.kind !== 'closed';

  const lightboxDialogRef = useDialogFocusTrap({
    open: isOpen,
    onClose: () => {
      onSetLightbox({ kind: 'closed' });
    },
    initialFocusRef: lightboxCloseBtnRef,
  });

  const activeLightboxMedia =
    lightbox.kind === 'gallery'
      ? (personMedia[lightbox.index] ?? null)
      : lightbox.kind === 'single'
        ? lightbox.media
        : null;

  const canZoom = activeLightboxMedia ? isZoomableImageMedia(activeLightboxMedia) : false;
  const isZoomed = Boolean(activeLightboxMedia && canZoom && zoomedMediaId === activeLightboxMedia.id);

  const stepGallery = useCallback(
    (direction: 'prev' | 'next') => {
      if (personMedia.length <= 1) {
        return;
      }
      onSetLightbox((prev) =>
        prev.kind === 'gallery'
          ? {
              kind: 'gallery',
              index: stepLightboxIndex(prev.index, personMedia.length, direction),
            }
          : prev
      );
    },
    [personMedia.length, onSetLightbox]
  );

  // Prevent background page scroll chaining while lightbox is open.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return undefined;
    }
    const prevBodyOverflow = document.body.style.overflow;
    const prevDocOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return (): void => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevDocOverscroll;
    };
  }, [isOpen]);

  useEffect(() => {
    if (lightbox.kind === 'closed') {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowRight' && personMedia.length > 0) {
        stepGallery('next');
      } else if (e.key === 'ArrowLeft' && personMedia.length > 0) {
        stepGallery('prev');
      } else if ((e.key === '+' || e.key === '=') && activeLightboxMedia && canZoom) {
        e.preventDefault();
        setZoomedMediaId(activeLightboxMedia.id);
      } else if ((e.key === '-' || e.key === '_' || e.key === '0') && activeLightboxMedia && canZoom) {
        e.preventDefault();
        setZoomedMediaId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => {
      window.removeEventListener('keydown', onKey);
    };
  }, [lightbox.kind, personMedia.length, stepGallery, activeLightboxMedia, canZoom]);

  if (!activeLightboxMedia) {
    return null;
  }

  const controlBtnStyle: React.CSSProperties = {
    minHeight: 'var(--control-height-touch)',
    minWidth: 'var(--control-height-touch)',
    touchAction: 'manipulation',
  };

  return (
    <dialog
      ref={lightboxDialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop photo-lightbox-overlay print-hide')}
      aria-label={KINLOOM_VOCABULARY.person.mediaLightboxAria}
      style={{
        overscrollBehavior: 'contain',
        padding:
          'max(12px, env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 0px)) max(12px, env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px))',
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close lightbox"
        onClick={() => {
          onSetLightbox({ kind: 'closed' });
        }}
      />
      <div className={cx(overlayStyles, 'scan-lightbox-card')} style={{ overscrollBehavior: 'contain' }}>
        <div className={cx(overlayStyles, 'scan-lightbox-header')}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className={cx(mediaGalleryStyles, `media-kind-badge kind-${activeLightboxMedia.kind}`)}
              style={{ position: 'static' }}
            >
              {MEDIA_KIND_LABELS[activeLightboxMedia.kind] || activeLightboxMedia.kind}
            </span>
            {lightbox.kind === 'gallery' && (
              <strong
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: '0.78rem',
                  color: 'var(--text-inverse)',
                  whiteSpace: 'nowrap',
                }}
              >
                {lightbox.index + 1} / {personMedia.length}
              </strong>
            )}
          </div>
          <div className={cx(mediaGalleryStyles, 'media-lightbox-nav')}>
            {canZoom && (
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                style={controlBtnStyle}
                aria-pressed={isZoomed}
                aria-label={isZoomed ? 'Reset zoom' : 'Zoom in'}
                onClick={() => {
                  setZoomedMediaId(isZoomed ? null : activeLightboxMedia.id);
                }}
              >
                {isZoomed ? '100%' : 'Zoom +'}
              </button>
            )}
            {lightbox.kind === 'gallery' && personMedia.length > 1 && (
              <>
                <button
                  type="button"
                  className={cx(controlStyles, 'pill-btn')}
                  style={controlBtnStyle}
                  aria-label="Previous media item"
                  onClick={() => {
                    stepGallery('prev');
                  }}
                >
                  ← Prev
                </button>
                <button
                  type="button"
                  className={cx(controlStyles, 'pill-btn')}
                  style={controlBtnStyle}
                  aria-label="Next media item"
                  onClick={() => {
                    stepGallery('next');
                  }}
                >
                  Next →
                </button>
              </>
            )}
            <button
              ref={lightboxCloseBtnRef}
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              style={controlBtnStyle}
              onClick={() => {
                onSetLightbox({ kind: 'closed' });
              }}
            >
              Close [Esc]
            </button>
          </div>
        </div>
        <div
          className={cx(overlayStyles, 'scan-lightbox-scroll')}
          style={{ overscrollBehavior: 'contain', touchAction: isZoomed ? 'pan-x pan-y' : 'pan-y' }}
          onPointerDown={(e) => {
            if (isZoomed || lightbox.kind !== 'gallery' || personMedia.length <= 1) {
              return;
            }
            if ((e.target as HTMLElement | null)?.closest('button, a, video, audio')) {
              return;
            }
            swipeOriginRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
            };
          }}
          onPointerUp={(e) => {
            const origin = swipeOriginRef.current;
            if (origin === null || origin.pointerId !== e.pointerId) {
              return;
            }
            swipeOriginRef.current = null;
            const direction = resolveLightboxSwipeDirection(
              e.clientX - origin.startX,
              e.clientY - origin.startY
            );
            if (direction) {
              stepGallery(direction);
            }
          }}
          onPointerCancel={(e) => {
            const origin = swipeOriginRef.current;
            if (origin !== null && origin.pointerId === e.pointerId) {
              swipeOriginRef.current = null;
            }
          }}
        >
          <div
            style={
              isZoomed
                ? {
                    width: '180%',
                    maxWidth: 'none',
                    margin: '0 auto',
                  }
                : undefined
            }
          >
            <MediaPlayer media={activeLightboxMedia} baseUrl={baseUrl} variant="full" />
          </div>
          <div style={{ marginTop: 12, padding: '8px 4px' }}>
            <div
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: '1.05rem',
                color: 'var(--surface-header)',
                fontWeight: 600,
                textWrap: 'pretty',
              }}
            >
              {activeLightboxMedia.caption}
            </div>
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontVariantNumeric: 'tabular-nums',
                fontSize: '0.74rem',
                color: 'var(--text-secondary)',
                marginTop: 4,
              }}
            >
              {activeLightboxMedia.date_edtf
                ? `Date: ${formatMediaDateEdtf(activeLightboxMedia.date_edtf)} · `
                : ''}
              {formatPublicProvenance(activeLightboxMedia.provenance)}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
};
