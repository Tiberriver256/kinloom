import type { MediaItem, NormalizedRect } from '@kinloom/core';
import { formatPublicProvenance } from '@kinloom/core';
import type React from 'react';
import { useCallback, useMemo, useState } from 'react';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import lightboxStyles from '../../components/ArchivalLightbox.module.css';
import { ArchivalImage, resolveAssetUrl } from '../../components/Atoms.js';
import { useOptionalDiscussionMode } from '../../components/discussions/DiscussionModeContext.js';
import {
  DEFAULT_KEYBOARD_PHOTO_REGION,
  LightboxDiscussionDrawerSection,
  LightboxRegionAnnotator,
} from '../../components/discussions/LightboxRegionAnnotator.js';
import mediaGalleryStyles from '../../components/MediaGallery.module.css';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { isMediaItemLivingLinked } from '../../lib/lightboxUrlSync.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import type { PersonLightboxState } from './personViewModel.js';
import {
  formatMediaDateEdtf,
  isDocumentScanMediaKind,
  isZoomableImageMedia,
} from './usePersonMediaLightbox.js';

export interface PersonMediaSectionProps {
  readonly personMedia: readonly MediaItem[];
  readonly baseUrl?: string;
  readonly showAllMedia: boolean;
  readonly canUploadMedia?: boolean | undefined;
  readonly onToggleShowAll: () => void;
  readonly onOpenGalleryIndex: (index: number) => void;
  readonly onUploadMedia?: (() => void) | undefined;
}

function getThumbClassName(kind: MediaItem['kind']): string {
  if (isDocumentScanMediaKind(kind)) {
    return cx(mediaGalleryStyles, 'person-media-thumb person-media-thumb-scan');
  }
  return cx(mediaGalleryStyles, 'person-media-thumb');
}

function getThumbWrapClassName(media: MediaItem): string {
  if (isZoomableImageMedia(media) && isDocumentScanMediaKind(media.kind)) {
    return cx(mediaGalleryStyles, 'person-media-thumb-wrap person-media-thumb-wrap-scan');
  }
  return cx(mediaGalleryStyles, 'person-media-thumb-wrap');
}

function extractSortableYear(raw?: string | null): number {
  if (!raw) {
    return Number.POSITIVE_INFINITY;
  }
  const match = raw.match(/\d{4}/);
  return match ? Number(match[0]) : Number.POSITIVE_INFINITY;
}

