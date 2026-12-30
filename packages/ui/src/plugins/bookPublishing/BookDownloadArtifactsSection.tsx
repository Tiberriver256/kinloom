import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import type {
  UiBookCompileProgress,
  UiBookCompileResponse,
  UiBookDownloadFormat,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';
import {
  EPUB_PROGRESS_STEPS,
  formatElapsedTime,
  formatFileSizeKb,
  getFormatMeta,
  PDF_PROGRESS_STEPS,
  supportsInlineBookPdfModal,
} from './bookDownloadHelpers.js';

export const BookCompileProgressPanel: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly progress: UiBookCompileProgress;
  readonly elapsedSeconds: number;
}> = ({ format, progress, elapsedSeconds }) => {
  const steps = format === 'epub' ? EPUB_PROGRESS_STEPS : PDF_PROGRESS_STEPS;
  const activeIdx = Math.max(
    0,
    steps.findIndex((s) => s.stage === progress.stage)
  );
  const clampedPercent = Math.max(4, Math.min(100, Math.round(progress.percent)));

  return (
    <div className={cx(styles, 'bp-progress-card')} data-testid="member-book-progress">
      <div className={cx(styles, 'bp-progress-header')}>
        <p className={cx(styles, 'bp-progress-message')}>{progress.message}</p>
        <span className={cx(styles, 'bp-progress-meta')}>
          {clampedPercent}% · {formatElapsedTime(elapsedSeconds)}
        </span>
      </div>
      <div
        className={cx(styles, 'bp-progress-track')}
        role="progressbar"
        aria-valuenow={clampedPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={progress.message}
      >
        <div
          className={cx(styles, 'bp-progress-fill')}
          style={{ transform: `scaleX(${clampedPercent / 100})` }}
        />
      </div>
      <ol className={cx(styles, 'bp-progress-steps')}>
        {steps.map((step, idx) => {
          const isDone = idx < activeIdx;
          const isActive = idx === activeIdx;
          const stepClass = isActive ? 'bp-progress-step-active' : isDone ? 'bp-progress-step-done' : '';
          return (
            <li key={step.stage} className={stepClass ? cx(styles, stepClass) : undefined}>
              {isDone ? '✓ ' : isActive ? '● ' : '○ '}
              {step.label}
            </li>
          );
        })}
      </ol>
      {elapsedSeconds >= 4 && format !== 'epub' && (
        <p className={cx(styles, 'bp-subtitle')}>
          Large archival editions can take 15–45 seconds to prepare and are saved for faster future downloads.
        </p>
      )}
    </div>
  );
};

export const BookDownloadArtifactsSection: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly artifacts: UiBookCompileResponse['artifacts'];
  readonly pageCount: number | null;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({ format, artifacts, pageCount, onReadPdf }) => {
  const formatMeta = getFormatMeta(format);

  if (format === 'epub' && artifacts.epub_url) {
    return (
      <div className={cx(styles, 'bp-artifact-box')} data-testid="member-book-download-links">
        <p className={cx(styles, 'bp-artifact-meta')}>Ready to download ({formatMeta.label} · EPUB 3.0)</p>
        <div className={cx(styles, 'bp-download-links')}>
          <a
            href={artifacts.epub_url}
            target="_blank"
            rel="noopener noreferrer"
            download="kinloom-family-book.epub"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            data-testid="member-book-download-epub"
          >
            Download Kindle EPUB ({formatFileSizeKb(artifacts.epub_bytes ?? 0)})
          </a>
        </div>
        <p className={cx(styles, 'bp-epub-hint')}>
          Open this .epub file in Apple Books, or send it with the Send to Kindle app or{' '}
          <a
            href="https://www.amazon.com/sendtokindle"
            target="_blank"
            rel="noopener noreferrer"
            className={cx(styles, 'bp-tracking-link')}
          >
            amazon.com/sendtokindle
          </a>
          .
        </p>
      </div>
    );
  }

  const filePrefix = format === 'landscape-pdf' ? 'kinloom-landscape-monograph' : 'kinloom-portrait-book';
  const interiorFilename = `${filePrefix}-interior.pdf`;
  const coverFilename = `${filePrefix}-cover.pdf`;
  const subtitle = pageCount ? `${formatMeta.label} · ${pageCount} pages` : formatMeta.label;

  const inlinePdfModal = supportsInlineBookPdfModal();

  return (
    <div className={cx(styles, 'bp-artifact-box')} data-testid="member-book-download-links">
      <p className={cx(styles, 'bp-artifact-meta')}>
        Ready to read or download ({formatMeta.label}
        {pageCount ? ` · ${pageCount} pages` : ''})
      </p>
      <div className={cx(styles, 'bp-download-links')}>
        {inlinePdfModal ? (
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            data-testid="member-book-read-interior"
            onClick={() => {
              onReadPdf({
                url: artifacts.interior_pdf_url,
                filename: interiorFilename,
                title: `Family Book — ${formatMeta.shortLabel}`,
                subtitle,
              });
            }}
          >
            Read in browser
          </button>
        ) : (
          <a
            href={artifacts.interior_pdf_url}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            data-testid="member-book-read-interior"
          >
            Read in browser
          </a>
        )}
        <a
          href={artifacts.interior_pdf_url}
          download={interiorFilename}
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          data-testid="member-book-download-interior"
        >
          Download Interior PDF ({formatFileSizeKb(artifacts.interior_bytes)})
        </a>
        {inlinePdfModal ? (
          <button
            type="button"
            className={cx(styles, 'bp-subtle-btn')}
            data-testid="member-book-read-cover"
            onClick={() => {
              onReadPdf({
                url: artifacts.cover_pdf_url,
                filename: coverFilename,
                title: 'Family Book — Wraparound Cover',
                subtitle: formatMeta.label,
              });
            }}
          >
            Preview Cover
          </button>
        ) : (
          <a
            href={artifacts.cover_pdf_url}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(styles, 'bp-subtle-link')}
            data-testid="member-book-read-cover"
          >
            Preview Cover
          </a>
        )}
        <a
          href={artifacts.cover_pdf_url}
          download={coverFilename}
          className={cx(styles, 'bp-subtle-link')}
          data-testid="member-book-download-cover"
        >
          Download Cover PDF ({formatFileSizeKb(artifacts.cover_bytes)})
        </a>
      </div>
    </div>
  );
};

