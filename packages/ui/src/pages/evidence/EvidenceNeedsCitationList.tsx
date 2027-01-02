import type { ArchiveEvent, Person } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import evidenceStyles from '../EvidencePage.module.css';

function findPrimaryDeceasedParticipant(
  event: ArchiveEvent,
  peopleById: ReadonlyMap<string, Person>
): Person | undefined {
  for (const pt of event.participants) {
    const person = peopleById.get(pt.person_id);
    if (person && person.full_name !== 'Living') {
      return person;
    }
  }
  return undefined;
}

export interface EvidenceUncitedAllClearProps {
  readonly totalSourceCount: number;
  readonly onOpenSourceRegistry?: (() => void) | undefined;
}

export const EvidenceUncitedAllClear: React.FC<EvidenceUncitedAllClearProps> = ({
  totalSourceCount,
  onOpenSourceRegistry,
}) => (
  <EmptyStateNotice
    eyebrow="Citation Audit"
    title={
      totalSourceCount === 0
        ? 'No imported tree entries awaiting citation.'
        : 'No unverified GEDCOM tree entries remain.'
    }
    body={
      totalSourceCount === 0
        ? 'Add dated milestones and catalog original sources to track citation coverage here.'
        : 'No personal or family events rely solely on an unverified GEDCOM tree placeholder.'
    }
    action={
      onOpenSourceRegistry && totalSourceCount > 0 ? (
        <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onOpenSourceRegistry}>
          Browse Source Registry ({totalSourceCount})
        </button>
      ) : undefined
    }
  />
);

export interface EvidenceNeedsCitationListProps {
  readonly matchedUnverified: readonly ArchiveEvent[];
  readonly visibleUnverified: readonly ArchiveEvent[];
  readonly uncitedQuery: string;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly onUncitedQueryChange: (value: string) => void;
  readonly onLoadMoreUnverified: () => void;
  readonly onResetUnverifiedLimit: () => void;
}

export const EvidenceNeedsCitationList: React.FC<EvidenceNeedsCitationListProps> = ({
  matchedUnverified,
  visibleUnverified,
  uncitedQuery,
  peopleById,
  onUncitedQueryChange,
  onLoadMoreUnverified,
  onResetUnverifiedLimit,
}) => {
  if (matchedUnverified.length === 0) {
    return (
      <EmptyStateNotice
        title="No uncited entries match that filter."
        action={
          uncitedQuery.trim() ? (
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                onUncitedQueryChange('');
              }}
            >
              Clear filter
            </button>
          ) : undefined
        }
      />
    );
  }

  const remaining = matchedUnverified.length - visibleUnverified.length;

  return (
    <>
      <div className={cx(evidenceStyles, 'evidence-uncited-list')}>
        {visibleUnverified.map((ev) => {
          const person = findPrimaryDeceasedParticipant(ev, peopleById);
          return (
            <div key={ev.id} className={cx(evidenceStyles, 'evidence-uncited-row')}>
              <div className={cx(evidenceStyles, 'evidence-uncited-info')}>
                <strong className={cx(evidenceStyles, 'evidence-uncited-title')}>{ev.title}</strong>
                <span className={cx(evidenceStyles, 'evidence-uncited-date')}>
                  ({ev.display_date || 'Date unrecorded'})
                </span>
              </div>
              {person && (
                <Link
                  to={`/person/${person.slug}?event=${ev.id}`}
                  className={cx(controlStyles, 'cta-btn-secondary')}
                >
                  Verify on {person.full_name} →
                </Link>
              )}
            </div>
          );
        })}
      </div>
      {matchedUnverified.length > 25 && (
        <div className={cx(evidenceStyles, 'evidence-pagination-bar')}>
          <span className={cx(evidenceStyles, 'evidence-pagination-count')}>
            Showing {visibleUnverified.length} of {matchedUnverified.length}
          </span>
          {remaining > 0 ? (
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onLoadMoreUnverified}>
              Show {Math.min(50, remaining)} more ({remaining} remaining)
            </button>
          ) : (
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onResetUnverifiedLimit}>
              Show Fewer Entries Needing Citation
            </button>
          )}
        </div>
      )}
    </>
  );
};
