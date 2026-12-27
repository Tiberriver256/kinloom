import { clampMediaRegion, type MediaItem, type MediaRegionAnchor } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import { resolveAssetUrl } from '../Atoms.js';
import styles from './Discussions.module.css';

const PHOTO_ANCHOR_THUMB_WIDTH = 80;
const PHOTO_ANCHOR_THUMB_HEIGHT = 64;

const PhotoPlaceholderIcon: React.FC = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <circle cx="8.5" cy="10" r="1.5" />
    <path d="M21 15l-4.5-4.5a1.5 1.5 0 0 0-2.12 0L7 18" />
  </svg>
);

function computeContainedThumbStageSize(
  naturalWidth: number,
  naturalHeight: number
): { readonly width: number; readonly height: number } | null {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }
  const natRatio = naturalWidth / naturalHeight;
  const boxRatio = PHOTO_ANCHOR_THUMB_WIDTH / PHOTO_ANCHOR_THUMB_HEIGHT;
  if (natRatio >= boxRatio) {
    return {
      width: PHOTO_ANCHOR_THUMB_WIDTH,
      height: Math.max(1, PHOTO_ANCHOR_THUMB_WIDTH / natRatio),
    };
  }
  return {
    width: Math.max(1, PHOTO_ANCHOR_THUMB_HEIGHT * natRatio),
    height: PHOTO_ANCHOR_THUMB_HEIGHT,
  };
}

export interface MediaRegionAnchorCardProps {
  readonly anchor: MediaRegionAnchor;
  readonly media: MediaItem | undefined;
  readonly baseUrl?: string | undefined;
  readonly isResearch: boolean;
  readonly onOpen?: (() => void) | undefined;
}

export const MediaRegionAnchorCard: React.FC<MediaRegionAnchorCardProps> = ({
  anchor,
  media,
  baseUrl,
  isResearch,
  onOpen,
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedStage, setLoadedStage] = useState<{
    readonly src: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  if (!media) {
    return (
      <div className={cx(styles, 'discussion-photo-anchor-fallback')} data-testid="photo-anchor-fallback">
        <span className={cx(styles, 'discussion-photo-anchor-placeholder')} aria-hidden="true">
          <PhotoPlaceholderIcon />
        </span>
        <div className={cx(styles, 'discussion-photo-anchor-meta')}>
          <span className={cx(styles, 'discussion-photo-anchor-fallback-title')}>Photo unavailable</span>
          <span className={cx(styles, 'discussion-photo-anchor-fallback-hint')}>
            This photograph is missing or hidden for privacy.
          </span>
        </div>
      </div>
    );
  }

  const region = clampMediaRegion({ x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h });
  const thumbUrl = resolveAssetUrl(media.thumb_file || media.file, baseUrl);
  const showImage = Boolean(thumbUrl) && failedSrc !== thumbUrl;
  const caption = media.caption?.trim() || 'Untitled photograph';
  const stageStyle =
    showImage && loadedStage && loadedStage.src === thumbUrl
      ? { width: `${loadedStage.width}px`, height: `${loadedStage.height}px` }
      : undefined;

  const innerContent = (
    <>
      <span className={cx(styles, 'discussion-photo-anchor-thumb')}>
        <span className={cx(styles, 'discussion-photo-anchor-stage')} style={stageStyle}>
          {showImage ? (
            <img
              src={thumbUrl}
              alt=""
              width={PHOTO_ANCHOR_THUMB_WIDTH}
              height={PHOTO_ANCHOR_THUMB_HEIGHT}
              loading="lazy"
              className={cx(styles, 'discussion-photo-anchor-img')}
              onLoad={(event) => {
                const sized = computeContainedThumbStageSize(
                  event.currentTarget.naturalWidth,
                  event.currentTarget.naturalHeight
                );
                if (sized) {
                  setLoadedStage({ src: thumbUrl, ...sized });
                }
              }}
              onError={() => {
                setFailedSrc(thumbUrl);
              }}
            />
          ) : (
            <span className={cx(styles, 'discussion-photo-anchor-placeholder')} aria-hidden="true">
              <PhotoPlaceholderIcon />
            </span>
          )}
          <span
            data-testid="photo-anchor-region-box"
            className={cx(
              styles,
              isResearch
                ? 'discussion-photo-anchor-region discussion-photo-anchor-region-research'
                : 'discussion-photo-anchor-region'
            )}
            style={{
              left: `${region.x * 100}%`,
              top: `${region.y * 100}%`,
              width: `${region.w * 100}%`,
              height: `${region.h * 100}%`,
            }}
            aria-hidden="true"
          />
        </span>
      </span>
      <span className={cx(styles, 'discussion-photo-anchor-meta')}>
        <span className={cx(styles, 'discussion-photo-anchor-caption')}>{caption}</span>
        {onOpen && <span className={cx(styles, 'discussion-photo-anchor-action')}>Open photo</span>}
      </span>
    </>
  );

  if (onOpen) {
    return (
      <button
        type="button"
        className={cx(styles, 'discussion-photo-anchor-card')}
        data-testid="photo-anchor-card"
        onClick={onOpen}
      >
        {innerContent}
      </button>
    );
  }

  return (
    <div
      className={cx(styles, 'discussion-photo-anchor-card discussion-photo-anchor-preview')}
      data-testid="photo-anchor-preview"
    >
      {innerContent}
    </div>
  );
};
