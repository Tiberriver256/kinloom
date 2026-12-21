import type React from 'react';
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { Select } from '../../components/Select.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useRovingTabIndex } from '../../hooks/keyboardNav.js';
import type { UiBookPrebuiltResponse } from '../../lib/bookBackendModel.js';
import {
  UI_BOOK_DOWNLOAD_FORMATS,
  type UiBookCachedRender,
  type UiBookCompileProgress,
  type UiBookCompileProgressStage,
  type UiBookCompileResponse,
  type UiBookDownloadFormat,
  type UiBookMemberStatusResponse,
  type UiBookVolumePlan,
  type UiBookVolumePlanEntry,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';
import { PrebuiltBookEditionsSection } from './PrebuiltBookEditionsSection.js';

const LazyBookPdfReaderModal = lazyImport(() => import('./BookPdfReaderModal.js'));

function formatFileSizeKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 KB';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatElapsedTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function getFormatMeta(format: UiBookDownloadFormat) {
  return UI_BOOK_DOWNLOAD_FORMATS.find((f) => f.id === format) ?? UI_BOOK_DOWNLOAD_FORMATS[0];
}

function inferCachedFormat(cached: UiBookCachedRender): UiBookDownloadFormat {
  if (cached.format) {
    return cached.format;
  }
  if (cached.artifacts.epub_url) {
    return 'epub';
  }
  return cached.spec.trimPreset === 'us-letter-landscape' ? 'landscape-pdf' : 'portrait-pdf';
}

function resolveAvailableFormats(
  status: UiBookMemberStatusResponse,
  canCompile: boolean
): (typeof UI_BOOK_DOWNLOAD_FORMATS)[number][] {
  return UI_BOOK_DOWNLOAD_FORMATS.filter((fmt) => {
    if (!canCompile) {
      if (status.cached_renders_by_format) {
        return Boolean(status.cached_renders_by_format[fmt.id]);
      }
      return Boolean(status.cached_render && inferCachedFormat(status.cached_render) === fmt.id);
    }
    if (fmt.id === 'epub') {
      return status.epub_available !== false || Boolean(status.cached_renders_by_format?.epub);
    }
    return status.pdf_available || Boolean(status.cached_renders_by_format?.[fmt.id]);
  });
}

function resolveVolumePlanForFormat(
  status: UiBookMemberStatusResponse | null,
  formatId: UiBookDownloadFormat,
  branchId: string
): UiBookVolumePlan | null {
  if (!status) {
    return null;
  }
  const byFmt = status.volume_plans_by_format?.[formatId]?.[branchId];
  if (byFmt) {
    return byFmt;
  }
  if (formatId === 'epub') {
    return null;
  }
  const byBranch = status.volume_plans_by_branch?.[branchId];
  if (byBranch) {
    return byBranch;
  }
  return branchId === '' ? (status.volume_plan ?? null) : null;
}

function formatEditionBadgeLabel(
  status: UiBookMemberStatusResponse,
  formatId: UiBookDownloadFormat,
  branchId: string
): string {
  const plan = resolveVolumePlanForFormat(status, formatId, branchId);
  if (plan?.is_multi_volume && plan.total_volumes > 1) {
    return `${plan.total_volumes} volumes`;
  }
  if (formatId === 'epub') {
    return 'Single e-book';
  }
  return '1 volume';
}

function shouldRefreshVolumePlanOnError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { readonly code?: unknown }).code ?? '')
      : '';
  if (code === 'INVALID_VOLUME_NUMBER' || code === 'BOOK_TOO_LARGE') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /out of range|single-request PDF render limit/i.test(msg);
}

function formatBatchCompileLabel(params: {
  readonly compiling: boolean;
  readonly activeVolumeNumber: number | null;
  readonly totalVolumes: number;
  readonly remainingCount: number;
  readonly readyCount: number;
  readonly shortLabel: string;
}): string {
  if (params.compiling) {
    return params.activeVolumeNumber !== null
      ? `Generating Volume ${params.activeVolumeNumber} of ${params.totalVolumes}…`
      : `Generating ${params.shortLabel} Set…`;
  }
  if (params.remainingCount === 0) {
    return `Rebuild All ${params.totalVolumes} Volumes`;
  }
  if (params.readyCount > 0) {
    const noun = params.remainingCount === 1 ? 'Volume' : 'Volumes';
    return `Generate Remaining ${params.remainingCount} ${noun}`;
  }
  return `Generate All ${params.totalVolumes} Volumes`;
}

