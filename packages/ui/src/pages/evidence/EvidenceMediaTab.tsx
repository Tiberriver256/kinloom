import type { MediaChecklistItem, MediaItem } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Link } from 'react-router-dom';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import {
  EvidenceMediaChecklist,
  EvidenceMediaEmptyState,
  EvidenceMediaGrid,
  formatTombstoneCaption,
} from './EvidenceMediaChecklist.js';
import type { MediaKindFilter } from './evidenceViewModel.js';
import { MEDIA_KIND_FILTER_ORDER } from './evidenceViewModel.js';

export interface EvidenceMediaTabProps {
  readonly allMedia: readonly MediaItem[];
  readonly canEdit?: boolean;
  readonly filteredMedia: readonly MediaItem[];
  readonly mediaLimit: number;
  readonly mediaKindFilter: MediaKindFilter;
  readonly mediaQuery: string;
  readonly mediaCountsByKind: Readonly<Record<string, number>>;
  readonly mediaChecklist: readonly MediaChecklistItem[];
  readonly missingChecklistItems: readonly MediaChecklistItem[];
  readonly baseUrl?: string;
  readonly onMediaQueryChange: (value: string) => void;
  readonly onMediaKindFilterChange: (kind: MediaKindFilter) => void;
  readonly onClearMediaFilters: () => void;
  readonly onLoadMoreMedia: () => void;
  readonly onOpenMediaItem: (item: MediaItem) => void;
}

export const EvidenceMediaTab: React.FC<EvidenceMediaTabProps> = ({
  allMedia,
  canEdit = false,
  filteredMedia,
  mediaLimit,
  mediaKindFilter,
  mediaQuery,
  mediaCountsByKind,
  mediaChecklist,
  missingChecklistItems,
  baseUrl,
  onMediaQueryChange,
  onMediaKindFilterChange,
  onClearMediaFilters,
  onLoadMoreMedia,
  onOpenMediaItem,
}) => {
  const mediaKindBarRef = useRef<HTMLDivElement | null>(null);
  const displayedMedia = filteredMedia.slice(0, mediaLimit);
  const availableKinds = MEDIA_KIND_FILTER_ORDER.filter((k) => (mediaCountsByKind[k] || 0) > 0);

  useHorizontalScrollFade(
    mediaKindBarRef,
    allMedia.length > 0 ? `evidence-media-kind-bar-${allMedia.length}` : ''
  );

  return (
    <div className={cx(evidenceStyles, 'evidence-media-stack')}>
      <section
        className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(evidenceStyles, 'evidence-media-box'))}
      >
        <div className={cx(evidenceStyles, 'evidence-media-header')}>
          <div>
            <h2 className={cx(evidenceStyles, 'evidence-media-heading')}>
              {KINLOOM_VOCABULARY.evidence.mediaGalleryHeading} ({filteredMedia.length})
            </h2>
            <p className={cx(evidenceStyles, 'evidence-media-lead')}>
              Portraits, family photographs, headstones, record scans (strictly excluding living people), and
              document scans.
            </p>
          </div>
          <input
            type="search"
            spellCheck={false}
            className={cx(controlStyles, 'search-input')}
            placeholder={KINLOOM_VOCABULARY.evidence.mediaSearchPlaceholder}
            value={mediaQuery}
            onChange={(e) => {
              onMediaQueryChange(e.target.value);
            }}
            aria-label={KINLOOM_VOCABULARY.evidence.mediaSearchAria}
          />
        </div>

        <div
          ref={mediaKindBarRef}
          className={joinClasses(
            cx(controlStyles, 'filter-bar'),
            cx(evidenceStyles, 'evidence-media-kind-bar')
          )}
          role="group"
          aria-label="Filter photos and documents by category"
        >
          <button
            type="button"
            className={cx(controlStyles, `pill-btn ${mediaKindFilter === 'all' ? 'active' : ''}`)}
            onClick={() => {
              onMediaKindFilterChange('all');
            }}
          >
            {KINLOOM_VOCABULARY.evidence.allMediaItems} ({allMedia.length})
          </button>
          {availableKinds.map((k) => (
            <button
              key={k}
              type="button"
              className={cx(controlStyles, `pill-btn ${mediaKindFilter === k ? 'active' : ''}`)}
              onClick={() => {
                onMediaKindFilterChange(k);
              }}
            >
              {MEDIA_KIND_LABELS[k]} ({mediaCountsByKind[k] || 0})
            </button>
          ))}
        </div>

        {displayedMedia.length === 0 ? (
          <EvidenceMediaEmptyState
            allMediaCount={allMedia.length}
            canEdit={canEdit}
            mediaKindFilter={mediaKindFilter}
            mediaQuery={mediaQuery}
            onClearMediaFilters={onClearMediaFilters}
          />
        ) : (
          <EvidenceMediaGrid
            displayedMedia={displayedMedia}
            totalFilteredCount={filteredMedia.length}
            baseUrl={baseUrl}
            onLoadMoreMedia={onLoadMoreMedia}
            onOpenMediaItem={onOpenMediaItem}
          />
        )}
      </section>

      <EvidenceMediaChecklist mediaChecklist={mediaChecklist} missingChecklistItems={missingChecklistItems} />
    </div>
  );
};

