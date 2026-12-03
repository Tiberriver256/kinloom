import type { MediaItem } from '@kinloom/core';
import { formatPublicProvenance } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../../lib/cx.js';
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
      style={{ scrollMarginTop: 'calc(var(--topbar-visible-offset, var(--topbar-height)) + 16px)' }}
    >
      <div className={cx(mediaGalleryStyles, 'person-media-header')}>
        <h2>{KINLOOM_VOCABULARY.person.photosAndDocumentsHeading}</h2>
        {personMedia.length > 8 && (
          <button
            type="button"
            className={joinClasses(
              cx(controlStyles, 'pill-btn print-hide'),
              cx(mediaGalleryStyles, 'person-media-show-all-btn')
            )}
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

  return (
    <dialog
      ref={lightboxDialogRef}
      open
      aria-modal="true"
      className={joinClasses(
        cx(overlayStyles, 'lightbox-backdrop photo-lightbox-overlay print-hide'),
        cx(mediaGalleryStyles, 'media-lightbox-backdrop')
      )}
      aria-label={KINLOOM_VOCABULARY.person.mediaLightboxAria}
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
      <div
        className={joinClasses(
          cx(overlayStyles, 'scan-lightbox-card'),
          cx(mediaGalleryStyles, 'media-lightbox-card')
        )}
      >
        <div
          className={joinClasses(
            cx(overlayStyles, 'scan-lightbox-header'),
            cx(mediaGalleryStyles, 'media-lightbox-header')
          )}
        >
          <div className={cx(mediaGalleryStyles, 'media-lightbox-meta-head')}>
            <span
              className={cx(
                mediaGalleryStyles,
                `media-kind-badge is-static kind-${activeLightboxMedia.kind}`
              )}
            >
              {MEDIA_KIND_LABELS[activeLightboxMedia.kind] || activeLightboxMedia.kind}
            </span>
            {lightbox.kind === 'gallery' && (
              <strong className={cx(mediaGalleryStyles, 'media-lightbox-counter')}>
                {lightbox.index + 1} / {personMedia.length}
              </strong>
            )}
          </div>
          <div className={cx(mediaGalleryStyles, 'media-lightbox-nav')}>
            {canZoom && (
              <button
                type="button"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn')
                )}
                aria-pressed={isZoomed}
                aria-label={isZoomed ? 'Reset zoom' : 'Zoom in'}
                onClick={() => {
                  setZoomedMediaId(isZoomed ? null : activeLightboxMedia.id);
                }}
              >
                {isZoomed ? (
                  '100%'
                ) : (
                  <>
                    <span className={cx(mediaGalleryStyles, 'media-lightbox-btn-text')}>Zoom </span>+
                  </>
                )}
              </button>
            )}
            {lightbox.kind === 'gallery' && personMedia.length > 1 && (
              <>
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn')
                  )}
                  aria-label="Previous media item"
                  onClick={() => {
                    stepGallery('prev');
                  }}
                >
                  ←<span className={cx(mediaGalleryStyles, 'media-lightbox-btn-text')}> Prev</span>
                </button>
                <button
                  type="button"
                  className={joinClasses(
                    cx(controlStyles, 'pill-btn'),
                    cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn')
                  )}
                  aria-label="Next media item"
                  onClick={() => {
                    stepGallery('next');
                  }}
                >
                  <span className={cx(mediaGalleryStyles, 'media-lightbox-btn-text')}>Next </span>→
                </button>
              </>
            )}
            <button
              ref={lightboxCloseBtnRef}
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn media-lightbox-close-btn')
              )}
              onClick={() => {
                onSetLightbox({ kind: 'closed' });
              }}
            >
              Close<span className={cx(mediaGalleryStyles, 'media-lightbox-kbd-hint')}> [Esc]</span>
            </button>
          </div>
        </div>
        <div
          className={joinClasses(
            cx(overlayStyles, 'scan-lightbox-scroll'),
            cx(mediaGalleryStyles, isZoomed ? 'media-lightbox-scroll is-zoomed' : 'media-lightbox-scroll')
          )}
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
            className={cx(
              mediaGalleryStyles,
              isZoomed ? 'media-lightbox-stage is-zoomed' : 'media-lightbox-stage'
            )}
          >
            <MediaPlayer media={activeLightboxMedia} baseUrl={baseUrl} variant="full" />
          </div>
          <div className={cx(mediaGalleryStyles, 'media-lightbox-caption-block')}>
            <div className={cx(mediaGalleryStyles, 'media-lightbox-caption')}>
              {activeLightboxMedia.caption}
            </div>
            <div className={cx(mediaGalleryStyles, 'media-lightbox-provenance')}>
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
