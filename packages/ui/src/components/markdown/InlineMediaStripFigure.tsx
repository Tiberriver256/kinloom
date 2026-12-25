import type {
  MediaCalloutBbox,
  MediaItem,
  ParsedInlineMediaStrip,
  Person,
  ResolvedInlineMediaStrip,
} from '@kinloom/core';
import { resolveInlineMediaStrip } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import markdownStyles from '../ArchivalMarkdown.module.css';
import { resolveAssetUrl } from '../atoms/formatters.js';

export interface OpenMediaOptions {
  readonly calloutIndex?: number | undefined;
  readonly calloutId?: string | undefined;
  readonly bbox?: MediaCalloutBbox | undefined;
}

export interface InlineMediaStripFigureProps {
  readonly strip: ParsedInlineMediaStrip;
  readonly mediaById?: ReadonlyMap<string, MediaItem> | undefined;
  readonly mediaItems?: readonly MediaItem[] | undefined;
  readonly peopleById?: ReadonlyMap<string, Person> | undefined;
  readonly baseUrl?: string | undefined;
  readonly resolveMediaUrl?: ((media: MediaItem) => string | null) | undefined;
  readonly onOpenMedia?: ((media: MediaItem, options?: OpenMediaOptions) => void) | undefined;
}

const DEFAULT_DOCUMENT_RATIO = 0.78;
const MAX_STRIP_HEIGHT_PX = 340;

function hasReadableHandwriting(media: MediaItem): boolean {
  return Boolean(
    media.transcription?.trim() ||
      media.translation?.trim() ||
      (media.callouts !== undefined && media.callouts.length > 0)
  );
}

function buildCropViewportStyle(bbox: MediaCalloutBbox, naturalRatio: number): React.CSSProperties {
  const [, , width, height] = bbox;
  const safeRatio = Number.isFinite(naturalRatio) && naturalRatio > 0 ? naturalRatio : DEFAULT_DOCUMENT_RATIO;
  const cropAspectRatio = Math.max(0.25, Math.min(12, (width / height) * safeRatio));
  const maxWidthPx = Math.max(160, Math.round(MAX_STRIP_HEIGHT_PX * cropAspectRatio));
  return {
    aspectRatio: cropAspectRatio.toFixed(4),
    maxWidth: `min(100%, ${maxWidthPx}px)`,
  };
}

function buildCropImageStyle(bbox: MediaCalloutBbox): React.CSSProperties {
  const [x, y, width] = bbox;
  return {
    width: `${(100 / width).toFixed(4)}%`,
    transform: `translate(${(-x * 100).toFixed(4)}%, ${(-y * 100).toFixed(4)}%)`,
  };
}

function buildStripOpenOptions(resolved: ResolvedInlineMediaStrip): OpenMediaOptions | undefined {
  if (!resolved.bbox && resolved.calloutIndex === null) {
    return undefined;
  }
  return {
    ...(resolved.calloutIndex !== null ? { calloutIndex: resolved.calloutIndex } : {}),
    ...(resolved.callout?.id ? { calloutId: resolved.callout.id } : {}),
    ...(resolved.bbox ? { bbox: resolved.bbox } : {}),
  };
}

function resolveStripImageSrc(
  resolved: ResolvedInlineMediaStrip,
  effectiveBase: string | undefined,
  resolveMediaUrl: ((media: MediaItem) => string | null) | undefined
): string {
  if (resolveMediaUrl) {
    const customSrc = resolveMediaUrl(resolved.media);
    if (customSrc) {
      return customSrc;
    }
    return resolveAssetUrl(resolved.media.file, effectiveBase);
  }
  // Callout crops zoom into a small bbox slice, so keep full resolution instead of stretching thumbnails.
  if (resolved.bbox) {
    return resolveAssetUrl(resolved.media.file, effectiveBase);
  }
  return resolveAssetUrl(resolved.media.thumb_file || resolved.media.file, effectiveBase);
}

