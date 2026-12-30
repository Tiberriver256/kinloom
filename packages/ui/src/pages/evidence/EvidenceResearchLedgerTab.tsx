import type { PersonResearchFrontierStatus } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import evidenceStyles from '../EvidencePage.module.css';
import {
  RESEARCH_LEDGER_STATUS_FILTER_ORDER,
  type ResearchLedgerPersonEntry,
  type ResearchLedgerStatusFilter,
} from './evidenceViewModel.js';

interface LedgerStatusMeta {
  readonly label: string;
  readonly symbol: string;
  readonly badgeClass: string;
}

const LEDGER_STATUS_META: Readonly<Record<PersonResearchFrontierStatus, LedgerStatusMeta>> = {
  exhausted_online: {
    label: 'Exhausted online',
    symbol: '⊘',
    badgeClass: 'evidence-ledger-status is-exhausted',
  },
  offline_needed: {
    label: 'Offline needed',
    symbol: '⌂',
    badgeClass: 'evidence-ledger-status is-offline',
  },
  unresearched: {
    label: 'Unresearched',
    symbol: '?',
    badgeClass: 'evidence-ledger-status is-unresearched',
  },
  documented: {
    label: 'Documented',
    symbol: '✓',
    badgeClass: 'evidence-ledger-status is-documented',
  },
};

function formatLedgerPersonLifespan(birthYear: number | null, deathYear: number | null): string {
  if (birthYear === null && deathYear === null) {
    return 'Dates unknown';
  }
  return `${birthYear ?? '?'}–${deathYear ?? '?'}`;
}

export interface EvidenceResearchLedgerTabProps {
  readonly entries: readonly ResearchLedgerPersonEntry[];
  readonly filteredEntries: readonly ResearchLedgerPersonEntry[];
  readonly countsByStatus: Readonly<Record<PersonResearchFrontierStatus, number>>;
  readonly statusFilter: ResearchLedgerStatusFilter;
  readonly ledgerQuery: string;
  readonly ledgerLimit: number;
  readonly onStatusFilterChange: (status: ResearchLedgerStatusFilter) => void;
  readonly onLedgerQueryChange: (query: string) => void;
  readonly onClearFilters: () => void;
  readonly onLoadMore: () => void;
}

