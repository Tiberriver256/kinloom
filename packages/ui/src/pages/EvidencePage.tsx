import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { EmptyStateNotice } from '../components/Atoms.js';
import { EvidenceLegendPanel, EvidenceLegendTrigger } from '../components/EvidenceLegend.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { useIsMobileViewport } from '../hooks/useIsMobileViewport.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatReaderLoadError } from '../lib/vocabulary.js';
import { PluginSlot } from '../plugins/PluginContext.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import evidenceStyles from './EvidencePage.module.css';
import { EvidenceDiscrepanciesTab } from './evidence/EvidenceDiscrepanciesTab.js';
import { EvidenceBanner, EvidenceLoadingSkeleton, EvidenceTabBar } from './evidence/EvidenceHeader.js';
import { EvidenceMediaLightbox, EvidenceMediaTab } from './evidence/EvidenceMediaTab.js';
import { EvidenceNeedsCitationTab } from './evidence/EvidenceNeedsCitationTab.js';
import { EvidenceResearchLedgerTab } from './evidence/EvidenceResearchLedgerTab.js';
import { EvidenceSourcesTab } from './evidence/EvidenceSourcesTab.js';
import { EVIDENCE_BATCH_SIZE } from './evidence/evidenceViewModel.js';
import { useEvidencePageState } from './evidence/useEvidencePageState.js';

const EvidenceLoadErrorView: React.FC<{
  readonly error: string;
  readonly onRetry: () => void;
}> = ({ error, onRetry }) => (
  <div>
    <ExplorerTopBar />
    <main
      id="main-content"
      className={joinClasses(cx(layoutStyles, 'place-page'), cx(evidenceStyles, 'evidence-page'))}
    >
      <EmptyStateNotice
        title="Unable to load evidence and sources"
        body={formatReaderLoadError(error, 'Unable to load archive records right now.')}
        action={
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onRetry}>
            Try again
          </button>
        }
      />
    </main>
    <KinloomFooter />
  </div>
);

const EvidenceLegendSection: React.FC<{
  readonly legendOpen: boolean;
  readonly isMobileLegendSheetOpen: boolean;
  readonly legendPanelId: string;
  readonly legendCloseBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly legendDialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly onClose: () => void;
}> = ({
  legendOpen,
  isMobileLegendSheetOpen,
  legendPanelId,
  legendCloseBtnRef,
  legendDialogRef,
  onClose,
}) => (
  <>
    {isMobileLegendSheetOpen && (
      <div
        className={cx(evidenceStyles, 'evidence-legend-backdrop')}
        data-evidence-legend-backdrop="true"
        aria-hidden="true"
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={onClose}
      />
    )}
    {legendOpen && (
      <EvidenceLegendPanel
        panelId={legendPanelId}
        className={cx(
          evidenceStyles,
          isMobileLegendSheetOpen ? 'evidence-legend-panel evidence-legend-sheet' : 'evidence-legend-panel'
        )}
        asDialog={isMobileLegendSheetOpen}
        onClose={isMobileLegendSheetOpen ? onClose : undefined}
        closeButtonRef={isMobileLegendSheetOpen ? legendCloseBtnRef : undefined}
        dialogRef={isMobileLegendSheetOpen ? legendDialogRef : undefined}
      />
    )}
  </>
);

