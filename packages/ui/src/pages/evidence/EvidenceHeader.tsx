import type React from 'react';
import atomStyles from '../../components/Atoms.module.css';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { handleTablistKeyDown } from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import { EVIDENCE_TABS, type EvidenceTab } from './evidenceViewModel.js';

export const EvidenceLoadingSkeleton: React.FC = () => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <div
        className={cx(evidenceStyles, 'evidence-loading-skeleton')}
        role="status"
        aria-label={KINLOOM_VOCABULARY.evidence.loading}
      >
        <span className={cx(evidenceStyles, 'visually-hidden')}>{KINLOOM_VOCABULARY.evidence.loading}</span>
        <div className={cx(evidenceStyles, 'evidence-skeleton-line evidence-skeleton-line-lg')} />
        <div className={cx(evidenceStyles, 'evidence-skeleton-grid')}>
          <div className={cx(evidenceStyles, 'evidence-skeleton-card')} />
          <div className={cx(evidenceStyles, 'evidence-skeleton-card')} />
        </div>
      </div>
    </main>
  </div>
);

export interface EvidenceBannerProps {
  readonly detailedCitationCount: number;
  readonly linkedRecordScanCount: number;
  readonly featuredDocumentId?: string | null;
  readonly onOpenSourceReader?: (opts: { sourceId: string; page?: number; eventId?: string }) => void;
  readonly legendTrigger?: React.ReactNode;
  readonly isMobile?: boolean;
}

const EvidenceSourceReaderButton: React.FC<{
  readonly featuredDocumentId: string | null;
  readonly onOpenSourceReader?:
    | ((opts: { sourceId: string; page?: number; eventId?: string }) => void)
    | undefined;
}> = ({ featuredDocumentId, onOpenSourceReader }) => {
  if (!featuredDocumentId || !onOpenSourceReader) {
    return null;
  }
  return (
    <button
      type="button"
      className={joinClasses(
        cx(controlStyles, 'cta-btn-secondary'),
        cx(evidenceStyles, 'evidence-source-reader-btn')
      )}
      onClick={() => {
        onOpenSourceReader({ sourceId: featuredDocumentId });
      }}
    >
      Open {KINLOOM_VOCABULARY.nav.sourceReader}
    </button>
  );
};

const EvidenceCitationMetricsLine: React.FC<{
  readonly detailedCitationCount: number;
  readonly linkedRecordScanCount: number;
  readonly trailing?: React.ReactNode;
}> = ({ detailedCitationCount, linkedRecordScanCount, trailing }) => (
  <div>
    <strong>{detailedCitationCount}</strong>{' '}
    {detailedCitationCount === 1 ? 'page/roll citation' : 'page/roll citations'} ·{' '}
    <strong>{linkedRecordScanCount}</strong>{' '}
    {linkedRecordScanCount === 1 ? 'linked record scan' : 'linked record scans'}
    {trailing && (
      <>
        {' · '}
        {trailing}
      </>
    )}
  </div>
);

const EvidenceDesktopBannerMetrics: React.FC<{
  readonly detailedCitationCount: number;
  readonly linkedRecordScanCount: number;
  readonly legendTrigger?: React.ReactNode;
}> = ({ detailedCitationCount, linkedRecordScanCount, legendTrigger }) => (
  <div
    className={joinClasses(cx(atomStyles, 'folio-metrics'), cx(evidenceStyles, 'evidence-banner-metrics'))}
  >
    <EvidenceCitationMetricsLine
      detailedCitationCount={detailedCitationCount}
      linkedRecordScanCount={linkedRecordScanCount}
      trailing={legendTrigger}
    />
  </div>
);

