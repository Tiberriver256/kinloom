import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalWallPrintModal.module.css';
import type { WallPrintRenderResult } from './wallPrintExport.js';

export interface WallPrintFooterProps {
  readonly exportStatus: string;
  readonly inliningMedia: boolean;
  readonly exportingPng: boolean;
  readonly sharingPng: boolean;
  readonly printResult: WallPrintRenderResult;
  readonly onSharePosterImage: () => void;
  readonly onShareStudioLink?: (() => void) | undefined;
  readonly onDownloadSvg: () => void;
  readonly onDownloadPng: () => void;
  readonly onPrintPdf: () => void;
}

export const WallPrintFooter: React.FC<WallPrintFooterProps> = ({
  exportStatus,
  inliningMedia,
  exportingPng,
  sharingPng,
  printResult,
  onSharePosterImage,
  onShareStudioLink,
  onDownloadSvg,
  onDownloadPng,
  onPrintPdf,
}) => {
  const defaultStatus = inliningMedia
    ? 'Embedding archival portraits & place photographs…'
    : `${printResult.physicalSizeLabel} · ${printResult.widthPx} × ${printResult.heightPx}\u00A0px`;
  const pngBusy = exportingPng || sharingPng;

  return (
    <div className={cx(styles, 'wall-print-footer')}>
      <output className={cx(styles, 'wall-print-status')} aria-live="polite">
        {exportStatus || defaultStatus}
      </output>
      <div className={cx(styles, 'wall-print-actions')}>
        <button
          type="button"
          className={cx(styles, 'wall-print-action-secondary')}
          disabled={pngBusy}
          aria-busy={sharingPng || undefined}
          onClick={onSharePosterImage}
        >
          <svg
            className={cx(styles, 'wall-print-action-icon')}
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 2v8.5" />
            <path d="M4.75 5.25L8 2l3.25 3.25" />
            <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
          </svg>
          <span>Share Poster Image</span>
        </button>
        {onShareStudioLink && (
          <button
            type="button"
            className={cx(styles, 'wall-print-action-secondary')}
            onClick={onShareStudioLink}
          >
            <svg
              className={cx(styles, 'wall-print-action-icon')}
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6.5 9.5l3-3" />
              <path d="M9 11l-1.25 1.25a2.65 2.65 0 1 1-3.75-3.75L5.25 7.25" />
              <path d="M7 5l1.25-1.25a2.65 2.65 0 1 1 3.75 3.75L10.75 8.75" />
            </svg>
            <span>Share Studio Link</span>
          </button>
        )}
        <button type="button" className={cx(styles, 'wall-print-action-secondary')} onClick={onPrintPdf}>
          Print / PDF
        </button>
        <button
          type="button"
          className={cx(styles, 'wall-print-action-secondary')}
          disabled={pngBusy}
          aria-busy={exportingPng || undefined}
          onClick={onDownloadPng}
        >
          Print PNG
        </button>
        <button type="button" className={cx(styles, 'wall-print-action-primary')} onClick={onDownloadSvg}>
          Download SVG
        </button>
      </div>
    </div>
  );
};