export const EvidencePage: React.FC = () => {
  const {
    siteConfig,
    bundle,
    baseUrl,
    peopleById,
    sourcesById,
    readableSourceIds,
    featuredDocumentId,
    capabilities,
    ensureReadings,
    loadMediaChecklist,
    loading,
    error,
    reloadArchive,
  } = useArchiveData();
  const { openSourceReader, openSourceInspector } = useArchiveUiActions();
  const tabBaseId = useId();
  const legendPanelId = useId();
  const [legendOpen, setLegendOpen] = useState(false);
  const isMobile = useIsMobileViewport();
  const legendCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const state = useEvidencePageState(bundle, loadMediaChecklist);

  useEffect(() => {
    if (capabilities.hasReadings !== false) {
      ensureReadings?.();
    }
  }, [capabilities.hasReadings, ensureReadings]);

  const isMobileLegendSheetOpen = legendOpen && isMobile;

  const closeLegend = useCallback(() => {
    setLegendOpen(false);
  }, []);

  const legendDialogRef = useDialogFocusTrap<HTMLDialogElement>({
    open: isMobileLegendSheetOpen,
    onClose: closeLegend,
    initialFocusRef: legendCloseBtnRef,
  });

  useEffect(() => {
    if (!isMobileLegendSheetOpen || typeof document === 'undefined') {
      return undefined;
    }
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    return (): void => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
    };
  }, [isMobileLegendSheetOpen]);

  if (error && !bundle) {
    return <EvidenceLoadErrorView error={error} onRetry={reloadArchive} />;
  }

  if (loading || !bundle) {
    return <EvidenceLoadingSkeleton />;
  }

  const livingMediaExcluded = bundle.meta.build_mode === 'public' || siteConfig.privacy.stripLivingPortraits;

  const tabpanelId = `${tabBaseId}-panel`;
  const activeTabId = `${tabBaseId}-tab-${state.tab}`;

  return (
    <div>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'place-page'), cx(evidenceStyles, 'evidence-page'))}
      >
        <EvidenceBanner
          detailedCitationCount={state.detailedCitationCount}
          linkedRecordScanCount={state.linkedRecordScanCount}
          featuredDocumentId={readableSourceIds.size > 0 ? featuredDocumentId : null}
          onOpenSourceReader={openSourceReader}
          isMobile={isMobile}
          legendTrigger={
            <EvidenceLegendTrigger
              open={legendOpen}
              panelId={legendPanelId}
              inline
              onToggle={() => {
                setLegendOpen((prev) => !prev);
              }}
            />
          }
        />

        <EvidenceLegendSection
          legendOpen={legendOpen}
          isMobileLegendSheetOpen={isMobileLegendSheetOpen}
          legendPanelId={legendPanelId}
          legendCloseBtnRef={legendCloseBtnRef}
          legendDialogRef={legendDialogRef}
          onClose={closeLegend}
        />

        <PluginSlot name="evidenceExtra" />

        <EvidenceTabBar
          tab={state.tab}
          tabBaseId={tabBaseId}
          evidenceTabsRef={state.evidenceTabsRef}
          conflictCount={state.conflictEvents.length}
          sourceCount={bundle.sources.length}
          unverifiedCount={state.unverifiedEvents.length}
          mediaCount={state.allMedia.length}
          researchLedgerCount={state.researchLedgerEntries.length}
          onSelectTab={state.selectTab}
        />

        <div id={tabpanelId} role="tabpanel" aria-labelledby={activeTabId}>
          {state.tab === 'conflicts' && (
            <EvidenceDiscrepanciesTab
              conflictEvents={state.conflictEvents}
              peopleById={peopleById}
              sourcesById={sourcesById}
              readableSourceIds={readableSourceIds}
              discrepancyLimit={state.discrepancyLimit}
              onLoadMoreDiscrepancies={() => {
                state.setDiscrepancyLimit((n) => n + EVIDENCE_BATCH_SIZE);
              }}
              onOpenSourceReader={openSourceReader}
            />
          )}

          {state.tab === 'citations' && (
            <EvidenceSourcesTab
              totalSourceCount={bundle.sources.length}
              canEdit={capabilities.canEdit}
              filteredSources={state.filteredSources}
              sourceLimit={state.sourceLimit}
              sourceQuery={state.sourceQuery}
              sourceUsageCounts={state.sourceUsageCounts}
              readableSourceIds={readableSourceIds}
              onSourceQueryChange={state.handleSourceQueryChange}
              onLoadMoreSources={() => {
                state.setSourceLimit((n) => n + EVIDENCE_BATCH_SIZE);
              }}
              onOpenSourceInspector={openSourceInspector}
              onOpenSourceReader={openSourceReader}
            />
          )}

          {state.tab === 'uncited' && (
            <EvidenceNeedsCitationTab
              totalSourceCount={bundle.sources.length}
              unverifiedEvents={state.unverifiedEvents}
              unverifiedLimit={state.unverifiedLimit}
              uncitedQuery={state.uncitedQuery}
              deferredUncitedQuery={state.deferredUncitedQuery}
              uncitedHeadingRef={state.uncitedHeadingRef}
              peopleById={peopleById}
              onUncitedQueryChange={state.handleUncitedQueryChange}
              onLoadMoreUnverified={() => {
                state.setUnverifiedLimit((n) => n + 50);
              }}
              onResetUnverifiedLimit={() => {
                state.setUnverifiedLimit(25);
              }}
              onOpenSourceRegistry={state.handleOpenSourceRegistry}
            />
          )}

          {state.tab === 'media' && (
            <EvidenceMediaTab
              allMedia={state.allMedia}
              canEdit={capabilities.canEdit}
              livingMediaExcluded={livingMediaExcluded}
              filteredMedia={state.filteredMedia}
              mediaLimit={state.mediaLimit}
              mediaKindFilter={state.mediaKindFilter}
              mediaQuery={state.mediaQuery}
              mediaCountsByKind={state.mediaCountsByKind}
              mediaChecklist={state.mediaChecklist}
              missingChecklistItems={state.missingChecklistItems}
              baseUrl={baseUrl}
              onMediaQueryChange={state.handleMediaQueryChange}
              onMediaKindFilterChange={state.handleMediaKindFilterChange}
              onClearMediaFilters={state.handleClearMediaFilters}
              onLoadMoreMedia={() => {
                state.setMediaLimit((n) => n + 36);
              }}
              onOpenMediaItem={(m) => {
                if (m.kind === 'document_scan' && m.source_id && m.page) {
                  openSourceReader({ sourceId: m.source_id, page: m.page });
                } else {
                  state.setLightboxItem(m);
                }
              }}
            />
          )}
          {state.tab === 'ledger' && (
            <EvidenceResearchLedgerTab
              entries={state.researchLedgerEntries}
              filteredEntries={state.filteredResearchLedgerEntries}
              countsByStatus={state.researchLedgerCounts}
              statusFilter={state.ledgerStatusFilter}
              ledgerQuery={state.ledgerQuery}
              ledgerLimit={state.ledgerLimit}
              onStatusFilterChange={state.handleLedgerStatusFilterChange}
              onLedgerQueryChange={state.handleLedgerQueryChange}
              onClearFilters={state.handleClearLedgerFilters}
              onLoadMore={() => {
                state.setLedgerLimit((n) => n + EVIDENCE_BATCH_SIZE);
              }}
            />
          )}
        </div>

        <EvidenceMediaLightbox
          lightboxItem={state.lightboxItem}
          initialCallout={state.lightboxInitialCallout}
          navMedia={state.navMedia}
          baseUrl={baseUrl}
          onSetLightboxItem={state.setLightboxItem}
          onChangeCallout={state.handleChangeLightboxCallout}
        />
      </main>
      <KinloomFooter />
    </div>
  );
};
