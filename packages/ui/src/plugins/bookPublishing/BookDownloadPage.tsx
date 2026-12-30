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
import { inferCachedFormat, supportsInlineBookPdfModal } from './bookDownloadHelpers.js';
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
  const isAuthBlocked =
    ctrl.authRequired ||
    Boolean(
      archiveData?.session?.principal_kind === 'anonymous' &&
        archiveData?.capabilities.canReadArchive === false
    );

  const formatAvailability = (() => {
    const prebuiltArtifacts = ctrl.prebuilt?.manifest?.artifacts;
    if (prebuiltArtifacts && prebuiltArtifacts.length > 0) {
      return {
        hasPdf: prebuiltArtifacts.some((a) => a.format === 'portrait-pdf' || a.format === 'landscape-pdf'),
        hasEpub: prebuiltArtifacts.some((a) => a.format === 'epub'),
      };
    }
    if (ctrl.status) {
      const cachedMap = ctrl.status.cached_renders_by_format;
      const legacyFmt = ctrl.status.cached_render ? inferCachedFormat(ctrl.status.cached_render) : null;
      const hasPdf = Boolean(
        ctrl.status.pdf_available ||
          cachedMap?.['portrait-pdf'] ||
          cachedMap?.['landscape-pdf'] ||
          (legacyFmt && legacyFmt !== 'epub')
      );
      const hasEpub = Boolean(ctrl.status.epub_available || cachedMap?.epub || legacyFmt === 'epub');
      return { hasPdf, hasEpub };
    }
    return { hasPdf: true, hasEpub: true };
  })();

  const showsBirthYear = archiveData?.siteConfig.privacy.privateModeShowsBirthYear !== false;
  const privateClause = showsBirthYear
    ? "includes living relatives' names, birth years, and family ties only"
    : "includes living relatives' names and family ties only";
  const bannerDescription = (() => {
    const isEpubOnly = !formatAvailability.hasPdf && formatAvailability.hasEpub;
    if (isEpubOnly) {
      return isPrivateEdition
        ? `Download the EPUB e-book edition of ${archiveTitle} (${privateClause}).`
        : `Download the EPUB e-book edition of ${archiveTitle}, with living relatives automatically redacted.`;
    }
    if (formatAvailability.hasPdf && !formatAvailability.hasEpub) {
      return isPrivateEdition
        ? `Read in your browser or download PDF editions of ${archiveTitle} (${privateClause}).`
        : `Read in your browser or download PDF editions of ${archiveTitle}, with living relatives automatically redacted.`;
    }
    return isPrivateEdition
      ? `Read in your browser or download PDF and EPUB editions of ${archiveTitle} (${privateClause}).`
      : `Read in your browser or download PDF and EPUB editions of ${archiveTitle}, with living relatives automatically redacted.`;
  })();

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
    if (isAuthBlocked) {
      return (
        <div
          className={cx(wikiPanelStyles, 'wiki-status-banner')}
          role="status"
          data-testid="member-book-auth-required"
        >
          <p>Sign in to read or download Family Book editions from this private archive.</p>
        </div>
      );
    }
    if (!anyFormatAvailable || !ctrl.status) {
      return (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner')} role="status">
          <p>
            Family Book editions are not available on this archive yet. An archive administrator can enable
            the Book Publishing plugin or publish pre-built editions.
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
        isExactCompiledCount={ctrl.isExactCompiledCount}
        isArtifactsUpToDate={ctrl.isArtifactsUpToDate}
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
            <p>{bannerDescription}</p>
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
