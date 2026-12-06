import type { MediaChecklistItem, MediaItem } from '@kinloom/core';
import type React from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import { resolveAssetUrl } from '../../components/Atoms.js';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import { formatMediaDateEdtf, isZoomableImageMedia } from '../person/usePersonMediaLightbox.js';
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
  const [viewMode, setViewMode] = useState<'contact' | 'table'>('contact');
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
          <div className={cx(mediaGalleryStyles, 'person-media-controls')}>
            {filteredMedia.length > 0 && (
              <div
                className={cx(mediaGalleryStyles, 'folio-view-toggle')}
                role="group"
                aria-label="Gallery view mode"
              >
                <button
                  type="button"
                  className={cx(
                    mediaGalleryStyles,
                    viewMode === 'contact' ? 'folio-view-btn folio-view-btn-active' : 'folio-view-btn'
                  )}
                  aria-pressed={viewMode === 'contact'}
                  onClick={() => {
                    setViewMode('contact');
                  }}
                >
                  Contact Sheet
                </button>
                <button
                  type="button"
                  className={cx(
                    mediaGalleryStyles,
                    viewMode === 'table' ? 'folio-view-btn folio-view-btn-active' : 'folio-view-btn'
                  )}
                  aria-pressed={viewMode === 'table'}
                  onClick={() => {
                    setViewMode('table');
                  }}
                >
                  Folio Table
                </button>
              </div>
            )}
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
            viewMode={viewMode}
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
  const { baseUrl: contextBaseUrl } = useArchiveData();
  const effectiveBase = baseUrl ?? contextBaseUrl;

  const sourceList = useMemo<readonly MediaItem[]>(() => {
    if (!lightboxItem) {
      return [];
    }
    const idx = navMedia.findIndex((m) => m.id === lightboxItem.id);
    return idx !== -1 ? navMedia : [lightboxItem];
  }, [lightboxItem, navMedia]);

  const activeIndex = useMemo<number | null>(() => {
    if (!lightboxItem) {
      return null;
    }
    const idx = sourceList.findIndex((m) => m.id === lightboxItem.id);
    return idx !== -1 ? idx : 0;
  }, [lightboxItem, sourceList]);

  const handleClose = useCallback(() => {
    onSetLightboxItem(null);
  }, [onSetLightboxItem]);

  const handleChangeIndex = useCallback(
    (nextIndex: number) => {
      const next = sourceList[nextIndex];
      if (next) {
        onSetLightboxItem(next);
      }
    },
    [sourceList, onSetLightboxItem]
  );

  const items = useMemo<readonly ArchivalLightboxItem[]>(
    () =>
      sourceList.map((m) => {
        const src = resolveAssetUrl(m.file, effectiveBase);
        const thumbUrl = m.thumb_file ? resolveAssetUrl(m.thumb_file, effectiveBase) : src;
        const zoomable = isZoomableImageMedia(m);
        const formattedCaption = formatTombstoneCaption(m.caption);
        return {
          id: m.id,
          url: src,
          thumbUrl,
          alt: formattedCaption,
          caption: formattedCaption,
          kind: m.kind,
          kindLabel: MEDIA_KIND_LABELS[m.kind] || m.kind,
          dateLabel: m.date_edtf ? formatMediaDateEdtf(m.date_edtf) : undefined,
          provenance: m.provenance || undefined,
          downloadUrl: src,
          zoomable,
          renderStage: zoomable
            ? undefined
            : () => <MediaPlayer media={m} baseUrl={baseUrl} variant="full" hideRedundantAlt />,
          footerAction: m.person_slug ? (
            <Link
              to={`/person/${m.person_slug}`}
              className={joinClasses(
                cx(evidenceStyles, 'evidence-lightbox-nav-btn'),
                cx(evidenceStyles, 'evidence-lightbox-profile-link')
              )}
              onClick={handleClose}
            >
              Open {m.person_name || 'Person'} →
            </Link>
          ) : undefined,
        };
      }),
    [sourceList, effectiveBase, baseUrl, handleClose]
  );

  return (
    <ArchivalLightbox
      items={items}
      activeIndex={activeIndex}
      onClose={handleClose}
      onChangeIndex={handleChangeIndex}
      thumbnailsAriaLabel="Evidence gallery thumbnails"
    />
  );
};
