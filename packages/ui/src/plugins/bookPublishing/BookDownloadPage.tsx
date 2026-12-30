import type React from 'react';
import { Suspense, useCallback, useId, useState } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import { BookDownloadReadyBody } from './BookDownloadReadyBody.js';
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';
import { supportsInlineBookPdfModal } from './bookDownloadHelpers.js';
import { PrebuiltBookEditionsSection } from './PrebuiltBookEditionsSection.js';
import { useBookDownloadController } from './useBookDownloadController.js';

const LazyBookPdfReaderModal = lazyImport(() => import('./BookPdfReaderModal.js'));

/**
 * Member-facing Family Book download page (`/books`).
 * Lets any archive viewer or editor compile and download privacy-redacted editions
 * in Portrait Print PDF, Landscape Monograph PDF, or Kindle / E-Reader (EPUB 3.0),
 * automatically organizing oversized PDF archives into balanced print volumes with
 * live stage-by-stage progress streaming.
 */
const BookDownloadPageInner: React.FC<{ readonly locationSearch: string }> = ({ locationSearch }) => {
  const archiveData = useOptionalArchiveData();
  const idPrefix = useId();
  const formatGroupId = `${idPrefix}-format`;
  const branchSelectId = `${idPrefix}-branch`;
  const ctrl = useBookDownloadController(locationSearch);
  const archiveTitle = archiveData?.siteConfig.site.title ?? 'Family Archive';
  const [pdfReaderSelection, setPdfReaderSelection] = useState<BookPdfReaderSelection | null>(null);
  const handleOpenPdfReader = useCallback((selection: BookPdfReaderSelection) => {
    if (!supportsInlineBookPdfModal() && typeof window !== 'undefined') {
      const opened = window.open(selection.url, '_blank', 'noopener,noreferrer');
      if (opened) {
        return;
      }
    }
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
          locationSearch={locationSearch}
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
      <ArchivalPageShell density="compact" data-testid="member-book-download-page">
        <ArchivalBanner density="compact">
          <div className={cx(styles, 'bp-banner-copy')}>
            <h1>Family Book</h1>
            <p>
              {isPrivateEdition
                ? `Read in your browser or download PDF and EPUB editions of ${archiveTitle} (includes living relatives' names, birth years, and family ties only).`
                : `Read in your browser or download PDF and EPUB editions of ${archiveTitle}, with living relatives automatically redacted.`}
            </p>
          </div>
          <div className={cx(styles, 'bp-banner-actions')}>
            <SharePageButton shareKind="book" pageTitle="Family Book" isLiving={false} />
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

const RouterAwareBookDownloadPage: React.FC = () => {
  const location = useLocation();
  return <BookDownloadPageInner locationSearch={location.search} />;
};

export const BookDownloadPage: React.FC = () => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterAwareBookDownloadPage />;
  }
  const fallbackSearch = typeof window !== 'undefined' ? window.location.search : '';
  return <BookDownloadPageInner locationSearch={fallbackSearch} />;
};