export const PersonMediaSection: React.FC<PersonMediaSectionProps> = ({
  personMedia,
  baseUrl,
  showAllMedia,
  canUploadMedia = false,
  onToggleShowAll,
  onOpenGalleryIndex,
  onUploadMedia,
}) => {
  const { baseUrl: contextBaseUrl } = useArchiveData();
  const effectiveBase = baseUrl ?? contextBaseUrl;
  const [activeKind, setActiveKind] = useState<string>('all');

  const indexedMedia = useMemo(
    () => personMedia.map((item, originalIndex) => ({ item, originalIndex })),
    [personMedia]
  );

  const portraitSpine = useMemo(() => {
    const datedPortraits = indexedMedia
      .filter(
        ({ item }) =>
          (item.kind === 'portrait' || item.kind === 'family_photo') && Boolean(item.date_edtf?.trim())
      )
      .sort((a, b) => extractSortableYear(a.item.date_edtf) - extractSortableYear(b.item.date_edtf));
    return datedPortraits.length >= 2 ? datedPortraits : [];
  }, [indexedMedia]);

  const kindCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of personMedia) {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
    return counts;
  }, [personMedia]);

  const distinctKinds = useMemo(() => Array.from(kindCounts.keys()), [kindCounts]);

  if (personMedia.length === 0) {
    return null;
  }

  const filteredEntries =
    activeKind === 'all' ? indexedMedia : indexedMedia.filter(({ item }) => item.kind === activeKind);
  const visibleEntries = showAllMedia ? filteredEntries : filteredEntries.slice(0, 8);

  return (
    <section
      id="person-media"
      className={cx(mediaGalleryStyles, 'person-media-section')}
      aria-label={KINLOOM_VOCABULARY.person.photosAndDocumentsAria}
      style={{ scrollMarginTop: 'calc(var(--topbar-visible-offset, var(--topbar-height)) + 16px)' }}
    >
      <div className={cx(mediaGalleryStyles, 'person-media-header')}>
        <h2>{KINLOOM_VOCABULARY.person.photosAndDocumentsHeading}</h2>
        <div className={cx(mediaGalleryStyles, 'person-media-controls')}>
          {canUploadMedia && onUploadMedia && (
            <button
              type="button"
              className={cx(mediaGalleryStyles, 'person-media-add-btn print-hide')}
              onClick={onUploadMedia}
            >
              <span className={cx(mediaGalleryStyles, 'person-media-add-cap')}>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M8 3.2v9.6M3.2 8h9.6" />
                </svg>
                <span>Add Photo</span>
              </span>
            </button>
          )}
          {filteredEntries.length > 8 && (
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn print-hide'),
                cx(mediaGalleryStyles, 'person-media-show-all-btn')
              )}
              onClick={onToggleShowAll}
            >
              {showAllMedia ? 'Show Fewer' : `Show All ${filteredEntries.length}`}
            </button>
          )}
        </div>
      </div>

      {portraitSpine.length >= 2 && (
        <div
          role="region"
          className={cx(mediaGalleryStyles, 'portrait-spine')}
          aria-label="Portraits across time"
        >
          <div className={cx(mediaGalleryStyles, 'portrait-spine-header')}>
            <h3 className={cx(mediaGalleryStyles, 'portrait-spine-heading')}>Portraits Over Time</h3>
            <span className={cx(mediaGalleryStyles, 'portrait-spine-count')}>
              {portraitSpine.length} dated
            </span>
          </div>
          <div className={cx(mediaGalleryStyles, 'portrait-spine-track')}>
            {portraitSpine.map(({ item, originalIndex }) => {
              const thumbSrc = resolveAssetUrl(item.thumb_file ?? item.file, effectiveBase);
              return (
                <button
                  key={`spine-${item.id}`}
                  type="button"
                  className={cx(mediaGalleryStyles, 'portrait-spine-item')}
                  onClick={() => {
                    onOpenGalleryIndex(originalIndex);
                  }}
                >
                  <div className={cx(mediaGalleryStyles, 'portrait-spine-frame')}>
                    <ArchivalImage
                      src={thumbSrc}
                      alt=""
                      loading="lazy"
                      frameStyle={{ width: '100%' }}
                      className={cx(mediaGalleryStyles, 'portrait-spine-thumb')}
                      fallbackCaption={item.caption}
                      fallbackCompact
                    />
                  </div>
                  <span className={cx(mediaGalleryStyles, 'portrait-spine-year')}>
                    {formatMediaDateEdtf(item.date_edtf ?? '')}
                  </span>
                  <span className={cx(mediaGalleryStyles, 'portrait-spine-caption')}>{item.caption}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {distinctKinds.length >= 2 && (
        <div
          className={cx(mediaGalleryStyles, 'person-media-filters')}
          role="group"
          aria-label="Filter person media by type"
        >
          <button
            type="button"
            className={cx(
              mediaGalleryStyles,
              activeKind === 'all'
                ? 'person-media-filter-pill person-media-filter-pill-active'
                : 'person-media-filter-pill'
            )}
            aria-pressed={activeKind === 'all'}
            onClick={() => {
              setActiveKind('all');
            }}
          >
            All ({personMedia.length})
          </button>
          {distinctKinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={cx(
                mediaGalleryStyles,
                activeKind === kind
                  ? 'person-media-filter-pill person-media-filter-pill-active'
                  : 'person-media-filter-pill'
              )}
              aria-pressed={activeKind === kind}
              onClick={() => {
                setActiveKind(kind);
              }}
            >
              {MEDIA_KIND_LABELS[kind as MediaItem['kind']] ?? kind} ({kindCounts.get(kind) ?? 0})
            </button>
          ))}
        </div>
      )}

      <div className={cx(mediaGalleryStyles, 'person-media-grid')}>
        {visibleEntries.map(({ item, originalIndex }) => (
          <button
            key={item.id}
            type="button"
            className={cx(mediaGalleryStyles, 'person-media-card')}
            onClick={() => {
              onOpenGalleryIndex(originalIndex);
            }}
          >
            <div
              className={getThumbWrapClassName(item)}
              data-media-framing={
                isZoomableImageMedia(item) && isDocumentScanMediaKind(item.kind)
                  ? 'natural-document'
                  : 'photo'
              }
            >
              <MediaPlayer
                media={item}
                baseUrl={baseUrl}
                variant="preview"
                hideRedundantAlt
                className={isZoomableImageMedia(item) ? getThumbClassName(item.kind) : undefined}
              />
            </div>
            <div className={cx(mediaGalleryStyles, 'person-media-card-meta')}>
              <span className={cx(mediaGalleryStyles, 'person-media-kind-kicker')}>
                {MEDIA_KIND_LABELS[item.kind] ?? item.kind}
              </span>
              {item.date_edtf && (
                <span className={cx(mediaGalleryStyles, 'person-media-year')}>
                  {formatMediaDateEdtf(item.date_edtf)}
                </span>
              )}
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
  readonly shareIsLiving?: boolean | undefined;
  readonly onSetLightbox: React.Dispatch<React.SetStateAction<PersonLightboxState>>;
  readonly onChangeCallout?: ((calloutKey: string | null) => void) | undefined;
}

function buildPersonLightboxItem(
  media: MediaItem,
  effectiveBase: string | undefined,
  baseUrl: string | undefined
): ArchivalLightboxItem {
  const src = resolveAssetUrl(media.file, effectiveBase);
  const thumbUrl = media.thumb_file ? resolveAssetUrl(media.thumb_file, effectiveBase) : src;
  const zoomable = isZoomableImageMedia(media);
  const provenance = formatPublicProvenance(media.provenance);
  const dateLabel = media.date_edtf ? formatMediaDateEdtf(media.date_edtf) : undefined;

  return {
    id: media.id,
    url: src,
    thumbUrl,
    alt: media.caption,
    caption: media.caption,
    kind: media.kind,
    kindLabel: MEDIA_KIND_LABELS[media.kind] ?? media.kind,
    dateLabel,
    provenance: provenance || undefined,
    downloadUrl: src,
    transcription: media.transcription || undefined,
    translation: media.translation || undefined,
    callouts: media.callouts,
    zoomable,
    renderStage: zoomable ? undefined : () => <MediaPlayer media={media} baseUrl={baseUrl} variant="full" />,
  };
}

function resolveActiveMediaThreadKey(
  activeItemId: string | null,
  discussion: ReturnType<typeof useOptionalDiscussionMode>
): string | null {
  if (
    !activeItemId ||
    !discussion?.isAvailable ||
    !discussion.isDiscussionMode ||
    !discussion.activeThreadId
  ) {
    return null;
  }
  const hasMatchingThread = discussion.threads.some(
    (t) =>
      t.thread_id === discussion.activeThreadId &&
      t.anchor.kind === 'media_region' &&
      t.anchor.media_id === activeItemId
  );
  return hasMatchingThread ? `${activeItemId}:${discussion.activeThreadId}` : null;
}

function resolvePersonLightboxShareIsLiving(
  lightbox: PersonLightboxState,
  personMedia: readonly MediaItem[],
  shareIsLiving: boolean,
  bundle: ReturnType<typeof useArchiveData>['bundle']
): boolean {
  if (shareIsLiving) {
    return true;
  }
  const activeMediaItem =
    lightbox.kind === 'single'
      ? lightbox.media
      : lightbox.kind === 'gallery'
        ? (personMedia[lightbox.index] ?? null)
        : null;
  return isMediaItemLivingLinked(activeMediaItem, bundle);
}

export const PersonMediaLightbox: React.FC<PersonMediaLightboxProps> = ({
  lightbox,
  personMedia,
  baseUrl,
  shareIsLiving = false,
  onSetLightbox,
  onChangeCallout,
}) => {
  const { baseUrl: contextBaseUrl, bundle } = useArchiveData();
  const discussion = useOptionalDiscussionMode();
  const effectiveBase = baseUrl ?? contextBaseUrl;
  const [isDrawingRegion, setIsDrawingRegion] = useState(false);
  const [draftRegion, setDraftRegion] = useState<NormalizedRect | null>(null);
  const [drawerOpenSignal, setDrawerOpenSignal] = useState<{ readonly id: number; readonly open: boolean }>({
    id: 0,
    open: false,
  });

  const signalDrawerOpen = useCallback((open: boolean) => {
    setDrawerOpenSignal((prev) => ({ id: prev.id + 1, open }));
  }, []);

  const closeLightbox = useCallback(() => {
    setIsDrawingRegion(false);
    setDraftRegion(null);
    onSetLightbox({ kind: 'closed' });
  }, [onSetLightbox]);

  const handleChangeIndex = useCallback(
    (nextIndex: number) => {
      setIsDrawingRegion(false);
      setDraftRegion(null);
      onSetLightbox((prev) => (prev.kind === 'gallery' ? { kind: 'gallery', index: nextIndex } : prev));
    },
    [onSetLightbox]
  );

  const items = useMemo<readonly ArchivalLightboxItem[]>(() => {
    if (lightbox.kind === 'single') {
      return [buildPersonLightboxItem(lightbox.media, effectiveBase, baseUrl)];
    }
    if (lightbox.kind === 'gallery') {
      return personMedia.map((m) => buildPersonLightboxItem(m, effectiveBase, baseUrl));
    }
    return [];
  }, [lightbox, personMedia, effectiveBase, baseUrl]);

  const activeIndex = lightbox.kind === 'gallery' ? lightbox.index : lightbox.kind === 'single' ? 0 : null;
  const activeItemId = activeIndex !== null ? (items[activeIndex]?.id ?? null) : null;
  const effectiveShareIsLiving = resolvePersonLightboxShareIsLiving(
    lightbox,
    personMedia,
    shareIsLiving,
    bundle
  );
  const activeMediaThreadKey = resolveActiveMediaThreadKey(activeItemId, discussion);
  const [lastDrawerAutoOpenKey, setLastDrawerAutoOpenKey] = useState<string | null>(null);
  if (activeMediaThreadKey !== lastDrawerAutoOpenKey) {
    setLastDrawerAutoOpenKey(activeMediaThreadKey);
    if (activeMediaThreadKey !== null) {
      setDrawerOpenSignal((prev) => ({ id: prev.id + 1, open: true }));
    }
  }

  const discussionsAvailable = Boolean(discussion?.isAvailable);
  const canAnnotateInDiscussion = Boolean(
    discussion?.isAvailable && discussion.isDiscussionMode && discussion.permissions.canContribute
  );

  return (
    <ArchivalLightbox
      items={items}
      activeIndex={activeIndex}
      initialCallout={lightbox.kind === 'closed' ? undefined : lightbox.initialCallout}
      onClose={closeLightbox}
      onChangeIndex={handleChangeIndex}
      onChangeCallout={onChangeCallout}
      shareIsLiving={effectiveShareIsLiving}
      dialogAriaLabel={KINLOOM_VOCABULARY.person.mediaLightboxAria}
      thumbnailsAriaLabel="Lightbox thumbnails"
      stageOverlayActive={isDrawingRegion}
      drawerOpenSignal={drawerOpenSignal.id > 0 ? drawerOpenSignal : undefined}
      renderHeaderExtra={
        canAnnotateInDiscussion
          ? (activeItem) =>
              activeItem.zoomable !== false ? (
                <button
                  type="button"
                  data-testid="lightbox-mobile-annotate-btn"
                  className={cx(
                    lightboxStyles,
                    isDrawingRegion
                      ? 'archival-lightbox-btn archival-lightbox-btn-active'
                      : 'archival-lightbox-btn'
                  )}
                  aria-pressed={isDrawingRegion}
                  onClick={() => {
                    if (isDrawingRegion) {
                      setIsDrawingRegion(false);
                      return;
                    }
                    setDraftRegion(null);
                    setIsDrawingRegion(true);
                    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
                      signalDrawerOpen(false);
                    }
                  }}
                >
                  {isDrawingRegion ? 'Cancel mark' : 'Annotate'}
                </button>
              ) : null
          : undefined
      }
      renderStageOverlay={
        discussionsAvailable
          ? (activeItem) => (
              <LightboxRegionAnnotator
                mediaId={activeItem.id}
                isDrawing={isDrawingRegion}
                draftRegion={draftRegion}
                onFinishDrawing={(region) => {
                  setIsDrawingRegion(false);
                  setDraftRegion(region);
                  signalDrawerOpen(true);
                }}
              />
            )
          : undefined
      }
      renderDrawerExtra={
        discussionsAvailable
          ? (activeItem) => (
              <LightboxDiscussionDrawerSection
                mediaId={activeItem.id}
                isDrawing={isDrawingRegion}
                draftRegion={draftRegion}
                onStartDrawing={() => {
                  setDraftRegion(null);
                  setIsDrawingRegion(true);
                  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
                    signalDrawerOpen(false);
                  }
                }}
                onCancelDrawing={() => {
                  setIsDrawingRegion(false);
                }}
                onPinKeyboardRegion={() => {
                  setIsDrawingRegion(false);
                  setDraftRegion(DEFAULT_KEYBOARD_PHOTO_REGION);
                  signalDrawerOpen(true);
                }}
                onClearDraftRegion={() => {
                  setDraftRegion(null);
                  setIsDrawingRegion(false);
                }}
              />
            )
          : undefined
      }
    />
  );
};