export const BookSingleCompileSection: React.FC<{
  readonly selectedFormat: UiBookDownloadFormat;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly isArtifactsUpToDate?: boolean | undefined;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly activeArtifacts: UiBookCompileResponse['artifacts'] | null;
  readonly activePageCount: number | null;
  readonly onCompile: () => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  selectedFormat,
  canCompile,
  compiling,
  isArtifactsUpToDate = false,
  compileProgress,
  elapsedSeconds,
  activeArtifacts,
  activePageCount,
  onCompile,
  onReadPdf,
}) => {
  const formatMeta = getFormatMeta(selectedFormat);
  const actionVerb = compiling
    ? `Generating ${formatMeta.shortLabel}…`
    : activeArtifacts
      ? isArtifactsUpToDate
        ? 'Refresh Download Links'
        : `Rebuild ${formatMeta.shortLabel}`
      : `Generate ${formatMeta.shortLabel}`;

  return (
    <>
      {canCompile && (
        <div className={cx(styles, 'bp-actions-row')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, activeArtifacts ? 'wiki-btn-secondary' : 'wiki-btn-primary')}
            data-testid="member-book-compile-btn"
            disabled={compiling}
            onClick={onCompile}
          >
            {actionVerb}
          </button>
        </div>
      )}

      {compiling && compileProgress && (
        <BookCompileProgressPanel
          format={selectedFormat}
          progress={compileProgress}
          elapsedSeconds={elapsedSeconds}
        />
      )}

      {!compiling && activeArtifacts && (
        <BookDownloadArtifactsSection
          format={selectedFormat}
          artifacts={activeArtifacts}
          pageCount={activePageCount}
          onReadPdf={onReadPdf}
        />
      )}
    </>
  );
};

export const BookCompileErrorAlert: React.FC<{
  readonly selectedFormat: UiBookDownloadFormat;
  readonly compileError: string;
  readonly failedVolumeTitle?: string | null;
  readonly hasReadyVolumes?: boolean | undefined;
  readonly epubAvailable: boolean;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
}> = ({
  selectedFormat,
  compileError,
  failedVolumeTitle,
  hasReadyVolumes,
  epubAvailable,
  onSelectFormat,
}) => {
  const formatMeta = getFormatMeta(selectedFormat);
  const heading = failedVolumeTitle
    ? `Could not generate ${failedVolumeTitle} (${formatMeta.shortLabel})`
    : `Could not generate ${formatMeta.shortLabel}`;
  return (
    <div
      className={`${cx(wikiPanelStyles, 'wiki-status-banner is-error')} ${cx(styles, 'bp-error-panel')}`}
      role="alert"
    >
      <p className={cx(styles, 'bp-error-title')}>{heading}</p>
      <p className={cx(styles, 'bp-error-body')}>{compileError}</p>
      {hasReadyVolumes && (
        <p className={cx(styles, 'bp-error-body')}>
          Previously generated volumes remain ready to download above. Select &ldquo;Generate
          Remaining…&rdquo; to retry.
        </p>
      )}
      {selectedFormat !== 'epub' && epubAvailable && (
        <div className={cx(styles, 'bp-error-actions')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
            onClick={() => {
              onSelectFormat('epub');
            }}
          >
            Switch to Kindle EPUB 3.0
          </button>
        </div>
      )}
    </div>
  );
};