const PDF_PROGRESS_STEPS: readonly {
  readonly stage: UiBookCompileProgressStage;
  readonly label: string;
}[] = [
  { stage: 'checking_cache', label: 'Checking archive' },
  { stage: 'preparing_media', label: 'Photos & scans' },
  { stage: 'typesetting', label: 'Typesetting' },
  { stage: 'rendering_interior', label: 'Interior PDF' },
  { stage: 'rendering_cover', label: 'Cover PDF' },
  { stage: 'saving', label: 'Finalizing' },
];

const EPUB_PROGRESS_STEPS: readonly {
  readonly stage: UiBookCompileProgressStage;
  readonly label: string;
}[] = [
  { stage: 'checking_cache', label: 'Checking archive' },
  { stage: 'preparing_media', label: 'Photos & scans' },
  { stage: 'typesetting', label: 'Building EPUB' },
  { stage: 'saving', label: 'Finalizing' },
];

const BookCompileProgressPanel: React.FC<{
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
        <div className={cx(styles, 'bp-progress-fill')} style={{ width: `${clampedPercent}%` }} />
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

const BookDownloadArtifactsSection: React.FC<{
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

  return (
    <div className={cx(styles, 'bp-artifact-box')} data-testid="member-book-download-links">
      <p className={cx(styles, 'bp-artifact-meta')}>
        Ready to read or download ({formatMeta.label}
        {pageCount ? ` · ${pageCount} pages` : ''})
      </p>
      <div className={cx(styles, 'bp-download-links')}>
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
        <a
          href={artifacts.interior_pdf_url}
          download={interiorFilename}
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          data-testid="member-book-download-interior"
        >
          Download Interior PDF ({formatFileSizeKb(artifacts.interior_bytes)})
        </a>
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

type VolumeArtifactLookup = (
  volNumber: number
) => { readonly artifacts: UiBookCompileResponse['artifacts']; readonly pageCount: number | null } | null;

function formatVolumeCompileLabel(
  vol: UiBookVolumePlanEntry,
  isEpub: boolean,
  isActiveVolume: boolean
): string {
  const unit = isEpub ? `Volume ${vol.volume_number}` : `Vol. ${vol.roman_numeral}`;
  return isActiveVolume ? `Generating ${unit}…` : `Generate ${unit}`;
}

const BookVolumeCardActions: React.FC<{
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
        Volume {vol.volume_number} of {vol.total_volumes} ({formatFileSizeKb(ready.artifacts.epub_bytes ?? 0)}
        )
      </a>
    );
  }

  const formatMeta = getFormatMeta(format);
  const interiorFilename = `${filePrefix}-vol-${vol.volume_number}-interior.pdf`;
  const coverFilename = `${filePrefix}-vol-${vol.volume_number}-cover.pdf`;

  return (
    <>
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
      <a
        href={ready.artifacts.interior_pdf_url}
        download={interiorFilename}
        className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
        data-testid={`member-book-volume-${vol.volume_number}-download-interior`}
      >
        Download Interior ({formatFileSizeKb(ready.artifacts.interior_bytes)})
      </a>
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
      <a
        href={ready.artifacts.cover_pdf_url}
        download={coverFilename}
        className={cx(styles, 'bp-subtle-link')}
        data-testid={`member-book-volume-${vol.volume_number}-download-cover`}
      >
        Download Cover ({formatFileSizeKb(ready.artifacts.cover_bytes)})
      </a>
    </>
  );
};

const BookVolumeCard: React.FC<{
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

const BookVolumeRosterSection: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly volumePlan: UiBookVolumePlan;
  readonly canCompile: boolean;
  readonly compiling: boolean;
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
            : 'Automatically organized along natural lineage and generational boundaries so every volume prints and binds cleanly with its own cover, photo plates, gazetteer, endnotes, and index.'}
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

const BookKpiGrid: React.FC<{
  readonly readiness: NonNullable<UiBookMemberStatusResponse['readiness']>;
  readonly activeVolumePlan: UiBookVolumePlan | null;
  readonly activePageCount: number | null;
}> = ({ readiness, activeVolumePlan, activePageCount }) => {
  const includedPeople = activeVolumePlan ? activeVolumePlan.total_people_count : readiness.included_people;
  const estimatedPages =
    activePageCount ?? activeVolumePlan?.total_estimated_pages ?? readiness.estimated_pages;

  return (
    <div className={cx(styles, 'bp-kpi-grid')}>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>People Included</span>
        <strong className={cx(styles, 'bp-kpi-value')}>{includedPeople}</strong>
      </div>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>Estimated Pages</span>
        <strong className={cx(styles, 'bp-kpi-value')}>{estimatedPages}</strong>
      </div>
      <div className={cx(styles, 'bp-kpi-card')}>
        <span className={cx(styles, 'bp-kpi-label')}>Privacy Protection</span>
        <strong className={cx(styles, 'bp-kpi-value')}>
          {readiness.excluded_living_people} living redacted
        </strong>
      </div>
    </div>
  );
};

const BookFormatSelector: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly formatGroupId: string;
  readonly availableFormats: readonly (typeof UI_BOOK_DOWNLOAD_FORMATS)[number][];
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly compiling: boolean;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
}> = ({
  status,
  formatGroupId,
  availableFormats,
  selectedFormat,
  selectedBranchId,
  compiling,
  onSelectFormat,
}) => {
  const formatIds = useMemo(() => availableFormats.map((fmt) => fmt.id), [availableFormats]);
  const { getTabIndex, setItemRef, onKeyDown } = useRovingTabIndex({
    items: formatIds,
    activeId: selectedFormat,
    onSelect: onSelectFormat,
    orientation: 'both',
    disabled: compiling,
  });

  return (
    <div className={cx(styles, 'bp-field')}>
      <span id={formatGroupId} className={cx(styles, 'bp-label')}>
        Edition Format
      </span>
      <div
        role="radiogroup"
        aria-labelledby={formatGroupId}
        className={cx(styles, 'bp-format-group')}
        data-testid="member-book-format-group"
        onKeyDown={onKeyDown}
      >
        {availableFormats.map((fmt) => {
          const isSelected = fmt.id === selectedFormat;
          const badge = formatEditionBadgeLabel(status, fmt.id, selectedBranchId);
          return (
            <button
              key={fmt.id}
              ref={setItemRef(fmt.id)}
              type="button"
              role="radio"
              tabIndex={getTabIndex(fmt.id)}
              aria-checked={isSelected}
              disabled={compiling}
              data-testid={`member-book-format-${fmt.id}`}
              className={cx(
                styles,
                isSelected ? 'bp-format-option bp-format-option-active' : 'bp-format-option'
              )}
              onClick={() => {
                onSelectFormat(fmt.id);
              }}
            >
              <span className={cx(styles, 'bp-format-header')}>
                <span className={cx(styles, 'bp-format-title')}>{fmt.label}</span>
                <span className={cx(styles, 'bp-format-badge')}>{badge}</span>
              </span>
              <span className={cx(styles, 'bp-format-desc')}>{fmt.description}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

const BookSingleCompileSection: React.FC<{
  readonly selectedFormat: UiBookDownloadFormat;
  readonly canCompile: boolean;
  readonly compiling: boolean;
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
      ? `Rebuild ${formatMeta.shortLabel}`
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

const BookCompileErrorAlert: React.FC<{
  readonly selectedFormat: UiBookDownloadFormat;
  readonly compileError: string;
  readonly failedVolumeTitle?: string | null;
  readonly epubAvailable: boolean;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
}> = ({ selectedFormat, compileError, failedVolumeTitle, epubAvailable, onSelectFormat }) => {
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

function useBookCompileStatusAnnouncement(params: {
  readonly compiling: boolean;
  readonly stage: UiBookCompileProgressStage | null;
  readonly stageMessage: string | null;
  readonly compileError: string | null;
  readonly selectedFormat: UiBookDownloadFormat;
}): string {
  const { compiling, stage, stageMessage, compileError, selectedFormat } = params;
  const { message, announce, clear } = useStatusAnnouncement();
  const wasCompilingRef = useRef<boolean>(false);
  const lastStageRef = useRef<UiBookCompileProgressStage | null>(null);

  useEffect(() => {
    if (compiling) {
      wasCompilingRef.current = true;
      if (stage && stage !== lastStageRef.current && stageMessage) {
        lastStageRef.current = stage;
        announce(stageMessage);
      }
      return;
    }
    if (wasCompilingRef.current) {
      wasCompilingRef.current = false;
      lastStageRef.current = null;
      if (compileError) {
        clear();
      } else {
        const formatMeta = getFormatMeta(selectedFormat);
        announce(`${formatMeta.label} ready to download.`);
      }
    }
  }, [compiling, stage, stageMessage, compileError, selectedFormat, announce, clear]);

  return message;
}

const BookDownloadReadyBody: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly formatGroupId: string;
  readonly branchSelectId: string;
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly activeVolumePlan: UiBookVolumePlan | null;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly activeVolumeNumber: number | null;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly compileError: string | null;
  readonly failedVolumeTitle: string | null;
  readonly activeArtifacts: UiBookCompileResponse['artifacts'] | null;
  readonly activePageCount: number | null;
  readonly getVolumeArtifacts: VolumeArtifactLookup;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
  readonly onSelectBranch: (branchId: string) => void;
  readonly onCompile: () => void;
  readonly onCompileVolume: (volNumber: number) => void;
  readonly onCompileAllVolumes: () => void;
  readonly onReadPdf: (selection: BookPdfReaderSelection) => void;
}> = ({
  status,
  formatGroupId,
  branchSelectId,
  selectedFormat,
  selectedBranchId,
  activeVolumePlan,
  canCompile,
  compiling,
  activeVolumeNumber,
  compileProgress,
  elapsedSeconds,
  compileError,
  failedVolumeTitle,
  activeArtifacts,
  activePageCount,
  getVolumeArtifacts,
  onSelectFormat,
  onSelectBranch,
  onCompile,
  onCompileVolume,
  onCompileAllVolumes,
  onReadPdf,
}) => {
  const availableFormats = resolveAvailableFormats(status, canCompile);
  const isMultiVolume = Boolean(activeVolumePlan?.is_multi_volume && activeVolumePlan.volumes.length > 1);
  const epubAvailable = availableFormats.some((fmt) => fmt.id === 'epub');
  const compileStatusAnnouncement = useBookCompileStatusAnnouncement({
    compiling,
    stage: compileProgress?.stage ?? null,
    stageMessage: compileProgress?.message ?? null,
    compileError,
    selectedFormat,
  });

  return (
    <>
      <StatusAnnouncer message={compileStatusAnnouncement} />
      {status.readiness && (
        <BookKpiGrid
          readiness={status.readiness}
          activeVolumePlan={activeVolumePlan}
          activePageCount={activePageCount}
        />
      )}

      {availableFormats.length > 1 && (
        <BookFormatSelector
          status={status}
          formatGroupId={formatGroupId}
          availableFormats={availableFormats}
          selectedFormat={selectedFormat}
          selectedBranchId={selectedBranchId}
          compiling={compiling}
          onSelectFormat={onSelectFormat}
        />
      )}

      {canCompile && status.branches.length > 0 && (
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={branchSelectId} className={cx(styles, 'bp-label')}>
            Family Branch
          </label>
          <Select
            id={branchSelectId}
            disabled={compiling}
            value={selectedBranchId}
            onChange={(e) => {
              onSelectBranch(e.target.value);
            }}
          >
            <option value="">All Branches (Complete Archive)</option>
            {status.branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.label}
              </option>
            ))}
          </Select>
        </div>
      )}

      {isMultiVolume && activeVolumePlan ? (
        <BookVolumeRosterSection
          format={selectedFormat}
          volumePlan={activeVolumePlan}
          canCompile={canCompile}
          compiling={compiling}
          activeVolumeNumber={activeVolumeNumber}
          compileProgress={compileProgress}
          elapsedSeconds={elapsedSeconds}
          getVolumeArtifacts={getVolumeArtifacts}
          onCompileVolume={onCompileVolume}
          onCompileAllVolumes={onCompileAllVolumes}
          onReadPdf={onReadPdf}
        />
      ) : (
        <BookSingleCompileSection
          selectedFormat={selectedFormat}
          canCompile={canCompile}
          compiling={compiling}
          compileProgress={compileProgress}
          elapsedSeconds={elapsedSeconds}
          activeArtifacts={activeArtifacts}
          activePageCount={activePageCount}
          onCompile={onCompile}
          onReadPdf={onReadPdf}
        />
      )}

      {compileError && (
        <BookCompileErrorAlert
          selectedFormat={selectedFormat}
          compileError={compileError}
          failedVolumeTitle={failedVolumeTitle}
          epubAvailable={epubAvailable}
          onSelectFormat={onSelectFormat}
        />
      )}
    </>
  );
};

function resolveInitialMemberFormat(res: UiBookMemberStatusResponse): UiBookDownloadFormat {
  if (!res.pdf_available && res.epub_available) {
    return 'epub';
  }
  if (res.cached_renders_by_format?.['portrait-pdf']) {
    return 'portrait-pdf';
  }
  if (res.cached_render) {
    return inferCachedFormat(res.cached_render);
  }
  return 'portrait-pdf';
}

function useBookDownloadController() {
  const { client } = useBookPublishingContext();
  const [prebuilt, setPrebuilt] = useState<UiBookPrebuiltResponse | null>(null);
  const [status, setStatus] = useState<UiBookMemberStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<UiBookDownloadFormat>('portrait-pdf');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [compiling, setCompiling] = useState<boolean>(false);
  const [activeVolumeNumber, setActiveVolumeNumber] = useState<number | null>(null);
  const [compileProgress, setCompileProgress] = useState<UiBookCompileProgress | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [compiledByKey, setCompiledByKey] = useState<Record<string, UiBookCompileResponse>>({});
  const [compileError, setCompileError] = useState<string | null>(null);
  const [failedVolumeTitle, setFailedVolumeTitle] = useState<string | null>(null);

  const loadMemberStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const reqOpts = signal ? { signal } : {};
        const prebuiltRes = client.getPrebuiltManifest
          ? await client.getPrebuiltManifest(reqOpts).catch(() => null)
          : null;
        if (signal?.aborted) {
          return;
        }
        if (prebuiltRes) {
          setPrebuilt(prebuiltRes);
          setStatus(null);
          return;
        }
        setPrebuilt(null);
        const res = client.getMemberStatus ? await client.getMemberStatus(reqOpts) : null;
        if (!signal?.aborted) {
          setStatus(res);
          if (res) {
            setSelectedFormat(resolveInitialMemberFormat(res));
          }
        }
      } catch (err) {
        if (!signal?.aborted) {
          setLoadError(err instanceof Error ? err.message : 'Unable to check book availability.');
        }
      } finally {
        setLoading(false);
      }
    },
    [client]
  );

  const refreshMemberStatusSilently = useCallback(async (): Promise<void> => {
    if (!client.getMemberStatus) {
      return;
    }
    try {
      const res = await client.getMemberStatus({});
      if (res) {
        setStatus(res);
      }
    } catch {
      // Preserve existing status and volume cards if background resync fails.
    }
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    void loadMemberStatus(controller.signal);
    return (): void => {
      controller.abort();
    };
  }, [loadMemberStatus]);

  useEffect(() => {
    if (!compiling) {
      return;
    }
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return (): void => {
      window.clearInterval(timer);
    };
  }, [compiling]);

  const activeVolumePlan = resolveVolumePlanForFormat(status, selectedFormat, selectedBranchId);

  const compileKey = `${selectedFormat}::${selectedBranchId}`;
  const compiled = compiledByKey[compileKey] ?? null;

  const getVolumeArtifacts = useCallback<VolumeArtifactLookup>(
    (volNumber: number) => {
      const volKey = `${selectedFormat}::${selectedBranchId}::vol-${volNumber}`;
      const fresh = compiledByKey[volKey];
      if (fresh) {
        return {
          artifacts: fresh.artifacts,
          pageCount: fresh.report.counts.finalPageCount,
        };
      }
      const cached = status?.cached_renders_by_volume?.[volKey];
      if (cached) {
        return {
          artifacts: cached.artifacts,
          pageCount: cached.report.counts.finalPageCount,
        };
      }
      return null;
    },
    [compiledByKey, selectedBranchId, selectedFormat, status]
  );

  const handleCompile = useCallback(async (): Promise<void> => {
    if (!client.compileMemberBook) {
      return;
    }
    setCompiling(true);
    setActiveVolumeNumber(null);
    setCompileError(null);
    setFailedVolumeTitle(null);
    setCompileProgress({
      stage: 'checking_cache',
      percent: 5,
      message: 'Preparing your book…',
    });
    try {
      const res = await client.compileMemberBook(
        {
          format: selectedFormat,
          ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
        },
        {
          onProgress: (evt) => {
            setCompileProgress(evt);
          },
        }
      );
      if ((res.total_volumes ?? 1) > 1 && res.volume_number) {
        const volKey = `${selectedFormat}::${selectedBranchId}::vol-${res.volume_number}`;
        setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
        void refreshMemberStatusSilently();
      } else {
        setCompiledByKey((prev) => ({ ...prev, [compileKey]: res }));
      }
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : 'Could not generate the family book.');
      if (shouldRefreshVolumePlanOnError(err)) {
        void refreshMemberStatusSilently();
      }
    } finally {
      setCompiling(false);
      setCompileProgress(null);
    }
  }, [client, compileKey, refreshMemberStatusSilently, selectedBranchId, selectedFormat]);

  const handleCompileVolume = useCallback(
    async (volumeNumber: number): Promise<void> => {
      if (!client.compileMemberBook) {
        return;
      }
      const plannedTitle =
        activeVolumePlan?.volumes.find((v) => v.volume_number === volumeNumber)?.title ??
        `Volume ${volumeNumber}`;
      setCompiling(true);
      setActiveVolumeNumber(volumeNumber);
      setCompileError(null);
      setFailedVolumeTitle(null);
      setCompileProgress({
        stage: 'checking_cache',
        percent: 5,
        message: `Preparing ${plannedTitle}…`,
      });
      try {
        const res = await client.compileMemberBook(
          {
            format: selectedFormat,
            ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
            volumeNumber,
          },
          {
            onProgress: (evt) => {
              setCompileProgress(evt);
            },
          }
        );
        const volKey = `${selectedFormat}::${selectedBranchId}::vol-${volumeNumber}`;
        setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
        if (
          res.total_volumes !== undefined &&
          activeVolumePlan &&
          res.total_volumes !== activeVolumePlan.total_volumes
        ) {
          void refreshMemberStatusSilently();
        }
      } catch (err) {
        setFailedVolumeTitle(plannedTitle);
        setCompileError(err instanceof Error ? err.message : `Could not generate ${plannedTitle}.`);
        if (shouldRefreshVolumePlanOnError(err)) {
          void refreshMemberStatusSilently();
        }
      } finally {
        setCompiling(false);
        setActiveVolumeNumber(null);
        setCompileProgress(null);
      }
    },
    [activeVolumePlan, client, refreshMemberStatusSilently, selectedBranchId, selectedFormat]
  );

  const handleCompileAllVolumes = useCallback(async (): Promise<void> => {
    const compileFn = client.compileMemberBook;
    if (!compileFn || !activeVolumePlan) {
      return;
    }
    const pendingVolumes = activeVolumePlan.volumes.filter((v) => !getVolumeArtifacts(v.volume_number));
    const queue = pendingVolumes.length > 0 ? pendingVolumes : activeVolumePlan.volumes;
    let currentVolumeTitle: string | null = null;
    let planMismatchDetected = false;

    const compileSequentially = async (idx: number): Promise<void> => {
      const vol = queue[idx];
      if (!vol) {
        return;
      }
      currentVolumeTitle = vol.title;
      setActiveVolumeNumber(vol.volume_number);
      setElapsedSeconds(0);
      setCompileProgress({
        stage: 'checking_cache',
        percent: 5,
        message: `${vol.title} · Checking archive…`,
      });
      const res = await compileFn(
        {
          format: selectedFormat,
          ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
          volumeNumber: vol.volume_number,
        },
        {
          onProgress: (evt) => {
            setCompileProgress(evt);
          },
        }
      );
      if (res.total_volumes !== undefined && res.total_volumes !== activeVolumePlan.total_volumes) {
        planMismatchDetected = true;
      }
      const volKey = `${selectedFormat}::${selectedBranchId}::vol-${vol.volume_number}`;
      setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
      if (planMismatchDetected) {
        return;
      }
      await compileSequentially(idx + 1);
    };

    setCompiling(true);
    setCompileError(null);
    setFailedVolumeTitle(null);
    try {
      await compileSequentially(0);
      if (planMismatchDetected) {
        void refreshMemberStatusSilently();
      }
    } catch (err) {
      setFailedVolumeTitle(currentVolumeTitle);
      setCompileError(err instanceof Error ? err.message : 'Could not complete the volume set.');
      if (shouldRefreshVolumePlanOnError(err)) {
        void refreshMemberStatusSilently();
      }
    } finally {
      setCompiling(false);
      setActiveVolumeNumber(null);
      setCompileProgress(null);
    }
  }, [
    activeVolumePlan,
    client,
    getVolumeArtifacts,
    refreshMemberStatusSilently,
    selectedBranchId,
    selectedFormat,
  ]);

  const cachedForSelectedFormat: UiBookCachedRender | null = (() => {
    if (selectedBranchId !== '' || !status) {
      return null;
    }
    const fromMap = status.cached_renders_by_format?.[selectedFormat];
    if (fromMap) {
      return fromMap;
    }
    if (status.cached_render && inferCachedFormat(status.cached_render) === selectedFormat) {
      return status.cached_render;
    }
    return null;
  })();

  const activeArtifacts = compiled?.artifacts ?? cachedForSelectedFormat?.artifacts ?? null;
  const activePageCount =
    compiled?.report.counts.finalPageCount ??
    cachedForSelectedFormat?.report.counts.finalPageCount ??
    activeVolumePlan?.total_estimated_pages ??
    status?.readiness?.estimated_pages ??
    null;

  return {
    prebuilt,
    status,
    loading,
    loadError,
    selectedFormat,
    selectedBranchId,
    activeVolumePlan,
    canCompile: Boolean(client.compileMemberBook),
    compiling,
    activeVolumeNumber,
    compileProgress,
    elapsedSeconds,
    compileError,
    failedVolumeTitle,
    activeArtifacts,
    activePageCount,
    getVolumeArtifacts,
    selectFormat: (format: UiBookDownloadFormat) => {
      setSelectedFormat(format);
      setCompileError(null);
      setFailedVolumeTitle(null);
    },
    selectBranch: (branchId: string) => {
      setSelectedBranchId(branchId);
      setCompileError(null);
      setFailedVolumeTitle(null);
    },
    handleCompile,
    handleCompileVolume,
    handleCompileAllVolumes,
  };
}

