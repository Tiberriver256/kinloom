import type React from 'react';
import { useId, useState } from 'react';
import { EvidenceLegendPanel, EvidenceLegendTrigger } from '../components/EvidenceLegend.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { cx } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { PluginSlot } from '../plugins/PluginContext.js';
import layoutStyles from '../styles/Layout.module.css';
import evidenceStyles from './EvidencePage.module.css';
import { EvidenceDiscrepanciesTab } from './evidence/EvidenceDiscrepanciesTab.js';
import { EvidenceBanner, EvidenceLoadingSkeleton, EvidenceTabBar } from './evidence/EvidenceHeader.js';
import { EvidenceMediaLightbox, EvidenceMediaTab } from './evidence/EvidenceMediaTab.js';
import { EvidenceNeedsCitationTab } from './evidence/EvidenceNeedsCitationTab.js';
import { EvidenceSourcesTab } from './evidence/EvidenceSourcesTab.js';
import { EVIDENCE_BATCH_SIZE } from './evidence/evidenceViewModel.js';
import { useEvidencePageState } from './evidence/useEvidencePageState.js';

export const EvidencePage: React.FC = () => {
  const {
    bundle,
    baseUrl,
    peopleById,
    sourcesById,
    readableSourceIds,
    capabilities,
    loadMediaChecklist,
    loading,
  } = useArchiveData();
  const { openSourceReader, openSourceInspector } = useArchiveUi();
  const tabBaseId = useId();
  const legendPanelId = useId();
  const [legendOpen, setLegendOpen] = useState(false);
  const state = useEvidencePageState(bundle, loadMediaChecklist);

  if (loading || !bundle) {
    return <EvidenceLoadingSkeleton />;
  }

  const tabpanelId = `${tabBaseId}-panel`;
  const activeTabId = `${tabBaseId}-tab-${state.tab}`;
  const activeTabLabel =
    state.tab === 'conflicts'
      ? KINLOOM_VOCABULARY.evidence.discrepanciesTab
      : state.tab === 'citations'
        ? KINLOOM_VOCABULARY.evidence.sourcesTab
        : state.tab === 'uncited'
          ? KINLOOM_VOCABULARY.evidence.needsCitationTab
          : KINLOOM_VOCABULARY.evidence.mediaTab;

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(layoutStyles, 'place-page')}>
        <EvidenceBanner
          sourceCount={bundle.sources.length}
          detailedCitationCount={state.detailedCitationCount}
          linkedRecordScanCount={state.linkedRecordScanCount}
          mediaCount={state.allMedia.length}
          unverifiedCount={state.unverifiedEvents.length}
          activeTabLabel={activeTabLabel}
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

        {legendOpen && (
          <EvidenceLegendPanel
            panelId={legendPanelId}
            className={cx(evidenceStyles, 'evidence-legend-panel')}
          />
        )}

        <PluginSlot name="evidenceExtra" />

        <EvidenceTabBar
          tab={state.tab}
          tabBaseId={tabBaseId}
          evidenceTabsRef={state.evidenceTabsRef}
          conflictCount={state.conflictEvents.length}
          sourceCount={bundle.sources.length}
          unverifiedCount={state.unverifiedEvents.length}
          mediaCount={state.allMedia.length}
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
              onSourceQueryChange={(value) => {
                state.setSourceQuery(value);
                state.setSourceLimit(EVIDENCE_BATCH_SIZE);
                state.updateEvidenceSearchParams({ source: value });
              }}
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
              showAllUnverified={state.showAllUnverified}
              uncitedQuery={state.uncitedQuery}
              uncitedHeadingRef={state.uncitedHeadingRef}
              peopleById={peopleById}
              onUncitedQueryChange={(value) => {
                state.setUncitedQuery(value);
                state.updateEvidenceSearchParams({ uncited: value });
              }}
              onToggleShowAllUnverified={() => {
                state.setShowAllUnverified((v) => !v);
              }}
              onOpenSourceRegistry={() => {
                state.setUncitedQuery('');
                state.setTab('citations');
                state.updateEvidenceSearchParams({ tab: 'citations', uncited: '' });
              }}
            />
          )}

          {state.tab === 'media' && (
            <EvidenceMediaTab
              allMedia={state.allMedia}
              canEdit={capabilities.canEdit}
              filteredMedia={state.filteredMedia}
              mediaLimit={state.mediaLimit}
              mediaKindFilter={state.mediaKindFilter}
              mediaQuery={state.mediaQuery}
              mediaCountsByKind={state.mediaCountsByKind}
              mediaChecklist={state.mediaChecklist}
              missingChecklistItems={state.missingChecklistItems}
              baseUrl={baseUrl}
              onMediaQueryChange={(value) => {
                state.setMediaQuery(value);
                state.setMediaLimit(36);
                state.updateEvidenceSearchParams({ media: value });
              }}
              onMediaKindFilterChange={(kind) => {
                state.setMediaKindFilter(kind);
                state.setMediaLimit(36);
                state.updateEvidenceSearchParams({ kind });
              }}
              onClearMediaFilters={() => {
                state.setMediaKindFilter('all');
                state.setMediaQuery('');
                state.updateEvidenceSearchParams({ kind: 'all', media: '' });
              }}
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
        </div>

        <EvidenceMediaLightbox
          lightboxItem={state.lightboxItem}
          navMedia={state.navMedia}
          baseUrl={baseUrl}
          onSetLightboxItem={state.setLightboxItem}
        />
      </main>
      <KinloomFooter />
    </div>
  );
};