const ResearchLedgerPersonCard: React.FC<{ readonly entry: ResearchLedgerPersonEntry }> = ({ entry }) => {
  const statusMeta = LEDGER_STATUS_META[entry.status];
  const hasDetails =
    entry.exhaustedSearches.length > 0 ||
    entry.negativeArchives.length > 0 ||
    entry.ruledOut.length > 0 ||
    entry.spellingVariants.length > 0;

  return (
    <article className={cx(evidenceStyles, 'evidence-ledger-card')}>
      <div className={cx(evidenceStyles, 'evidence-ledger-card-head')}>
        <div className={cx(evidenceStyles, 'evidence-ledger-person')}>
          <h3 className={cx(evidenceStyles, 'evidence-ledger-person-name')}>
            <Link to={`/person/${entry.person.slug}`} className={cx(evidenceStyles, 'evidence-ledger-link')}>
              {entry.person.full_name}
            </Link>
          </h3>
          <span className={cx(evidenceStyles, 'evidence-ledger-years')}>
            {formatLedgerPersonLifespan(entry.person.birth_year, entry.person.death_year)}
          </span>
        </div>
        <span className={cx(evidenceStyles, statusMeta.badgeClass)}>
          <span aria-hidden="true">{statusMeta.symbol}</span>
          <span>{statusMeta.label}</span>
        </span>
      </div>

      {entry.exhaustedSearches.length > 0 && (
        <div className={cx(evidenceStyles, 'evidence-ledger-group')}>
          <div className={cx(evidenceStyles, 'evidence-ledger-group-title')}>Exhausted searches</div>
          <ul className={cx(evidenceStyles, 'evidence-ledger-search-list')}>
            {entry.exhaustedSearches.map((search) => (
              <li
                key={`${search.repository}|${search.query ?? ''}|${search.date_checked ?? ''}|${search.notes ?? ''}`}
                className={cx(evidenceStyles, 'evidence-ledger-search-item')}
              >
                <div className={cx(evidenceStyles, 'evidence-ledger-search-top')}>
                  <strong className={cx(evidenceStyles, 'evidence-ledger-repo')}>{search.repository}</strong>
                  {search.date_checked && (
                    <span className={cx(evidenceStyles, 'evidence-ledger-date')}>
                      Checked {search.date_checked}
                    </span>
                  )}
                </div>
                {search.query && (
                  <div className={cx(evidenceStyles, 'evidence-ledger-query')}>
                    <span className={cx(evidenceStyles, 'evidence-ledger-field-label')}>Query:</span>{' '}
                    <code>{search.query}</code>
                  </div>
                )}
                {search.notes && (
                  <p className={cx(evidenceStyles, 'evidence-ledger-notes')}>{search.notes}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {entry.negativeArchives.length > 0 && (
        <div className={cx(evidenceStyles, 'evidence-ledger-group')}>
          <div className={cx(evidenceStyles, 'evidence-ledger-group-title')}>Negative archives</div>
          <ul className={cx(evidenceStyles, 'evidence-ledger-tag-list')}>
            {entry.negativeArchives.map((archive) => (
              <li key={archive} className={cx(evidenceStyles, 'evidence-ledger-tag')}>
                {archive}
              </li>
            ))}
          </ul>
        </div>
      )}

      {entry.ruledOut.length > 0 && (
        <div className={cx(evidenceStyles, 'evidence-ledger-group')}>
          <div className={cx(evidenceStyles, 'evidence-ledger-group-title')}>Ruled-out candidates</div>
          <ul className={cx(evidenceStyles, 'evidence-ledger-bullet-list')}>
            {entry.ruledOut.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      {entry.spellingVariants.length > 0 && (
        <div className={cx(evidenceStyles, 'evidence-ledger-group')}>
          <div className={cx(evidenceStyles, 'evidence-ledger-group-title')}>Spelling variants</div>
          <ul className={cx(evidenceStyles, 'evidence-ledger-tag-list')}>
            {entry.spellingVariants.map((variant) => (
              <li key={variant} className={cx(evidenceStyles, 'evidence-ledger-variant-tag')}>
                {variant}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!hasDetails && (
        <p className={cx(evidenceStyles, 'evidence-ledger-empty-detail')}>
          Status recorded with no specific repository searches listed yet.
        </p>
      )}
    </article>
  );
};

export const EvidenceResearchLedgerTab: React.FC<EvidenceResearchLedgerTabProps> = ({
  entries,
  filteredEntries,
  countsByStatus,
  statusFilter,
  ledgerQuery,
  ledgerLimit,
  onStatusFilterChange,
  onLedgerQueryChange,
  onClearFilters,
  onLoadMore,
}) => {
  const visibleEntries = filteredEntries.slice(0, ledgerLimit);
  const remainingCount = Math.max(0, filteredEntries.length - visibleEntries.length);

  return (
    <section className={cx(layoutStyles, 'place-map-box')} style={{ marginBottom: 0 }}>
      <div className={cx(evidenceStyles, 'evidence-section-header')}>
        <h2 className={cx(evidenceStyles, 'evidence-section-title')}>
          Research Ledger ({filteredEntries.length})
        </h2>
        {entries.length > 0 && (
          <div className={cx(evidenceStyles, 'evidence-section-controls')}>
            <input
              type="search"
              spellCheck={false}
              className={cx(controlStyles, 'search-input')}
              placeholder="Filter research ledger…"
              value={ledgerQuery}
              onChange={(e) => {
                onLedgerQueryChange(e.target.value);
              }}
              aria-label="Filter research ledger by person, repository, or note"
            />
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <EmptyStateNotice
          eyebrow="Negative Evidence"
          title="No research ledger entries are recorded yet."
          body="Record exhausted online searches, negative archives, ruled-out candidates, and spelling variants for deceased people to track GPS negative evidence and prevent repeated searches."
        />
      ) : (
        <>
          <p className={cx(evidenceStyles, 'evidence-audit-lead')}>
            Negative evidence records where researchers searched without finding a match, which candidates
            were ruled out, and which spelling variants were checked.
          </p>

          <div
            className={cx(controlStyles, 'filter-bar evidence-ledger-status-bar')}
            role="group"
            aria-label="Filter research ledger by status"
          >
            <button
              type="button"
              className={cx(controlStyles, `pill-btn ${statusFilter === 'all' ? 'active' : ''}`)}
              aria-pressed={statusFilter === 'all'}
              onClick={() => {
                onStatusFilterChange('all');
              }}
            >
              All ({entries.length})
            </button>
            {RESEARCH_LEDGER_STATUS_FILTER_ORDER.map((status) => {
              const meta = LEDGER_STATUS_META[status];
              const isSelected = statusFilter === status;
              return (
                <button
                  key={status}
                  type="button"
                  className={cx(controlStyles, `pill-btn ${isSelected ? 'active' : ''}`)}
                  aria-pressed={isSelected}
                  onClick={() => {
                    onStatusFilterChange(status);
                  }}
                >
                  {meta.label} ({countsByStatus[status]})
                </button>
              );
            })}
          </div>

          {filteredEntries.length === 0 ? (
            <EmptyStateNotice
              title="No research ledger entries match your filter."
              body="Clear the active status filter or search query to view every recorded research ledger entry."
              action={
                <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onClearFilters}>
                  Clear filters
                </button>
              }
            />
          ) : (
            <>
              <div className={cx(evidenceStyles, 'evidence-ledger-grid')}>
                {visibleEntries.map((entry) => (
                  <ResearchLedgerPersonCard key={entry.person.id} entry={entry} />
                ))}
              </div>

              {remainingCount > 0 && (
                <div className={cx(evidenceStyles, 'evidence-pagination-bar')}>
                  <span className={cx(evidenceStyles, 'evidence-pagination-count')}>
                    Showing {visibleEntries.length} of {filteredEntries.length}
                  </span>
                  <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onLoadMore}>
                    Show more ({remainingCount} remaining)
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
};