export interface EvidenceMediaLightboxProps {
  readonly lightboxItem: MediaItem | null;
  readonly navMedia: readonly MediaItem[];
  readonly baseUrl?: string;
  readonly onSetLightboxItem: React.Dispatch<React.SetStateAction<MediaItem | null>>;
}

export const EvidenceMediaLightbox: React.FC<EvidenceMediaLightboxProps> = ({
  lightboxItem,
  navMedia,
  baseUrl,
  onSetLightboxItem,
}) => {
  const lightboxCloseRef = useRef<HTMLButtonElement | null>(null);
  const lightboxDialogRef = useDialogFocusTrap({
    open: Boolean(lightboxItem),
    onClose: () => {
      onSetLightboxItem(null);
    },
    initialFocusRef: lightboxCloseRef,
  });

  const hasLightboxItem = lightboxItem !== null;
  const handleLightboxKeyDown = useEffectEvent((e: KeyboardEvent): void => {
    if (!lightboxItem) {
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const idx = navMedia.findIndex((m) => m.id === lightboxItem.id);
      if (idx === -1 || navMedia.length <= 1) {
        return;
      }
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      onSetLightboxItem(navMedia[(idx + delta + navMedia.length) % navMedia.length] ?? null);
    }
  });

  useEffect(() => {
    if (!hasLightboxItem) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      handleLightboxKeyDown(e);
    };
    window.addEventListener('keydown', onKey);
    return (): void => {
      window.removeEventListener('keydown', onKey);
    };
  }, [hasLightboxItem]);

  if (!lightboxItem) {
    return null;
  }

  const curIdx = navMedia.findIndex((m) => m.id === lightboxItem.id);
  const hasNav = navMedia.length > 1 && curIdx !== -1;
  const formattedCaption = formatTombstoneCaption(lightboxItem.caption);

  return (
    <dialog
      ref={lightboxDialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop')}
      aria-label={formattedCaption}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close lightbox"
        onClick={() => {
          onSetLightboxItem(null);
        }}
      />
      <div className={cx(overlayStyles, 'scan-lightbox-card')}>
        <div
          className={joinClasses(
            cx(overlayStyles, 'scan-lightbox-header'),
            cx(evidenceStyles, 'evidence-lightbox-header')
          )}
        >
          <div className={cx(evidenceStyles, 'evidence-lightbox-title-wrap')}>
            <span
              className={joinClasses(
                cx(mediaGalleryStyles, `media-kind-badge kind-${lightboxItem.kind}`),
                cx(evidenceStyles, 'evidence-lightbox-kind-badge')
              )}
            >
              {MEDIA_KIND_LABELS[lightboxItem.kind] || lightboxItem.kind}
            </span>
            <strong className={cx(evidenceStyles, 'evidence-lightbox-title')}>{formattedCaption}</strong>
          </div>
          <button
            ref={lightboxCloseRef}
            type="button"
            className={cx(evidenceStyles, 'evidence-lightbox-close-btn')}
            onClick={() => {
              onSetLightboxItem(null);
            }}
            aria-label="Close archival image lightbox"
          >
            <span>Close</span> <kbd className="kl-kbd">Esc</kbd>
          </button>
        </div>
        <div
          className={joinClasses(
            cx(overlayStyles, 'scan-lightbox-scroll'),
            cx(evidenceStyles, 'evidence-lightbox-scroll')
          )}
        >
          <MediaPlayer media={lightboxItem} baseUrl={baseUrl} variant="full" hideRedundantAlt />
        </div>
        {lightboxItem.provenance && (
          <div className={cx(evidenceStyles, 'evidence-lightbox-provenance')}>
            Provenance: {lightboxItem.provenance}
          </div>
        )}
        {(hasNav || lightboxItem.person_slug) && (
          <div className={cx(evidenceStyles, 'evidence-lightbox-footer')}>
            {hasNav && (
              <div className={cx(evidenceStyles, 'evidence-lightbox-nav')}>
                <button
                  type="button"
                  className={cx(evidenceStyles, 'evidence-lightbox-nav-btn')}
                  onClick={() => {
                    onSetLightboxItem(navMedia[(curIdx - 1 + navMedia.length) % navMedia.length] ?? null);
                  }}
                >
                  ← Prev
                </button>
                <button
                  type="button"
                  className={cx(evidenceStyles, 'evidence-lightbox-nav-btn')}
                  onClick={() => {
                    onSetLightboxItem(navMedia[(curIdx + 1) % navMedia.length] ?? null);
                  }}
                >
                  Next →
                </button>
              </div>
            )}
            {lightboxItem.person_slug && (
              <Link
                to={`/person/${lightboxItem.person_slug}`}
                className={joinClasses(
                  cx(evidenceStyles, 'evidence-lightbox-nav-btn'),
                  cx(evidenceStyles, 'evidence-lightbox-profile-link')
                )}
                onClick={() => {
                  onSetLightboxItem(null);
                }}
              >
                Open {lightboxItem.person_name || 'Person'} →
              </Link>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
};
