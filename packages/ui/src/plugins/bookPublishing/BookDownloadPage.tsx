import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import {
  UI_BOOK_DOWNLOAD_FORMATS,
  type UiBookCachedRender,
  type UiBookCompileProgress,
  type UiBookCompileProgressStage,
  type UiBookCompileResponse,
  type UiBookDownloadFormat,
  type UiBookMemberStatusResponse,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';

function formatFileSizeKb(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatElapsedSeconds(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function inferCachedFormat(cached: UiBookCachedRender): UiBookDownloadFormat {
  if (cached.format) {
    return cached.format;
  }
  if (cached.artifacts.epub_url && !cached.artifacts.interior_pdf_url) {
    return 'epub';
  }
  return cached.spec.trimPreset === 'quarto-8.5x11' || cached.spec.trimPreset === 'trade-6x9'
    ? 'portrait-pdf'
    : 'landscape-pdf';
}

function getFormatMeta(format: UiBookDownloadFormat) {
  return UI_BOOK_DOWNLOAD_FORMATS.find((f) => f.id === format) ?? UI_BOOK_DOWNLOAD_FORMATS[0];
}

const PDF_PROGRESS_STEPS: readonly { readonly id: UiBookCompileProgressStage; readonly label: string }[] = [
  { id: 'checking_cache', label: 'Archive & Privacy' },
  { id: 'preparing_media', label: 'Photos & Scans' },
  { id: 'typesetting', label: 'Typesetting' },
  { id: 'rendering_interior', label: 'Interior PDF' },
  { id: 'rendering_cover', label: 'Cover PDF' },
  { id: 'saving', label: 'Saving' },
];

const EPUB_PROGRESS_STEPS: readonly { readonly id: UiBookCompileProgressStage; readonly label: string }[] = [
  { id: 'checking_cache', label: 'Archive & Privacy' },
  { id: 'typesetting', label: 'Building Chapters' },
  { id: 'saving', label: 'Packaging EPUB' },
];

const BookCompileProgressPanel: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly progress: UiBookCompileProgress;
  readonly elapsedSeconds: number;
}> = ({ format, progress, elapsedSeconds }) => {
  const steps = format === 'epub' ? EPUB_PROGRESS_STEPS : PDF_PROGRESS_STEPS;
  const activeIdx = Math.max(
    0,
    steps.findIndex((s) => s.id === progress.stage)
  );
  const clampedPct = Math.max(4, Math.min(99, Math.round(progress.percent)));

  return (
    <div
      className={cx(styles, 'bp-progress-card')}
      data-testid="member-book-progress"
      role="status"
      aria-live="polite"
    >
      <div className={cx(styles, 'bp-progress-header')}>
        <p className={cx(styles, 'bp-progress-message')}>{progress.message}</p>
        <span className={cx(styles, 'bp-progress-meta')}>
          {clampedPct}% · {formatElapsedSeconds(elapsedSeconds)}
        </span>
      </div>
      <div
        className={cx(styles, 'bp-progress-track')}
        role="progressbar"
        aria-label="Book generation progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clampedPct}
      >
        <div className={cx(styles, 'bp-progress-fill')} style={{ width: `${clampedPct}%` }} />
      </div>
      <ol className={cx(styles, 'bp-progress-steps')}>
        {steps.map((step, idx) => {
          const isDone = idx < activeIdx;
          const isActive = idx === activeIdx;
          const cls = isDone ? 'bp-progress-step-done' : isActive ? 'bp-progress-step-active' : '';
          const glyph = isDone ? '✓' : isActive ? '●' : '○';
          return (
            <li key={step.id} className={cls ? cx(styles, cls) : undefined}>
              {glyph} {step.label}
            </li>
          );
        })}
      </ol>
      {elapsedSeconds >= 4 && (
        <p className={cx(styles, 'bp-subtitle')}>
          Large archival books with many photographs can take 15–45 seconds. Once built, your edition is
          cached for instant download next time.
        </p>
      )}
    </div>
  );
};

const BookDownloadArtifactsSection: React.FC<{
  readonly format: UiBookDownloadFormat;
  readonly artifacts: UiBookCompileResponse['artifacts'];
  readonly pageCount: number | null;
}> = ({ format, artifacts, pageCount }) => {
  const isEpub = format === 'epub' || Boolean(artifacts.epub_url && !artifacts.interior_pdf_url);
  if (isEpub && artifacts.epub_url) {
    return (
      <div
        className={cx(styles, 'bp-compiled-preview')}
        data-testid="member-book-download-links"
        role="region"
        aria-label="Downloadable Kindle EPUB book file"
      >
        <p className={cx(styles, 'bp-subtitle')}>
          Your Kindle / E-Reader edition (EPUB 3.0) is ready to download.
        </p>
        <div className={cx(styles, 'bp-actions-row')}>
          <a
            href={artifacts.epub_url}
            download="family-book-kindle.epub"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            data-testid="member-book-download-epub"
          >
            Download Kindle EPUB ({formatFileSizeKb(artifacts.epub_bytes ?? 0)})
          </a>
        </div>
      </div>
    );
  }

  const label = format === 'portrait-pdf' ? 'Portrait Print PDF' : 'Landscape Monograph PDF';
  const filePrefix = format === 'portrait-pdf' ? 'family-book-portrait' : 'family-book-landscape';
  return (
    <div
      className={cx(styles, 'bp-compiled-preview')}
      data-testid="member-book-download-links"
      role="region"
      aria-label="Downloadable PDF book files"
    >
      <p className={cx(styles, 'bp-subtitle')}>
        Your {label} is ready to download
        {pageCount ? ` (${pageCount} pages)` : ''}.
      </p>
      <div className={cx(styles, 'bp-actions-row')}>
        <a
          href={artifacts.interior_pdf_url}
          download={`${filePrefix}-interior.pdf`}
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          data-testid="member-book-download-interior"
        >
          Download Interior PDF ({formatFileSizeKb(artifacts.interior_bytes)})
        </a>
        <a
          href={artifacts.cover_pdf_url}
          download={`${filePrefix}-cover.pdf`}
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          data-testid="member-book-download-cover"
        >
          Download Cover PDF ({formatFileSizeKb(artifacts.cover_bytes)})
        </a>
      </div>
    </div>
  );
};

const BookDownloadReadyBody: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly formatGroupId: string;
  readonly branchSelectId: string;
  readonly selectedFormat: UiBookDownloadFormat;
  readonly selectedBranchId: string;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly compileProgress: UiBookCompileProgress | null;
  readonly elapsedSeconds: number;
  readonly compileError: string | null;
  readonly activeArtifacts: UiBookCompileResponse['artifacts'] | null;
  readonly activePageCount: number | null;
  readonly onSelectFormat: (format: UiBookDownloadFormat) => void;
  readonly onSelectBranch: (branchId: string) => void;
  readonly onCompile: () => void;
}> = ({
  status,
  formatGroupId,
  branchSelectId,
  selectedFormat,
  selectedBranchId,
  canCompile,
  compiling,
  compileProgress,
  elapsedSeconds,
  compileError,
  activeArtifacts,
  activePageCount,
  onSelectFormat,
  onSelectBranch,
  onCompile,
}) => {
  const formatMeta = getFormatMeta(selectedFormat);
  const availableFormats = UI_BOOK_DOWNLOAD_FORMATS.filter((fmt) => {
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

  const actionVerb = compiling
    ? `Generating ${formatMeta.shortLabel}…`
    : activeArtifacts
      ? `Rebuild ${formatMeta.shortLabel}`
      : `Generate ${formatMeta.shortLabel}`;

  return (
    <>
      {status.readiness && (
        <div className={cx(styles, 'bp-kpi-grid')}>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>People Included</span>
            <strong className={cx(styles, 'bp-kpi-value')}>{status.readiness.included_people}</strong>
          </div>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Estimated Pages</span>
            <strong className={cx(styles, 'bp-kpi-value')}>
              {activePageCount ?? status.readiness.estimated_pages}
            </strong>
          </div>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Privacy Protection</span>
            <strong className={cx(styles, 'bp-kpi-value')}>
              {status.readiness.excluded_living_people} living redacted
            </strong>
          </div>
        </div>
      )}

      {availableFormats.length > 1 && (
        <div className={cx(styles, 'bp-field')}>
          <span id={formatGroupId} className={cx(styles, 'bp-label')}>
            Edition Format
          </span>
          <div
            role="radiogroup"
            aria-labelledby={formatGroupId}
            className={cx(styles, 'bp-format-group')}
            data-testid="member-book-format-group"
          >
            {availableFormats.map((fmt) => {
              const isSelected = fmt.id === selectedFormat;
              return (
                <button
                  key={fmt.id}
                  type="button"
                  role="radio"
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
                  <span className={cx(styles, 'bp-format-title')}>{fmt.label}</span>
                  <span className={cx(styles, 'bp-format-desc')}>{fmt.description}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {canCompile && status.branches.length > 0 && (
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={branchSelectId} className={cx(styles, 'bp-label')}>
            Family Branch
          </label>
          <select
            id={branchSelectId}
            className={cx(styles, 'bp-select')}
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
          </select>
        </div>
      )}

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

      {compileError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>{compileError}</p>
        </div>
      )}

      {!compiling && activeArtifacts && (
        <BookDownloadArtifactsSection
          format={selectedFormat}
          artifacts={activeArtifacts}
          pageCount={activePageCount}
        />
      )}
    </>
  );
};

function useBookDownloadController() {
  const { client } = useBookPublishingContext();
  const [status, setStatus] = useState<UiBookMemberStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<UiBookDownloadFormat>('portrait-pdf');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [compiling, setCompiling] = useState<boolean>(false);
  const [compileProgress, setCompileProgress] = useState<UiBookCompileProgress | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [compiledByKey, setCompiledByKey] = useState<Record<string, UiBookCompileResponse>>({});
  const [compileError, setCompileError] = useState<string | null>(null);

  const loadMemberStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = client.getMemberStatus ? await client.getMemberStatus(signal ? { signal } : {}) : null;
        if (!signal?.aborted) {
          setStatus(res);
          if (res) {
            if (!res.pdf_available && res.epub_available) {
              setSelectedFormat('epub');
            } else if (res.cached_renders_by_format?.['portrait-pdf']) {
              setSelectedFormat('portrait-pdf');
            } else if (res.cached_render) {
              setSelectedFormat(inferCachedFormat(res.cached_render));
            }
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

  const compileKey = `${selectedFormat}::${selectedBranchId}`;
  const compiled = compiledByKey[compileKey] ?? null;

  const handleCompile = useCallback(async (): Promise<void> => {
    if (!client.compileMemberBook) {
      return;
    }
    setCompiling(true);
    setCompileError(null);
    setCompileProgress({
      stage: 'checking_cache',
      percent: 5,
      message: 'Starting book compilation…',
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
      setCompiledByKey((prev) => ({ ...prev, [compileKey]: res }));
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : 'Could not generate the family book.');
    } finally {
      setCompiling(false);
      setCompileProgress(null);
    }
  }, [client, compileKey, selectedBranchId, selectedFormat]);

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
    status?.readiness?.estimated_pages ??
    null;

  return {
    status,
    loading,
    loadError,
    selectedFormat,
    selectedBranchId,
    canCompile: Boolean(client.compileMemberBook),
    compiling,
    compileProgress,
    elapsedSeconds,
    compileError,
    activeArtifacts,
    activePageCount,
    selectFormat: (format: UiBookDownloadFormat) => {
      setSelectedFormat(format);
      setCompileError(null);
    },
    selectBranch: (branchId: string) => {
      setSelectedBranchId(branchId);
      setCompileError(null);
    },
    handleCompile,
  };
}

/**
 * Member-facing Family Book download page (`/books`).
 * Lets any archive viewer or editor compile and download privacy-redacted editions
 * in Portrait Print PDF, Landscape Monograph PDF, or Kindle / E-Reader (EPUB 3.0),
 * with live stage-by-stage progress streaming for long-running builds.
 */
export const BookDownloadPage: React.FC = () => {
  const archiveData = useOptionalArchiveData();
  const idPrefix = useId();
  const formatGroupId = `${idPrefix}-format`;
  const branchSelectId = `${idPrefix}-branch`;
  const ctrl = useBookDownloadController();
  const archiveTitle = archiveData?.siteConfig.site.title ?? 'Family Archive';

  const anyFormatAvailable = Boolean(ctrl.status?.pdf_available || ctrl.status?.epub_available);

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
        canCompile={ctrl.canCompile}
        compiling={ctrl.compiling}
        compileProgress={ctrl.compileProgress}
        elapsedSeconds={ctrl.elapsedSeconds}
        compileError={ctrl.compileError}
        activeArtifacts={ctrl.activeArtifacts}
        activePageCount={ctrl.activePageCount}
        onSelectFormat={ctrl.selectFormat}
        onSelectBranch={ctrl.selectBranch}
        onCompile={() => {
          void ctrl.handleCompile();
        }}
      />
    );
  };

  return (
    <div>
      {archiveData && <ExplorerTopBar />}
      <ArchivalPageShell data-testid="member-book-download-page">
        <ArchivalBanner>
          <h1>Family Book</h1>
          <p>
            Download a Portrait Print PDF, Landscape Monograph PDF, or Kindle EPUB edition of {archiveTitle}.
            Living relatives are automatically redacted for privacy.
          </p>
        </ArchivalBanner>
        <section className={cx(layoutStyles, 'place-map-box')} aria-busy={ctrl.loading || ctrl.compiling}>
          {renderBody()}
        </section>
      </ArchivalPageShell>
      {archiveData && <KinloomFooter />}
    </div>
  );
};