export const EvidenceBanner: React.FC<EvidenceBannerProps> = ({
  detailedCitationCount,
  linkedRecordScanCount,
  featuredDocumentId = null,
  onOpenSourceReader,
  legendTrigger,
  isMobile = false,
}) => (
  <section className={joinClasses(cx(layoutStyles, 'wire-banner'), cx(evidenceStyles, 'evidence-banner'))}>
    <div className={cx(evidenceStyles, 'evidence-banner-title')}>
      <h1>{KINLOOM_VOCABULARY.evidence.heading}</h1>
      <p className={cx(evidenceStyles, 'evidence-banner-lead')}>
        Original sources, preserved discrepancies, and archival scans
      </p>
    </div>
    <div className={cx(evidenceStyles, 'evidence-banner-side')}>
      {isMobile ? (
        legendTrigger
      ) : (
        <>
          <EvidenceSourceReaderButton
            featuredDocumentId={featuredDocumentId}
            onOpenSourceReader={onOpenSourceReader}
          />
          <EvidenceDesktopBannerMetrics
            detailedCitationCount={detailedCitationCount}
            linkedRecordScanCount={linkedRecordScanCount}
            legendTrigger={legendTrigger}
          />
        </>
      )}
    </div>
    {isMobile && (
      <div className={cx(evidenceStyles, 'evidence-banner-mobile-bar')}>
        <div
          className={joinClasses(
            cx(atomStyles, 'folio-metrics'),
            cx(evidenceStyles, 'evidence-banner-metrics')
          )}
        >
          <EvidenceCitationMetricsLine
            detailedCitationCount={detailedCitationCount}
            linkedRecordScanCount={linkedRecordScanCount}
          />
        </div>
        <EvidenceSourceReaderButton
          featuredDocumentId={featuredDocumentId}
          onOpenSourceReader={onOpenSourceReader}
        />
      </div>
    )}
  </section>
);

export interface EvidenceTabBarProps {
  readonly tab: EvidenceTab;
  readonly tabBaseId: string;
  readonly evidenceTabsRef: React.RefObject<HTMLDivElement | null>;
  readonly conflictCount: number;
  readonly sourceCount: number;
  readonly unverifiedCount: number;
  readonly mediaCount: number;
  readonly researchLedgerCount?: number;
  readonly onSelectTab: (nextTab: EvidenceTab) => void;
}

export const EvidenceTabBar: React.FC<EvidenceTabBarProps> = ({
  tab,
  tabBaseId,
  evidenceTabsRef,
  conflictCount,
  sourceCount,
  unverifiedCount,
  mediaCount,
  researchLedgerCount = 0,
  onSelectTab,
}) => {
  const tabItems: ReadonlyArray<{
    readonly id: EvidenceTab;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: 'conflicts', label: KINLOOM_VOCABULARY.evidence.discrepanciesTab, count: conflictCount },
    { id: 'citations', label: KINLOOM_VOCABULARY.evidence.sourcesTab, count: sourceCount },
    { id: 'uncited', label: KINLOOM_VOCABULARY.evidence.needsCitationTab, count: unverifiedCount },
    { id: 'media', label: KINLOOM_VOCABULARY.evidence.mediaTab, count: mediaCount },
    { id: 'ledger', label: 'Research Ledger', count: researchLedgerCount },
  ];

  return (
    <div className={cx(evidenceStyles, 'evidence-tabs-wrap')}>
      <div
        ref={evidenceTabsRef}
        className={cx(controlStyles, 'filter-bar evidence-tabs')}
        role="tablist"
        aria-label={KINLOOM_VOCABULARY.evidence.tablistAria}
        onKeyDown={(event) => {
          handleTablistKeyDown(event, EVIDENCE_TABS, tab, (next) => {
            onSelectTab(next);
          });
        }}
      >
        {tabItems.map((item) => {
          const isSelected = tab === item.id;
          return (
            <button
              key={item.id}
              id={`${tabBaseId}-tab-${item.id}`}
              type="button"
              role="tab"
              tabIndex={isSelected ? 0 : -1}
              aria-selected={isSelected}
              aria-controls={`${tabBaseId}-panel`}
              className={cx(controlStyles, `pill-btn ${isSelected ? 'active' : ''}`)}
              onClick={() => {
                onSelectTab(item.id);
              }}
            >
              {item.label} ({item.count})
            </button>
          );
        })}
      </div>
    </div>
  );
};
