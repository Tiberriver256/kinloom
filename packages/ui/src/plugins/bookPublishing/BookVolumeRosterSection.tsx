import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import type {
  UiBookCompileProgress,
  UiBookDownloadFormat,
  UiBookVolumePlan,
  UiBookVolumePlanEntry,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import { BookCompileProgressPanel } from './BookDownloadArtifactsSection.js';
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';
import {
  formatBatchCompileLabel,
  formatFileSizeKb,
  formatVolumeCompileLabel,
  getFormatMeta,
  supportsInlineBookPdfModal,
  type VolumeArtifactLookup,
} from './bookDownloadHelpers.js';

export const BookVolumeCardActions: React.FC<{
  readonly vol: UiBookVolumePlanEntry;
  readonly format: UiBookDownloadFormat;
  readonly filePrefix: string;
  readonly displayPages: number;
  readonly ready: ReturnType<VolumeArtifactLookup>;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly isActiveVolume: boolean;
  readonly onCompileVolume: (volNumber: number) => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  vol,
  format,
  filePrefix,
  displayPages,
  ready,
  canCompile,
  compiling,
  isActiveVolume,
  onCompileVolume,
  onReadPdf,
}) => {
  const isEpub = format === 'epub';
  if (!ready) {
    if (!canCompile) {
      return null;
    }
    return (
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
        data-testid={`member-book-volume-${vol.volume_number}-compile-btn`}
        disabled={compiling}
        onClick={() => {
          onCompileVolume(vol.volume_number);
        }}
      >
        {formatVolumeCompileLabel(vol, isEpub, isActiveVolume)}
      </button>
    );
  }

  if (isEpub && ready.artifacts.epub_url) {
    const epubFilename = `kinloom-family-book-vol-${String(vol.volume_number).padStart(2, '0')}.epub`;
    return (
      <a
        href={ready.artifacts.epub_url}
        download={epubFilename}
        className={cx(wikiChromeStyles, 'wiki-btn-primary')}
        data-testid={`member-book-volume-${vol.volume_number}-download-epub`}
      >
        Download EPUB Vol. {vol.volume_number} of {vol.total_volumes} (
        {formatFileSizeKb(ready.artifacts.epub_bytes ?? 0)})
      </a>
    );
  }

  const formatMeta = getFormatMeta(format);
  const interiorFilename = `${filePrefix}-vol-${vol.volume_number}-interior.pdf`;
  const coverFilename = `${filePrefix}-vol-${vol.volume_number}-cover.pdf`;
  const inlinePdfModal = supportsInlineBookPdfModal();

  return (
    <>
      {inlinePdfModal ? (
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          data-testid={`member-book-volume-${vol.volume_number}-read-interior`}
          onClick={() => {
            onReadPdf({
              url: ready.artifacts.interior_pdf_url,
              filename: interiorFilename,
              title: vol.title,
              subtitle: `${formatMeta.label} · ${displayPages} pages`,
            });
          }}
        >
          Read in browser
        </button>
      ) : (
        <a
          href={ready.artifacts.interior_pdf_url}
          target="_blank"
          rel="noopener noreferrer"
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          data-testid={`member-book-volume-${vol.volume_number}-read-interior`}
        >
          Read in browser
        </a>
      )}
      <a
        href={ready.artifacts.interior_pdf_url}
        download={interiorFilename}
        className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
        data-testid={`member-book-volume-${vol.volume_number}-download-interior`}
      >
        Download Interior PDF ({formatFileSizeKb(ready.artifacts.interior_bytes)})
      </a>
      {inlinePdfModal ? (
        <button
          type="button"
          className={cx(styles, 'bp-subtle-btn')}
          data-testid={`member-book-volume-${vol.volume_number}-read-cover`}
          onClick={() => {
            onReadPdf({
              url: ready.artifacts.cover_pdf_url,
              filename: coverFilename,
              title: `${vol.title} — Wraparound Cover`,
              subtitle: formatMeta.label,
            });
          }}
        >
          Preview Cover
        </button>
      ) : (
        <a
          href={ready.artifacts.cover_pdf_url}
          target="_blank"
          rel="noopener noreferrer"
          className={cx(styles, 'bp-subtle-link')}
          data-testid={`member-book-volume-${vol.volume_number}-read-cover`}
        >
          Preview Cover
        </a>
      )}
      <a
        href={ready.artifacts.cover_pdf_url}
        download={coverFilename}
        className={cx(styles, 'bp-subtle-link')}
        data-testid={`member-book-volume-${vol.volume_number}-download-cover`}
      >
        Download Cover PDF ({formatFileSizeKb(ready.artifacts.cover_bytes)})
      </a>
    </>
  );
};

