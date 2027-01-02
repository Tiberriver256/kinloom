import type { MediaChecklistItem, MediaItem } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchivalImage, EmptyStateNotice, resolveAssetUrl } from '../../components/Atoms.js';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import {
  formatMediaDateEdtf,
  isDocumentScanMediaKind,
  isZoomableImageMedia,
} from '../person/usePersonMediaLightbox.js';
import type { MediaKindFilter } from './evidenceViewModel.js';

const PRESERVED_CAPTION_ABBREV =
  /\b(?:ca|n\.d|in|cm|mm|ft|U\.S|D\.C|Jr|Sr|Dr|St|p|pp|fol|no|vol|ed|rev|obv)\.$/;

/**
 * Format museum tombstone captions per Getty/Met standards:
 * - Omit terminal period on incomplete-sentence captions (preserving abbreviations and multi-sentence captions)
 * - Use multiplication sign `×` for numeric dimensions and straight primes (`′`, `″`) for feet/inches
 */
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

export interface EvidenceMediaEmptyStateProps {
  readonly allMediaCount: number;
  readonly canEdit: boolean;
  readonly livingMediaExcluded?: boolean;
  readonly mediaKindFilter: MediaKindFilter;
  readonly mediaQuery: string;
  readonly onClearMediaFilters: () => void;
}

export const EvidenceMediaEmptyState: React.FC<EvidenceMediaEmptyStateProps> = ({
  allMediaCount,
  canEdit,
  livingMediaExcluded = true,
  mediaKindFilter,
  mediaQuery,
  onClearMediaFilters,
}) => {
  const isArchiveEmpty = allMediaCount === 0;
  const hasActiveFilter = mediaKindFilter !== 'all' || Boolean(mediaQuery.trim());

  const action = hasActiveFilter ? (
    <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onClearMediaFilters}>
      Clear filters
    </button>
  ) : isArchiveEmpty && canEdit ? (
    <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
      Choose a profile to upload media
    </Link>
  ) : undefined;

  return (
    <EmptyStateNotice
      eyebrow={isArchiveEmpty ? KINLOOM_VOCABULARY.evidence.mediaTab : undefined}
      title={isArchiveEmpty ? 'No archival scans or photographs yet' : KINLOOM_VOCABULARY.evidence.mediaEmpty}
      body={
        isArchiveEmpty
          ? livingMediaExcluded
            ? 'No photos, documents, videos, or oral histories have been added yet. Media attached to deceased ancestors appears here.'
            : 'No photos, documents, videos, or oral histories have been added yet. Uploaded family media appears here.'
          : 'Clear the category or search filter to view all archival scans and photographs.'
      }
      action={action}
    />
  );
};

function getEvidenceThumbClass(kind: MediaItem['kind']): string {
  if (isDocumentScanMediaKind(kind)) {
    return cx(mediaGalleryStyles, 'person-media-thumb person-media-thumb-scan');
  }
  return cx(mediaGalleryStyles, 'person-media-thumb');
}

function getEvidenceThumbWrapClass(media: MediaItem): string {
  if (isZoomableImageMedia(media) && isDocumentScanMediaKind(media.kind)) {
    return cx(mediaGalleryStyles, 'person-media-thumb-wrap person-media-thumb-wrap-scan');
  }
  return cx(mediaGalleryStyles, 'person-media-thumb-wrap');
}

export interface EvidenceMediaGridProps {
  readonly displayedMedia: readonly MediaItem[];
  readonly totalFilteredCount: number;
  readonly viewMode?: 'contact' | 'table';
  readonly baseUrl?: string | undefined;
  readonly onLoadMoreMedia: () => void;
  readonly onOpenMediaItem: (item: MediaItem) => void;
}

