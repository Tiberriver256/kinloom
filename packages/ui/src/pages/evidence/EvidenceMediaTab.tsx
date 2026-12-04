import type { MediaChecklistItem, MediaItem } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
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
import type { MediaKindFilter } from './evidenceViewModel.js';
import { MEDIA_KIND_FILTER_ORDER } from './evidenceViewModel.js';

const PRESERVED_CAPTION_ABBREV =
  /\b(?:ca|n\.d|in|cm|mm|ft|U\.S|D\.C|Jr|Sr|Dr|St|p|pp|fol|no|vol|ed|rev|obv)\.$/;

/**
 * Format museum tombstone captions per Getty/Met standards:
 * - Omit terminal period on incomplete-sentence captions (preserving abbreviations and multi-sentence captions)
 * - Use multiplication sign `×` for numeric dimensions and straight primes (`′`, `″`) for feet/inches
 */
function formatTombstoneCaption(raw: string): string {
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
          {MEDIA_KIND_FILTER_ORDER.map((k) => {
            const cnt = mediaCountsByKind[k] || 0;
            if (cnt === 0) {
              return null;
            }
            return (
              <button
                key={k}
                type="button"
                className={cx(controlStyles, `pill-btn ${mediaKindFilter === k ? 'active' : ''}`)}
                onClick={() => {
                  onMediaKindFilterChange(k);
                }}
              >
                {MEDIA_KIND_LABELS[k]} ({cnt})
              </button>
            );
          })}
        </div>

        {displayedMedia.length === 0 ? (
          <EmptyStateNotice
            eyebrow={allMedia.length === 0 ? 'Archival Media' : undefined}
            title={
              allMedia.length === 0
                ? 'No archival scans or photographs yet'
                : KINLOOM_VOCABULARY.evidence.mediaEmpty
            }
            body={
              allMedia.length === 0
                ? 'No photos or documents have been added yet. Portraits, family photographs, headstones, and document scans attached to deceased ancestors appear here.'
                : 'Clear the category or search filter to view all archival scans and photographs.'
            }
            action={
              mediaKindFilter !== 'all' || mediaQuery.trim() ? (
                <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onClearMediaFilters}>
                  Clear filters
                </button>
              ) : allMedia.length === 0 && canEdit ? (
                <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
                  Upload scan from a profile
                </Link>
              ) : undefined
            }
          />
        ) : (
          <>
            <div
              className={joinClasses(
                cx(mediaGalleryStyles, 'person-media-grid'),
                cx(evidenceStyles, 'evidence-media-grid')
              )}
            >
              {displayedMedia.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={cx(mediaGalleryStyles, 'person-media-card')}
                  onClick={() => {
                    onOpenMediaItem(m);
                  }}
                >
                  <div className={cx(mediaGalleryStyles, 'person-media-thumb-wrap')}>
                    <MediaPlayer media={m} baseUrl={baseUrl} variant="preview" hideRedundantAlt />
                    <span className={cx(mediaGalleryStyles, `media-kind-badge kind-${m.kind}`)}>
                      {MEDIA_KIND_LABELS[m.kind] || m.kind}
                    </span>
                  </div>
                  <div className={cx(mediaGalleryStyles, 'person-media-caption')}>
                    {formatTombstoneCaption(m.caption)}
                  </div>
                </button>
              ))}
            </div>
            {filteredMedia.length > displayedMedia.length && (
              <div className={cx(evidenceStyles, 'evidence-media-load-more')}>
                <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onLoadMoreMedia}>
                  {KINLOOM_VOCABULARY.evidence.loadMoreMedia} ({filteredMedia.length - displayedMedia.length}{' '}
                  remaining)
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {mediaChecklist.length > 0 && (
        <section
          className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(evidenceStyles, 'evidence-media-box'))}
        >
          <h2 className={cx(evidenceStyles, 'evidence-media-heading')}>
            Undigitized Photos &amp; Documents ({missingChecklistItems.length} missing of{' '}
            {mediaChecklist.length} cataloged)
          </h2>
          <p className={cx(evidenceStyles, 'evidence-audit-lead')}>
            Cataloged media attachments for deceased ancestors awaiting digitization.
          </p>
          {missingChecklistItems.length === 0 ? (
            <p className={cx(evidenceStyles, 'evidence-checklist-done')}>
              All cataloged deceased-ancestor archival photos have been digitized.
            </p>
          ) : (
            <div className={cx(evidenceStyles, 'evidence-checklist-list')}>
              {missingChecklistItems.map((item) => (
                <div
                  key={`${item.person_id}-${item.obje_xref}`}
                  className={cx(evidenceStyles, 'evidence-source-row')}
                >
                  <div>
                    <strong className={cx(evidenceStyles, 'evidence-checklist-title')}>{item.title}</strong>
                    <div className={cx(evidenceStyles, 'evidence-checklist-meta')}>
                      {item.person_name} ({item.lifespan}) · {item.media_type} · {item.form.toUpperCase()}
                    </div>
                  </div>
                  <Link
                    to={`/person/${item.person_slug}`}
                    className={joinClasses(
                      cx(controlStyles, 'pill-btn'),
                      cx(evidenceStyles, 'evidence-checklist-link')
                    )}
                  >
                    {KINLOOM_VOCABULARY.evidence.openProfileCta}
                  </Link>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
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