const InlineMediaStripVisualFrame: React.FC<{
  readonly src: string;
  readonly bbox: MediaCalloutBbox | null;
  readonly naturalRatio: number;
  readonly forceEager: boolean;
  readonly onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => void;
}> = ({ src, bbox, naturalRatio, forceEager, onLoad }) => {
  const loadingMode = forceEager ? 'eager' : 'lazy';
  if (bbox) {
    return (
      <span className={cx(markdownStyles, 'archival-md-strip-mat')}>
        <span
          className={cx(markdownStyles, 'archival-md-strip-crop-viewport')}
          data-testid="inline-media-strip-crop"
          style={buildCropViewportStyle(bbox, naturalRatio)}
        >
          <img
            src={src}
            alt=""
            loading={loadingMode}
            decoding="async"
            className={cx(markdownStyles, 'archival-md-strip-crop-img')}
            style={buildCropImageStyle(bbox)}
            onLoad={onLoad}
          />
        </span>
      </span>
    );
  }
  return (
    <span className={cx(markdownStyles, 'archival-md-strip-mat')}>
      <img
        src={src}
        alt=""
        loading={loadingMode}
        decoding="async"
        className={cx(markdownStyles, 'archival-md-strip-full-img')}
        onLoad={onLoad}
      />
    </span>
  );
};

export const InlineMediaStripFigure: React.FC<InlineMediaStripFigureProps> = ({
  strip,
  mediaById,
  mediaItems,
  peopleById,
  baseUrl,
  resolveMediaUrl,
  onOpenMedia,
}) => {
  const archiveData = useOptionalArchiveData();
  const [ratioState, setRatioState] = useState<{ readonly src: string; readonly ratio: number } | null>(null);
  const [forceEager, setForceEager] = useState(false);

  useEffect(() => {
    const handleBeforePrint = (): void => {
      setForceEager(true);
    };
    window.addEventListener('beforeprint', handleBeforePrint);
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
    };
  }, []);

  const effectiveMediaItems = mediaItems ?? archiveData?.bundle?.media;
  const effectivePeopleById = peopleById ?? archiveData?.peopleById;

  const resolved = useMemo(
    () =>
      resolveInlineMediaStrip(strip, {
        mediaById,
        mediaItems: effectiveMediaItems,
        peopleById: effectivePeopleById,
      }),
    [strip, mediaById, effectiveMediaItems, effectivePeopleById]
  );
  if (!resolved) {
    return null;
  }

  const src = resolveStripImageSrc(resolved, baseUrl ?? archiveData?.baseUrl, resolveMediaUrl);
  if (!src) {
    return null;
  }

  const naturalRatio = ratioState && ratioState.src === src ? ratioState.ratio : DEFAULT_DOCUMENT_RATIO;

  const handleLoad = (event: React.SyntheticEvent<HTMLImageElement>): void => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) {
      const nextRatio = naturalWidth / naturalHeight;
      setRatioState((prev) =>
        prev && prev.src === src && prev.ratio === nextRatio ? prev : { src, ratio: nextRatio }
      );
    }
  };

  const visualFrame = (
    <InlineMediaStripVisualFrame
      src={src}
      bbox={resolved.bbox}
      naturalRatio={naturalRatio}
      forceEager={forceEager}
      onLoad={handleLoad}
    />
  );

  return (
    <figure
      className={cx(markdownStyles, 'archival-md-strip')}
      data-discussion-ignore="true"
      data-testid="inline-media-strip"
      data-media-id={resolved.media.id}
      data-callout-id={resolved.callout?.id ?? undefined}
    >
      {onOpenMedia ? (
        <button
          type="button"
          className={cx(markdownStyles, 'archival-md-strip-btn')}
          onClick={() => {
            onOpenMedia(resolved.media, buildStripOpenOptions(resolved));
          }}
        >
          {visualFrame}
          <span className={cx(markdownStyles, 'archival-md-strip-footer')}>
            <span className={cx(markdownStyles, 'archival-md-strip-caption')}>{resolved.caption}</span>
            <span className={cx(markdownStyles, 'archival-md-strip-cue print-hide')}>
              {hasReadableHandwriting(resolved.media) ? 'Read the handwriting' : 'View full scan'}
            </span>
          </span>
        </button>
      ) : (
        <div className={cx(markdownStyles, 'archival-md-strip-static')}>
          {visualFrame}
          <figcaption className={cx(markdownStyles, 'archival-md-strip-footer')}>
            <span className={cx(markdownStyles, 'archival-md-strip-caption')}>{resolved.caption}</span>
          </figcaption>
        </div>
      )}
    </figure>
  );
};