export const EvidenceMediaGrid: React.FC<EvidenceMediaGridProps> = ({
  displayedMedia,
  totalFilteredCount,
  viewMode = 'contact',
  baseUrl,
  onLoadMoreMedia,
  onOpenMediaItem,
}) => {
  const { baseUrl: contextBaseUrl } = useArchiveData();
  const effectiveBase = baseUrl ?? contextBaseUrl;

  return (
    <>
      {viewMode === 'table' ? (
        <div className={cx(mediaGalleryStyles, 'folio-table-wrap')}>
          <table className={cx(mediaGalleryStyles, 'folio-table')}>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Kind</th>
                <th scope="col">Date</th>
                <th scope="col">Person</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              {displayedMedia.map((m) => {
                const thumbSrc = resolveAssetUrl(m.thumb_file ?? m.file, effectiveBase);
                return (
                  <tr key={m.id}>
                    <td>
                      <button
                        type="button"
                        className={cx(mediaGalleryStyles, 'folio-table-open-btn')}
                        onClick={() => {
                          onOpenMediaItem(m);
                        }}
                      >
                        <ArchivalImage
                          src={thumbSrc}
                          alt=""
                          loading="lazy"
                          frameClassName={cx(mediaGalleryStyles, 'folio-table-thumb-frame')}
                          className={cx(
                            mediaGalleryStyles,
                            isDocumentScanMediaKind(m.kind)
                              ? 'folio-table-thumb folio-table-thumb-scan'
                              : 'folio-table-thumb'
                          )}
                          fallbackCompact
                        />
                        <span>{formatTombstoneCaption(m.caption)}</span>
                      </button>
                    </td>
                    <td className={cx(mediaGalleryStyles, 'folio-table-mono')}>
                      {MEDIA_KIND_LABELS[m.kind] || m.kind}
                    </td>
                    <td className={cx(mediaGalleryStyles, 'folio-table-mono')}>
                      {m.date_edtf ? formatMediaDateEdtf(m.date_edtf) : '—'}
                    </td>
                    <td>
                      {m.person_slug ? (
                        <Link to={`/person/${m.person_slug}`}>{m.person_name || 'Open profile'}</Link>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{m.provenance || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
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
              <div
                className={getEvidenceThumbWrapClass(m)}
                data-media-framing={
                  isZoomableImageMedia(m) && isDocumentScanMediaKind(m.kind) ? 'natural-document' : 'photo'
                }
              >
                <MediaPlayer
                  media={m}
                  baseUrl={baseUrl}
                  variant="preview"
                  hideRedundantAlt
                  className={isZoomableImageMedia(m) ? getEvidenceThumbClass(m.kind) : undefined}
                />
              </div>
              <div className={cx(mediaGalleryStyles, 'person-media-card-meta')}>
                <span className={cx(mediaGalleryStyles, 'person-media-kind-kicker')}>
                  {MEDIA_KIND_LABELS[m.kind] || m.kind}
                </span>
                {m.date_edtf && (
                  <span className={cx(mediaGalleryStyles, 'person-media-year')}>
                    {formatMediaDateEdtf(m.date_edtf)}
                  </span>
                )}
              </div>
              <div className={cx(mediaGalleryStyles, 'person-media-caption')}>
                {formatTombstoneCaption(m.caption)}
              </div>
            </button>
          ))}
        </div>
      )}
      {totalFilteredCount > displayedMedia.length && (
        <div className={cx(evidenceStyles, 'evidence-media-load-more')}>
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onLoadMoreMedia}>
            {KINLOOM_VOCABULARY.evidence.loadMoreMedia} ({totalFilteredCount - displayedMedia.length}{' '}
            remaining)
          </button>
        </div>
      )}
    </>
  );
};

export interface EvidenceMediaChecklistProps {
  readonly mediaChecklist: readonly MediaChecklistItem[];
  readonly missingChecklistItems: readonly MediaChecklistItem[];
}

const CHECKLIST_BATCH_SIZE = 25;

export const EvidenceMediaChecklist: React.FC<EvidenceMediaChecklistProps> = ({
  mediaChecklist,
  missingChecklistItems,
}) => {
  const [checklistLimit, setChecklistLimit] = useState(CHECKLIST_BATCH_SIZE);
  if (mediaChecklist.length === 0) {
    return null;
  }

  const visibleChecklist =
    missingChecklistItems.length > checklistLimit
      ? missingChecklistItems.slice(0, checklistLimit)
      : missingChecklistItems;
  const remainingChecklist = missingChecklistItems.length - visibleChecklist.length;

  return (
    <section
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(evidenceStyles, 'evidence-media-box'))}
    >
      <h2 className={cx(evidenceStyles, 'evidence-media-heading')}>
        Undigitized Photos &amp; Documents ({missingChecklistItems.length} missing of {mediaChecklist.length}{' '}
        cataloged)
      </h2>
      <p className={cx(evidenceStyles, 'evidence-audit-lead')}>
        Cataloged media attachments for deceased ancestors awaiting digitization.
      </p>
      {missingChecklistItems.length === 0 ? (
        <p className={cx(evidenceStyles, 'evidence-checklist-done')}>
          All cataloged deceased-ancestor photos and documents have been digitized.
        </p>
      ) : (
        <>
          <div className={cx(evidenceStyles, 'evidence-checklist-list')}>
            {visibleChecklist.map((item) => (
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
          {remainingChecklist > 0 && (
            <div className={cx(evidenceStyles, 'evidence-pagination-bar')}>
              <span className={cx(evidenceStyles, 'evidence-pagination-count')}>
                Showing {visibleChecklist.length} of {missingChecklistItems.length}
              </span>
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                onClick={() => {
                  setChecklistLimit((n) => n + CHECKLIST_BATCH_SIZE);
                }}
              >
                Show {Math.min(CHECKLIST_BATCH_SIZE, remainingChecklist)} more ({remainingChecklist}{' '}
                remaining)
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
};
