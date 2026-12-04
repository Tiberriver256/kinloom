import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalWallPrintModal.module.css';
import type { WallPrintRenderResult } from './wallPrintExport.js';

export interface WallPrintFooterProps {
  readonly exportStatus: string;
  readonly inliningMedia: boolean;
  readonly exportingPng: boolean;
  readonly printResult: WallPrintRenderResult;
  readonly onDownloadSvg: () => void;
  readonly onDownloadPng: () => void;
  readonly onPrintPdf: () => void;
}

export const WallPrintFooter: React.FC<WallPrintFooterProps> = ({
  exportStatus,
  inliningMedia,
  exportingPng,
  printResult,
  onDownloadSvg,
  onDownloadPng,
  onPrintPdf,
}) => {
  const defaultStatus = inliningMedia
    ? 'Embedding archival portraits & place photographs…'
    : `Ready to export ${printResult.physicalSizeLabel} (${printResult.widthPx} × ${printResult.heightPx}\u00A0px).`;

  return (
    <div className={cx(styles, 'wall-print-footer')}>
      <output className={cx(styles, 'wall-print-status')} aria-live="polite">
        {exportStatus || defaultStatus}
      </output>
      <div className={cx(styles, 'wall-print-actions')}>
        <button type="button" className={cx(styles, 'wall-print-action-primary')} onClick={onDownloadSvg}>
          Download SVG
        </button>
        <button
          type="button"
          className={cx(styles, 'wall-print-action-secondary')}
          disabled={exportingPng}
          aria-busy={exportingPng || undefined}
          onClick={onDownloadPng}
        >
          Download Print PNG
        </button>
        <button type="button" className={cx(styles, 'wall-print-action-secondary')} onClick={onPrintPdf}>
          Print / Save PDF
        </button>
      </div>
    </div>
  );
};