/**
 * Member-facing Family Book download page (`/books`).
 * Lets any archive viewer or editor compile and download privacy-redacted editions
 * in Portrait Print PDF, Landscape Monograph PDF, or Kindle / E-Reader (EPUB 3.0),
 * automatically organizing oversized PDF archives into balanced print volumes with
 * live stage-by-stage progress streaming.
 */
export const BookDownloadPage: React.FC = () => {
  const archiveData = useOptionalArchiveData();
  const idPrefix = useId();
  const formatGroupId = `${idPrefix}-format`;
  const branchSelectId = `${idPrefix}-branch`;
  const ctrl = useBookDownloadController();
  const archiveTitle = archiveData?.siteConfig.site.title ?? 'Family Archive';
  const [pdfReaderSelection, setPdfReaderSelection] = useState<BookPdfReaderSelection | null>(null);
  const handleOpenPdfReader = useCallback((selection: BookPdfReaderSelection) => {
    setPdfReaderSelection(selection);
  }, []);
  const handleClosePdfReader = useCallback(() => {
    setPdfReaderSelection(null);
  }, []);

  const anyFormatAvailable = Boolean(ctrl.status?.pdf_available || ctrl.status?.epub_available);
  const isPrivateEdition = ctrl.prebuilt?.manifest?.edition === 'private';

  const renderBody = (): React.ReactNode => {
    if (ctrl.loading) {
      return (
        <p role="status" className={cx(styles, 'bp-subtitle')}>
          Checking family book readiness…
        </p>
      );
    }
    if (ctrl.loadError) {
      return (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>{ctrl.loadError}</p>
        </div>
      );
    }
    if (ctrl.prebuilt) {
      return (
        <PrebuiltBookEditionsSection
          prebuilt={ctrl.prebuilt}
          archiveTitle={archiveTitle}
          onReadPdf={handleOpenPdfReader}
        />
      );
    }
    if (!anyFormatAvailable || !ctrl.status) {
      return (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner')} role="status">
          <p>
            PDF book generation has not been enabled by your archive administrator yet. Ask an archive
            administrator to enable PDF rendering in Site Administration.
          </p>
        </div>
      );
    }
    return (
      <BookDownloadReadyBody
        status={ctrl.status}
        formatGroupId={formatGroupId}
        branchSelectId={branchSelectId}
        selectedFormat={ctrl.selectedFormat}
        selectedBranchId={ctrl.selectedBranchId}
        activeVolumePlan={ctrl.activeVolumePlan}
        canCompile={ctrl.canCompile}
        compiling={ctrl.compiling}
        activeVolumeNumber={ctrl.activeVolumeNumber}
        compileProgress={ctrl.compileProgress}
        elapsedSeconds={ctrl.elapsedSeconds}
        compileError={ctrl.compileError}
        failedVolumeTitle={ctrl.failedVolumeTitle}
        activeArtifacts={ctrl.activeArtifacts}
        activePageCount={ctrl.activePageCount}
        getVolumeArtifacts={ctrl.getVolumeArtifacts}
        onSelectFormat={ctrl.selectFormat}
        onSelectBranch={ctrl.selectBranch}
        onCompile={() => {
          void ctrl.handleCompile();
        }}
        onCompileVolume={(volNum) => {
          void ctrl.handleCompileVolume(volNum);
        }}
        onCompileAllVolumes={() => {
          void ctrl.handleCompileAllVolumes();
        }}
        onReadPdf={handleOpenPdfReader}
      />
    );
  };

  return (
    <div>
      {archiveData && <ExplorerTopBar />}
      <ArchivalPageShell data-testid="member-book-download-page">
        <ArchivalBanner>
          <div className={cx(styles, 'bp-banner-row')}>
            <div className={cx(styles, 'bp-banner-copy')}>
              <h1>Family Book</h1>
              <p>
                Read in your browser or download Portrait Print PDF, Landscape Monograph PDF, and Kindle EPUB
                editions of {archiveTitle}.{' '}
                {isPrivateEdition
                  ? "Private Family Edition includes living relatives' names, birth years, and family ties only."
                  : 'Living relatives are automatically redacted for privacy.'}
              </p>
            </div>
            <div className={cx(styles, 'bp-banner-actions')}>
              <SharePageButton pageTitle="Family Book" isLiving={false} />
            </div>
          </div>
        </ArchivalBanner>
        <section className={cx(layoutStyles, 'place-map-box')} aria-busy={ctrl.loading || ctrl.compiling}>
          {renderBody()}
        </section>
      </ArchivalPageShell>
      {pdfReaderSelection && (
        <Suspense fallback={null}>
          <LazyBookPdfReaderModal selection={pdfReaderSelection} onClose={handleClosePdfReader} />
        </Suspense>
      )}
      {archiveData && <KinloomFooter />}
    </div>
  );
};
