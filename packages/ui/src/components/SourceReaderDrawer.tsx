import type React from 'react';
import { useRef } from 'react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import overlayStyles from '../styles/Overlays.module.css';
import readerStyles from './SourceReaderDrawer.module.css';
import { StatusAnnouncer } from './StatusAnnouncer.js';
import { SourceReaderCollectionTabs } from './sourceReader/SourceReaderCollectionTabs.js';
import { SourceReaderFooter } from './sourceReader/SourceReaderFooter.js';
import { SourceReaderScanZoomDialog, SourceReaderStage } from './sourceReader/SourceReaderStage.js';
import { SourceReaderToolbar } from './sourceReader/SourceReaderToolbar.js';
import { useSourceReaderState } from './sourceReader/useSourceReaderState.js';

const SourceReaderStatusNotice: React.FC<{
  readonly readingsLoading: boolean;
  readonly readingsError: string | null;
  readonly docsCount: number;
}> = ({ readingsLoading, readingsError, docsCount }) => {
  const politeMessage = readingsLoading
    ? 'Loading archival transcripts…'
    : !readingsError && docsCount === 0
      ? 'No archival transcripts are available in this archive yet.'
      : '';
  const errorMessage = readingsError ? `Error loading transcriptions: ${readingsError}` : '';

  return (
    <>
      <StatusAnnouncer message={politeMessage} />
      <StatusAnnouncer message={errorMessage} politeness="assertive" />
      {readingsLoading && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading archival transcripts…</p>
      )}
      {readingsError && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Error loading transcriptions: {readingsError}</p>
      )}
      {!readingsLoading && !readingsError && docsCount === 0 && (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          No archival transcripts are available in this archive yet.
        </p>
      )}
    </>
  );
};

export const SourceReaderDrawer: React.FC = () => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const scanZoomCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const state = useSourceReaderState();

  const dialogRef = useDialogFocusTrap({
    open: Boolean(state.sourceReader),
    onClose: state.closeSourceReader,
    initialFocusRef: closeBtnRef,
  });

  const scanZoomDialogRef = useDialogFocusTrap({
    open: Boolean(state.sourceReader) && state.scanZoomOpen,
    onClose: () => {
      state.setScanZoomOpen(false);
    },
    initialFocusRef: scanZoomCloseBtnRef,
  });

  if (!state.sourceReader) {
    return null;
  }

  const { currentDoc, currentPage } = state;

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={joinClasses(
        cx(overlayStyles, 'drawer-backdrop'),
        cx(readerStyles, 'source-reader-backdrop')
      )}
      aria-label={KINLOOM_VOCABULARY.sources.readerAria}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close source reader"
        onClick={state.closeSourceReader}
      />
      <aside
        className={joinClasses(
          cx(overlayStyles, 'drawer-panel'),
          cx(readerStyles, 'source-reader-panel'),
          state.effectiveMode === 'split' ? 'source-reader-wide' : ''
        )}
      >
        <div className={cx(overlayStyles, 'drawer-top')}>
          <div>
            <h2 className={joinClasses('drawer-title', cx(readerStyles, 'source-reader-heading'))}>
              {currentDoc?.title || KINLOOM_VOCABULARY.sources.readerFallbackTitle}
            </h2>
            {currentDoc && (
              <div className={cx(readerStyles, 'source-reader-subtitle')}>
                Source Reader · {currentDoc.author}
              </div>
            )}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(readerStyles, 'source-reader-close-btn')}
            onClick={state.closeSourceReader}
          >
            <span>Close</span> <kbd className="kl-kbd">Esc</kbd>
          </button>
        </div>

        <SourceReaderCollectionTabs
          orderedDocs={state.orderedDocs}
          activeDocId={state.activeDocId}
          currentDocId={currentDoc?.source_id}
          isOpen
          onSelectDoc={state.handleSelectDoc}
        />

        <SourceReaderStatusNotice
          readingsLoading={state.readingsLoading}
          readingsError={state.readingsError}
          docsCount={state.orderedDocs.length}
        />

        {currentDoc && currentPage && (
          <>
            <SourceReaderToolbar
              currentDoc={currentDoc}
              safeIdx={state.safeIdx}
              hasScan={state.hasScan}
              effectiveMode={state.effectiveMode}
              searchTerm={state.searchTerm}
              mobileSearchOpen={state.mobileSearchOpen}
              matchingPageIndices={state.matchingPageIndices}
              copyLinkFeedback={state.copyLinkFeedback}
              shareTargetPath={state.shareTargetPath}
              sharePageTitle={state.sharePageTitle}
              onChangePageIdx={state.setPageIdx}
              onChangeViewMode={state.setViewMode}
              onChangeSearchTerm={state.setSearchTerm}
              onChangeMobileSearchOpen={state.setMobileSearchOpen}
              onCopyPageLink={() => {
                void state.handleCopyPageLink();
              }}
            />

            <SourceReaderStage
              effectiveMode={state.effectiveMode}
              currentDoc={currentDoc}
              currentPage={currentPage}
              safeIdx={state.safeIdx}
              scanSrc={state.scanSrc}
              searchTerm={state.searchTerm}
              onOpenScanZoom={() => {
                state.setScanZoomOpen(true);
              }}
            />

            <SourceReaderFooter
              currentDoc={currentDoc}
              orderedDocsCount={state.orderedDocs.length}
              citedByLinks={state.citedByLinks}
              pdfSrc={state.pdfSrc}
              copyFeedback={state.copyFeedback}
              onClose={state.closeSourceReader}
              onDownloadFullText={state.handleDownloadFullText}
              onCopyFullText={() => {
                void state.handleCopyFullText();
              }}
              onDownloadAllSources={state.handleDownloadAllSources}
            />
          </>
        )}

        {state.scanZoomOpen && state.scanSrc && currentPage && (
          <SourceReaderScanZoomDialog
            dialogRef={scanZoomDialogRef}
            closeBtnRef={scanZoomCloseBtnRef}
            docTitle={currentDoc?.title}
            pageLabel={currentPage.label}
            scanSrc={state.scanSrc}
            buttonClassName={cx(readerStyles, 'source-reader-close-btn')}
            onClose={() => {
              state.setScanZoomOpen(false);
            }}
          />
        )}
      </aside>
    </dialog>
  );
};
