import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';

interface PersonMediaLightboxHeaderProps {
  readonly activeMedia: MediaItem;
  readonly galleryIndex: number | null;
  readonly galleryCount: number;
  readonly canZoom: boolean;
  readonly isZoomed: boolean;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggleZoom: () => void;
  readonly onStepGallery: (direction: 'prev' | 'next') => void;
  readonly onClose: () => void;
}

export const PersonMediaLightboxHeader: React.FC<PersonMediaLightboxHeaderProps> = ({
  activeMedia,
  galleryIndex,
  galleryCount,
  canZoom,
  isZoomed,
  closeBtnRef,
  onToggleZoom,
  onStepGallery,
  onClose,
}) => {
  const showGalleryNav = galleryIndex !== null && galleryCount > 1;
  const ctrlBtnClass = joinClasses(
    cx(controlStyles, 'pill-btn'),
    cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn')
  );

  return (
    <div
      className={joinClasses(
        cx(overlayStyles, 'scan-lightbox-header'),
        cx(mediaGalleryStyles, 'media-lightbox-header')
      )}
    >
      <div className={cx(mediaGalleryStyles, 'media-lightbox-meta-head')}>
        <span className={cx(mediaGalleryStyles, `media-kind-badge is-static kind-${activeMedia.kind}`)}>
          {MEDIA_KIND_LABELS[activeMedia.kind] || activeMedia.kind}
        </span>
        {galleryIndex !== null && (
          <strong className={cx(mediaGalleryStyles, 'media-lightbox-counter')}>
            {galleryIndex + 1} / {galleryCount}
          </strong>
        )}
      </div>
      <div className={cx(mediaGalleryStyles, 'media-lightbox-nav')}>
        {canZoom && (
          <button
            type="button"
            className={ctrlBtnClass}
            aria-pressed={isZoomed}
            aria-label={isZoomed ? 'Reset zoom' : 'Zoom in'}
            onClick={onToggleZoom}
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
        {showGalleryNav && (
          <>
            <button
              type="button"
              className={ctrlBtnClass}
              aria-label="Previous media item"
              onClick={() => {
                onStepGallery('prev');
              }}
            >
              <span aria-hidden="true">←</span>
              <span className={cx(mediaGalleryStyles, 'media-lightbox-btn-text')}> Prev</span>
            </button>
            <button
              type="button"
              className={ctrlBtnClass}
              aria-label="Next media item"
              onClick={() => {
                onStepGallery('next');
              }}
            >
              <span className={cx(mediaGalleryStyles, 'media-lightbox-btn-text')}>Next </span>
              <span aria-hidden="true">→</span>
            </button>
          </>
        )}
        <button
          ref={closeBtnRef}
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(mediaGalleryStyles, 'media-lightbox-ctrl-btn media-lightbox-close-btn')
          )}
          onClick={onClose}
        >
          Close<span className={cx(mediaGalleryStyles, 'media-lightbox-kbd-hint')}> [Esc]</span>
        </button>
      </div>
    </div>
  );
};
