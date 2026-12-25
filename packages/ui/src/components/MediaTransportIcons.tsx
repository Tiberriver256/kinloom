import type React from 'react';
import { cx } from '../lib/cx.js';
import mediaTransportStyles from './mediaDownload.module.css';

export interface MediaPlayPauseIconProps {
  readonly playing: boolean;
  readonly size?: number | undefined;
}

/**
 * Optically centered Play / Pause SVG icon:
 * - Play polygon (`points="5,2.8 14,8 5,13.2"` in `0 0 16 16`) shifts +1.5 units (+16.67% of width 9)
 *   rightward from its rectangular bounding box (`3.5..12.5`) so its centroid `(8, 8)` sits dead-center.
 * - Pause bars (`x=4.25` and `x=9.25`, width `2.5`) sit geometrically centered at `8.0`.
 */
export const MediaPlayPauseIcon: React.FC<MediaPlayPauseIconProps> = ({ playing, size = 15 }) => (
  <svg
    className={cx(mediaTransportStyles, 'narrative-audio-transport-icon')}
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    data-icon={playing ? 'pause' : 'play'}
  >
    {playing ? (
      <>
        <rect x="4.25" y="3" width="2.5" height="10" rx="0.75" />
        <rect x="9.25" y="3" width="2.5" height="10" rx="0.75" />
      </>
    ) : (
      <polygon points="5,2.8 14,8 5,13.2" />
    )}
  </svg>
);

export const MediaDownloadIcon: React.FC = () => (
  <svg
    className={cx(mediaTransportStyles, 'narrative-audio-download-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M8 2.5v7.5" />
    <path d="M4.75 7.25 8 10.5l3.25-3.25" />
    <path d="M2.75 13h10.5" />
  </svg>
);
