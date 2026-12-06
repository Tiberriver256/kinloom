import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import type { UiBookCompileResponse, UiBookMemberStatusResponse } from '../../lib/bookPublishingModel.js';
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

const BookDownloadArtifactsSection: React.FC<{
  readonly artifacts: UiBookCompileResponse['artifacts'];
  readonly pageCount: number | null;
}> = ({ artifacts, pageCount }) => (
  <div
    className={cx(styles, 'bp-compiled-preview')}
    data-testid="member-book-download-links"
    role="region"
    aria-label="Downloadable PDF book files"
  >
    <p className={cx(styles, 'bp-subtitle')}>
      Your PDF book is ready to download
      {pageCount ? ` (${pageCount} pages)` : ''}.
    </p>
    <div className={cx(styles, 'bp-actions-row')}>
      <a
        href={artifacts.interior_pdf_url}
        download="family-book-interior.pdf"
        className={cx(wikiChromeStyles, 'wiki-btn-primary')}
        data-testid="member-book-download-interior"
      >
        Download Interior PDF ({formatFileSizeKb(artifacts.interior_bytes)})
      </a>
      <a
        href={artifacts.cover_pdf_url}
        download="family-book-cover.pdf"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
        data-testid="member-book-download-cover"
      >
        Download Cover PDF ({formatFileSizeKb(artifacts.cover_bytes)})
      </a>
    </div>
  </div>
);

const BookDownloadReadyBody: React.FC<{
  readonly status: UiBookMemberStatusResponse;
  readonly branchSelectId: string;
  readonly selectedBranchId: string;
  readonly canCompile: boolean;
  readonly compiling: boolean;
  readonly compileError: string | null;
  readonly activeArtifacts: UiBookCompileResponse['artifacts'] | null;
  readonly activePageCount: number | null;
  readonly onSelectBranch: (branchId: string) => void;
  readonly onCompile: () => void;
}> = ({
  status,
  branchSelectId,
  selectedBranchId,
  canCompile,
  compiling,
  compileError,
  activeArtifacts,
  activePageCount,
  onSelectBranch,
  onCompile,
}) => (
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

    {canCompile && status.branches.length > 0 && (
      <div className={cx(styles, 'bp-field')}>
        <label htmlFor={branchSelectId} className={cx(styles, 'bp-label')}>
          Family Branch
        </label>
        <select
          id={branchSelectId}
          className={cx(styles, 'bp-select')}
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
          {compiling ? 'Generating PDF Book…' : activeArtifacts ? 'Rebuild PDF Book' : 'Generate PDF Book'}
        </button>
      </div>
    )}

    {compileError && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
        <p>{compileError}</p>
      </div>
    )}

    {activeArtifacts && (
      <BookDownloadArtifactsSection artifacts={activeArtifacts} pageCount={activePageCount} />
    )}
  </>
);

function useBookDownloadController() {
  const { client } = useBookPublishingContext();
  const [status, setStatus] = useState<UiBookMemberStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [compiling, setCompiling] = useState<boolean>(false);
  const [compiled, setCompiled] = useState<UiBookCompileResponse | null>(null);
  const [compileError, setCompileError] = useState<string | null>(null);

  const loadMemberStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = client.getMemberStatus ? await client.getMemberStatus(signal ? { signal } : {}) : null;
        if (!signal?.aborted) {
          setStatus(res);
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

  const handleCompile = useCallback(async (): Promise<void> => {
    if (!client.compileMemberBook) {
      return;
    }
    setCompiling(true);
    setCompileError(null);
    try {
      const res = await client.compileMemberBook(selectedBranchId ? { branchId: selectedBranchId } : {});
      setCompiled(res);
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : 'Could not generate the PDF book.');
    } finally {
      setCompiling(false);
    }
  }, [client, selectedBranchId]);

  const activeArtifacts =
    compiled?.artifacts ??
    (selectedBranchId === '' && status?.cached_render ? status.cached_render.artifacts : null);
  const activePageCount =
    compiled?.report.counts.finalPageCount ??
    status?.cached_render?.report.counts.finalPageCount ??
    status?.readiness?.estimated_pages ??
    null;

  return {
    status,
    loading,
    loadError,
    selectedBranchId,
    canCompile: Boolean(client.compileMemberBook),
    compiling,
    compileError,
    activeArtifacts,
    activePageCount,
    selectBranch: (branchId: string) => {
      setSelectedBranchId(branchId);
      setCompiled(null);
    },
    handleCompile,
  };
}

/**
 * Member-facing PDF Family Book page (`/books`).
 * Lets any archive viewer or editor compile and download privacy-redacted PDF books
 * without needing admin permissions or seeing print-on-demand admin controls.
 */
export const BookDownloadPage: React.FC = () => {
  const archiveData = useOptionalArchiveData();
  const idPrefix = useId();
  const branchSelectId = `${idPrefix}-branch`;
  const ctrl = useBookDownloadController();
  const archiveTitle = archiveData?.siteConfig.site.title ?? 'Family Archive';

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
    if (!ctrl.status?.pdf_available) {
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
        branchSelectId={branchSelectId}
        selectedBranchId={ctrl.selectedBranchId}
        canCompile={ctrl.canCompile}
        compiling={ctrl.compiling}
        compileError={ctrl.compileError}
        activeArtifacts={ctrl.activeArtifacts}
        activePageCount={ctrl.activePageCount}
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
          <h1>Family Book (PDF)</h1>
          <p>
            Download a print-ready PDF edition of {archiveTitle}. Living relatives are automatically redacted
            for privacy.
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
