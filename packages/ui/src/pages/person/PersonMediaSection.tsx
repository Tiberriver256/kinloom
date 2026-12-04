import type { MediaItem } from '@kinloom/core';
import { formatPublicProvenance } from '@kinloom/core';
import type React from 'react';
import { useCallback, useRef, useState } from 'react';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { stepLightboxIndex } from '../../lib/lightboxModel.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import { PersonMediaLightboxHeader } from './PersonMediaLightboxHeader.js';
import type { PersonLightboxState } from './personViewModel.js';
import {
  formatMediaDateEdtf,
  isZoomableImageMedia,
  resolveActiveLightboxMedia,
  useLightboxKeyboardNav,
  useLightboxScrollLock,
  useLightboxSwipe,
} from './usePersonMediaLightbox.js';

export interface PersonMediaSectionProps {
  readonly personMedia: readonly MediaItem[];
  readonly baseUrl?: string;
  readonly showAllMedia: boolean;
  readonly onToggleShowAll: () => void;
  readonly onOpenGalleryIndex: (index: number) => void;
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

export const PersonMediaLightbox: React.FC<PersonMediaLightboxProps> = ({
  lightbox,
  personMedia,
  baseUrl,
  onSetLightbox,
}) => {
  const lightboxCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const [zoomedMediaId, setZoomedMediaId] = useState<string | null>(null);

  const isOpen = lightbox.kind !== 'closed';
  const closeLightbox = useCallback(() => {
    onSetLightbox({ kind: 'closed' });
  }, [onSetLightbox]);

  const lightboxDialogRef = useDialogFocusTrap({
    open: isOpen,
    onClose: closeLightbox,
    initialFocusRef: lightboxCloseBtnRef,
  });

  const activeLightboxMedia = resolveActiveLightboxMedia(lightbox, personMedia);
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

  useLightboxScrollLock(isOpen);
  useLightboxKeyboardNav({
    isOpen,
    hasMedia: personMedia.length > 0,
    activeMediaId: activeLightboxMedia?.id ?? null,
    canZoom,
    stepGallery,
    onSetZoomedMediaId: setZoomedMediaId,
  });

  const swipeHandlers = useLightboxSwipe({
    enabled: !isZoomed && lightbox.kind === 'gallery' && personMedia.length > 1,
    stepGallery,
  });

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
        onClick={closeLightbox}
      />
      <div
        className={joinClasses(
          cx(overlayStyles, 'scan-lightbox-card'),
          cx(mediaGalleryStyles, 'media-lightbox-card')
        )}
      >
        <PersonMediaLightboxHeader
          activeMedia={activeLightboxMedia}
          galleryIndex={lightbox.kind === 'gallery' ? lightbox.index : null}
          galleryCount={personMedia.length}
          canZoom={canZoom}
          isZoomed={isZoomed}
          closeBtnRef={lightboxCloseBtnRef}
          onToggleZoom={() => {
            setZoomedMediaId(isZoomed ? null : activeLightboxMedia.id);
          }}
          onStepGallery={stepGallery}
          onClose={closeLightbox}
        />
        <div
          className={joinClasses(
            cx(overlayStyles, 'scan-lightbox-scroll'),
            cx(mediaGalleryStyles, isZoomed ? 'media-lightbox-scroll is-zoomed' : 'media-lightbox-scroll')
          )}
          onPointerDown={swipeHandlers.onPointerDown}
          onPointerUp={swipeHandlers.onPointerUp}
          onPointerCancel={swipeHandlers.onPointerCancel}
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
