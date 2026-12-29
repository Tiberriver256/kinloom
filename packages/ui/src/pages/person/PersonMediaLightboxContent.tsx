import type { MediaItem, NormalizedRect } from '@kinloom/core';
import { formatPublicProvenance } from '@kinloom/core';
import type React from 'react';
import { useCallback, useMemo, useState } from 'react';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../../components/ArchivalLightbox.js';
import lightboxStyles from '../../components/ArchivalLightbox.module.css';
import { resolveAssetUrl } from '../../components/Atoms.js';
import { useOptionalDiscussionMode } from '../../components/discussions/DiscussionModeContext.js';
import {
  DEFAULT_KEYBOARD_PHOTO_REGION,
  LightboxDiscussionDrawerSection,
  LightboxRegionAnnotator,
} from '../../components/discussions/LightboxRegionAnnotator.js';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import { isMediaItemLivingLinked } from '../../lib/lightboxUrlSync.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import type { PersonLightboxState } from './personViewModel.js';
import { formatMediaDateEdtf, isZoomableImageMedia } from './usePersonMediaLightbox.js';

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

export const PersonMediaLightboxContent: React.FC<PersonMediaLightboxProps> = ({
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
