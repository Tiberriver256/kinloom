import type { ArchiveEvent, Person } from '@kinloom/core';
import type React from 'react';
import { useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import { EvidenceNeedsCitationList, EvidenceUncitedAllClear } from './EvidenceNeedsCitationList.js';
import { filterUnverifiedEvents } from './evidenceViewModel.js';

export interface EvidenceNeedsCitationTabProps {
  readonly totalSourceCount: number;
  readonly unverifiedEvents: readonly ArchiveEvent[];
  readonly showAllUnverified: boolean;
  readonly uncitedQuery: string;
  readonly uncitedHeadingRef?: React.RefObject<HTMLHeadingElement | null>;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly onUncitedQueryChange: (value: string) => void;
  readonly onToggleShowAllUnverified: () => void;
  readonly onOpenSourceRegistry?: () => void;
}

export const EvidenceNeedsCitationTab: React.FC<EvidenceNeedsCitationTabProps> = ({
  totalSourceCount,
  unverifiedEvents,
  showAllUnverified,
  uncitedQuery,
  uncitedHeadingRef,
  peopleById,
  onUncitedQueryChange,
  onToggleShowAllUnverified,
  onOpenSourceRegistry,
}) => {
  const matchedUnverified = useMemo(
    () => filterUnverifiedEvents(unverifiedEvents, uncitedQuery, peopleById),
    [unverifiedEvents, uncitedQuery, peopleById]
  );
  const visibleUnverified = showAllUnverified ? matchedUnverified : matchedUnverified.slice(0, 25);
  const unverifiedHeading = KINLOOM_VOCABULARY.evidence.unverifiedHeading.replace(
    /\bPrimary\b/i,
    'Original Source'
  );

  return (
    <section className={cx(layoutStyles, 'place-map-box')} style={{ marginBottom: 0 }}>
      <div className={cx(evidenceStyles, 'evidence-section-header')}>
        <h2
          id="evidence-uncited-heading"
          ref={uncitedHeadingRef}
          tabIndex={-1}
          className={cx(evidenceStyles, 'evidence-section-title')}
        >
          {unverifiedHeading} ({matchedUnverified.length})
        </h2>
        <div className={cx(evidenceStyles, 'evidence-section-controls')}>
          {unverifiedEvents.length > 0 && (
            <input
              type="search"
              spellCheck={false}
              className={cx(controlStyles, 'search-input')}
              placeholder="Filter uncited entries…"
              value={uncitedQuery}
              onChange={(e) => {
                onUncitedQueryChange(e.target.value);
              }}
              aria-label="Filter uncited entries by person or event"
            />
          )}
          {onOpenSourceRegistry && (
            <button
              type="button"
              className={cx(controlStyles, 'cta-btn-secondary')}
              onClick={onOpenSourceRegistry}
            >
              Show full Source Registry
            </button>
          )}
        </div>
      </div>

      {unverifiedEvents.length === 0 ? (
        <EvidenceUncitedAllClear
          totalSourceCount={totalSourceCount}
          onOpenSourceRegistry={onOpenSourceRegistry}
        />
      ) : (
        <>
          <p className={cx(evidenceStyles, 'evidence-audit-lead')}>
            Because a GEDCOM export is a derivative container rather than an original source, we track events
            imported without an underlying census, vital, or archival citation here for source verification.
          </p>
          <EvidenceNeedsCitationList
            matchedUnverified={matchedUnverified}
            visibleUnverified={visibleUnverified}
            showAllUnverified={showAllUnverified}
            uncitedQuery={uncitedQuery}
            peopleById={peopleById}
            onUncitedQueryChange={onUncitedQueryChange}
            onToggleShowAllUnverified={onToggleShowAllUnverified}
          />
        </>
      )}
    </section>
  );
};