export const BookVolumeCard: React.FC<{
  readonly vol: UiBookVolumePlanEntry;
  readonly format: UiBookDownloadFormat;
  readonly filePrefix: string;
  readonly ready: ReturnType<VolumeArtifactLookup>;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly isActiveVolume: boolean;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly onCompileVolume: (volNumber: number) => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  vol,
  format,
  filePrefix,
  ready,
  canCompile,
  compiling,
  isActiveVolume,
  compileProgress,
  elapsedSeconds,
  onCompileVolume,
  onReadPdf,
}) => {
  const isEpub = format === 'epub';
  const displayPages = ready?.pageCount ?? vol.estimated_pages;
  return (
    <li
      className={cx(styles, ready ? 'bp-volume-card bp-volume-card-ready' : 'bp-volume-card')}
      data-testid={`member-book-volume-${vol.volume_number}`}
    >
      <div className={cx(styles, 'bp-volume-card-header')}>
        <h3 className={cx(styles, 'bp-volume-card-title')}>{vol.title}</h3>
        <div className={cx(styles, 'bp-volume-card-meta')}>
          {!isEpub && (
            <span className={cx(styles, 'bp-volume-pill')}>
              {ready ? `${displayPages} pages` : `~${displayPages} pages`}
            </span>
          )}
          <span className={cx(styles, 'bp-volume-pill')}>{vol.people_count} people</span>
          {ready && <span className={cx(styles, 'bp-volume-pill bp-volume-pill-ready')}>Ready</span>}
        </div>
      </div>

      {vol.subtitle && <p className={cx(styles, 'bp-volume-card-subtitle')}>{vol.subtitle}</p>}

      {isActiveVolume && compileProgress && (
        <BookCompileProgressPanel
          format={format}
          progress={compileProgress}
          elapsedSeconds={elapsedSeconds}
        />
      )}

      <div className={cx(styles, 'bp-volume-card-actions')}>
        <BookVolumeCardActions
          vol={vol}
          format={format}
          filePrefix={filePrefix}
          displayPages={displayPages}
          ready={ready}
          canCompile={canCompile}
          compiling={compiling}
          isActiveVolume={isActiveVolume}
          onCompileVolume={onCompileVolume}
          onReadPdf={onReadPdf}
        />
      </div>
    </li>
  );
};

export const BookVolumeRosterSection: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly volumePlan: UiBookVolumePlan;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly isUpToDate?: boolean | undefined;
  readonly activeVolumeNumber: number | null;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly getVolumeArtifacts: VolumeArtifactLookup;
  readonly onCompileVolume: (volNumber: number) => void;
  readonly onCompileAllVolumes: () => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  format,
  volumePlan,
  canCompile,
  compiling,
  isUpToDate = false,
  activeVolumeNumber,
  compileProgress,
  elapsedSeconds,
  getVolumeArtifacts,
  onCompileVolume,
  onCompileAllVolumes,
  onReadPdf,
}) => {
  const formatMeta = getFormatMeta(format);
  const filePrefix = format === 'landscape-pdf' ? 'kinloom-landscape-monograph' : 'kinloom-portrait-book';
  const readyCount = volumePlan.volumes.filter((v) => Boolean(getVolumeArtifacts(v.volume_number))).length;
  const remainingCount = volumePlan.volumes.length - readyCount;
  const batchButtonLabel = formatBatchCompileLabel({
    compiling,
    activeVolumeNumber,
    totalVolumes: volumePlan.total_volumes,
    remainingCount,
    readyCount,
    shortLabel: formatMeta.shortLabel,
    isUpToDate,
  });

  return (
    <div className={cx(styles, 'bp-volume-section')} data-testid="member-book-volume-roster">
      <div className={cx(styles, 'bp-volume-summary')}>
        <p className={cx(styles, 'bp-volume-summary-title')}>
          {format === 'epub'
            ? `${volumePlan.total_volumes}-Volume E-Book Set`
            : `${volumePlan.total_volumes}-Volume Print Set · ~${volumePlan.total_estimated_pages} pages total`}
        </p>
        <p className={cx(styles, 'bp-volume-summary-desc')}>
          {format === 'epub'
            ? 'Each volume stays under 50 MB for the Send to Kindle app and Apple Books. Send them one at a time.'
            : 'Automatically organized chronologically across generations (keeping spouses together) so each volume prints and binds cleanly with its own cover, photo plates, gazetteer, endnotes, and index.'}
        </p>
      </div>

      {canCompile && (
        <div className={cx(styles, 'bp-actions-row')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, remainingCount === 0 ? 'wiki-btn-secondary' : 'wiki-btn-primary')}
            data-testid="member-book-compile-all-btn"
            disabled={compiling}
            onClick={onCompileAllVolumes}
          >
            {batchButtonLabel}
          </button>
        </div>
      )}

      <ol className={cx(styles, 'bp-volume-list')}>
        {volumePlan.volumes.map((vol) => (
          <BookVolumeCard
            key={vol.volume_key}
            vol={vol}
            format={format}
            filePrefix={filePrefix}
            ready={getVolumeArtifacts(vol.volume_number)}
            canCompile={canCompile}
            compiling={compiling}
            isActiveVolume={compiling && activeVolumeNumber === vol.volume_number}
            compileProgress={compileProgress}
            elapsedSeconds={elapsedSeconds}
            onCompileVolume={onCompileVolume}
            onReadPdf={onReadPdf}
          />
        ))}
      </ol>
    </div>
  );
};
