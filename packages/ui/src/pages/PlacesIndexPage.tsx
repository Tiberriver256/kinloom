import type { PlaceDirectoryEntry } from '@kinloom/core';
import { buildPlacesDirectory, DEFAULT_MIGRATION_ERAS } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { EmptyStateNotice } from '../components/Atoms.js';
import atomStyles from '../components/Atoms.module.css';
import { DirectoryJumpStrip } from '../components/atoms/DirectoryJumpStrip.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import { DIRECTORY_JUMP_STRIP_THRESHOLD } from '../lib/peopleDirectoryModel.js';
import {
  buildPlacesDirectorySearchParams,
  buildPlacesDirectorySections,
  computeRegionFilters,
  computeStageCounts,
  filterPlacesDirectory,
  type PlacesDirectoryView,
  parsePlacesDirectorySearchParams,
  slicePlacesSection,
} from '../lib/placesDirectoryModel.js';
import { formatCountWithUnit, formatYearSpan } from '../lib/timeFormatting.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import placesIndexStyles from './PlacesIndexPage.module.css';

const PLACES_SEARCH_PLACEHOLDER = KINLOOM_VOCABULARY.place.filterPlaceholder.replaceAll('...', '…');

const PlaceLedgerEntry: React.FC<{
  readonly entry: PlaceDirectoryEntry;
}> = memo(({ entry }) => {
  const yearSpan =
    entry.minYear && entry.maxYear ? formatYearSpan(entry.minYear, entry.maxYear, 'Undated') : 'Undated';
  const previewPeople = entry.people.slice(0, 8);
  const extraCount = Math.max(0, entry.people.length - previewPeople.length);
  return (
    <article className={cx(placesIndexStyles, 'place-ledger-row')}>
      <div className={'place-ledger-main'}>
        <div className={cx(placesIndexStyles, 'place-ledger-top')}>
          <div className={cx(placesIndexStyles, 'place-ledger-identity')}>
            <h3 className={cx(placesIndexStyles, 'place-ledger-name')}>
              <Link to={`/place/${entry.place.slug}`}>{entry.place.name}</Link>
            </h3>
            <div className={cx(placesIndexStyles, 'place-ledger-full')}>{entry.place.full_name}</div>
          </div>
          <div className={cx(placesIndexStyles, 'place-ledger-stats')}>
            <span className={cx(placesIndexStyles, 'place-ledger-span')}>{yearSpan}</span>
            <span className={cx(placesIndexStyles, 'place-ledger-counts')}>
              {formatCountWithUnit(entry.people.length, 'relative')} ·{' '}
              {formatCountWithUnit(entry.eventCount, 'event')}
            </span>
            <Link
              to={`/place/${entry.place.slug}`}
              className={joinClasses(
                cx(atomStyles, 'ink-link-btn'),
                cx(placesIndexStyles, 'place-ledger-cta')
              )}
            >
              {KINLOOM_VOCABULARY.place.placeProfileCta}
            </Link>
          </div>
        </div>

        {previewPeople.length > 0 && (
          <div className={cx(placesIndexStyles, 'place-ledger-people')}>
            <span className={cx(placesIndexStyles, 'place-ledger-people-label')}>Passed through:</span>
            <div className={cx(placesIndexStyles, 'place-ledger-people-list')}>
              {previewPeople.map((p) => (
                <Link
                  key={p.person.id}
                  to={
                    p.firstEventId
                      ? `/person/${p.person.slug}?event=${p.firstEventId}`
                      : `/person/${p.person.slug}`
                  }
                  className={cx(placesIndexStyles, 'place-resident-link')}
                >
                  {p.person.full_name}
                  {p.startYear > 0 && <span> ({formatYearSpan(p.startYear, p.endYear)})</span>}
                </Link>
              ))}
              {extraCount > 0 && (
                <Link
                  to={`/place/${entry.place.slug}`}
                  className={cx(placesIndexStyles, 'place-resident-more')}
                >
                  +{extraCount}
                  {'\u00A0'}more →
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
});

PlaceLedgerEntry.displayName = 'PlaceLedgerEntry';

export const PlacesIndexPage: React.FC = () => {
  const { siteConfig, bundle, placesById, peopleById, loading, error, reloadArchive } = useArchiveData();
  const [searchParams, setSearchParams] = useSearchParams();
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<string>>(() => new Set());

  const migrationEras = useMemo(
    () => (siteConfig.migrationEras.length > 0 ? siteConfig.migrationEras : DEFAULT_MIGRATION_ERAS),
    [siteConfig.migrationEras]
  );

  const directory = useMemo(() => {
    if (!bundle) {
      return [];
    }
    return buildPlacesDirectory(bundle, placesById, peopleById, migrationEras);
  }, [bundle, placesById, peopleById, migrationEras]);

  const stageCounts = useMemo(() => computeStageCounts(directory, migrationEras), [directory, migrationEras]);

  const stageFilters = useMemo(
    () => [
      { id: 'all', label: KINLOOM_VOCABULARY.place.placesFilterAll },
      ...migrationEras
        .filter((era) => (stageCounts[era.id] ?? 0) > 0)
        .map((era) => ({ id: era.id, label: era.label })),
    ],
    [migrationEras, stageCounts]
  );

  const regionFilters = useMemo(() => computeRegionFilters(directory), [directory]);

  const validStageIds = useMemo(() => new Set(stageFilters.map((f) => f.id)), [stageFilters]);
  const validRegionIds = useMemo(() => new Set(['all', ...regionFilters.map((r) => r.id)]), [regionFilters]);

  const { view, stage, region, query } = useMemo(
    () => parsePlacesDirectorySearchParams(searchParams, validStageIds, validRegionIds),
    [searchParams, validStageIds, validRegionIds]
  );

  const updateQueryState = useCallback(
    (
      patch: Partial<{ view: PlacesDirectoryView; stage: string; region: string; query: string }>,
      replace = false
    ) => {
      const next = buildPlacesDirectorySearchParams({
        view: patch.view ?? view,
        stage: patch.stage ?? stage,
        region: patch.region ?? region,
        query: patch.query ?? query,
      });
      setSearchParams(next, { replace });
    },
    [view, stage, region, query, setSearchParams]
  );

  const handleViewChange = useCallback(
    (nextView: PlacesDirectoryView) => {
      setExpandedSections(new Set());
      updateQueryState(
        {
          view: nextView,
          region: nextView === 'region' ? region : 'all',
        },
        false
      );
    },
    [region, updateQueryState]
  );

  const handleRegionChange = useCallback(
    (nextRegion: string) => {
      setExpandedSections(new Set());
      updateQueryState({ region: nextRegion }, false);
    },
    [updateQueryState]
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      updateQueryState({ query: nextQuery }, true);
    },
    [updateQueryState]
  );

  const handleClearFilters = useCallback(() => {
    setExpandedSections(new Set());
    updateQueryState({ stage: 'all', region: 'all', query: '' }, false);
  }, [updateQueryState]);

  const effectiveRegion = view === 'region' ? region : 'all';

  const filtered = useMemo(
    () => filterPlacesDirectory({ directory, stage, region: effectiveRegion, query }),
    [directory, stage, effectiveRegion, query]
  );

  const sections = useMemo(() => buildPlacesDirectorySections({ entries: filtered, view }), [filtered, view]);

  const showJumpStrip = filtered.length > DIRECTORY_JUMP_STRIP_THRESHOLD && sections.length > 1;
  const hasActiveFilters = stage !== 'all' || effectiveRegion !== 'all' || query.trim().length > 0;

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" className={cx(placesIndexStyles, 'places-index-page')}>
        <header
          className={joinClasses(
            cx(atomStyles, 'folio-header axis-page-header'),
            cx(placesIndexStyles, 'places-header')
          )}
        >
          <div className={cx(placesIndexStyles, 'places-header-top')}>
            <h1 className={cx(atomStyles, 'folio-title')}>Places</h1>
            <Link
              to="/map"
              className={joinClasses(
                cx(atomStyles, 'ink-link-btn'),
                cx(placesIndexStyles, 'places-map-link')
              )}
            >
              Open Migration Map →
            </Link>
          </div>
          <p className={joinClasses(cx(atomStyles, 'folio-lead'), cx(placesIndexStyles, 'places-lead'))}>
            Towns, counties, and homesteads along the line: who passed through, when they overlapped, and what
            local weather or newspaper notices recorded.
          </p>
        </header>

        {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading places directory…</p>}
        {error && (
          <div className={cx(placesIndexStyles, 'places-error-row')}>
            <p className={cx(controlStyles, 'empty-ring-note')}>
              {formatReaderLoadError(error, 'Unable to load archive records right now.')}
            </p>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                reloadArchive();
              }}
            >
              Try again
            </button>
          </div>
        )}

        {bundle && (
          <>
            <div className={cx(placesIndexStyles, 'places-toolbar')}>
              <div className={joinClasses(cx(placesIndexStyles, 'places-search-wrap'), 'places-search-bar')}>
                <input
                  type="search"
                  className={cx(controlStyles, 'search-input')}
                  placeholder={PLACES_SEARCH_PLACEHOLDER}
                  value={query}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    handleQueryChange(e.target.value);
                  }}
                  aria-label={KINLOOM_VOCABULARY.place.filterAria}
                />
              </div>

              <div className={cx(placesIndexStyles, 'places-toolbar-controls')}>
                <div
                  role="group"
                  aria-label="Places directory view"
                  className={cx(placesIndexStyles, 'places-view-segmented')}
                >
                  <button
                    type="button"
                    className={cx(
                      placesIndexStyles,
                      view === 'region' ? 'places-view-btn is-active' : 'places-view-btn'
                    )}
                    aria-pressed={view === 'region'}
                    onClick={() => {
                      handleViewChange('region');
                    }}
                  >
                    By Region
                  </button>
                  <button
                    type="button"
                    className={cx(
                      placesIndexStyles,
                      view === 'era' ? 'places-view-btn is-active' : 'places-view-btn'
                    )}
                    aria-pressed={view === 'era'}
                    onClick={() => {
                      handleViewChange('era');
                    }}
                  >
                    By Era
                  </button>
                  <button
                    type="button"
                    className={cx(
                      placesIndexStyles,
                      view === 'az' ? 'places-view-btn is-active' : 'places-view-btn'
                    )}
                    aria-pressed={view === 'az'}
                    onClick={() => {
                      handleViewChange('az');
                    }}
                  >
                    A–Z
                  </button>
                </div>

                {view === 'region' && regionFilters.length > 1 && (
                  <select
                    className={cx(placesIndexStyles, 'places-stage-select')}
                    aria-label="Filter places by region"
                    value={effectiveRegion}
                    onChange={(e) => {
                      handleRegionChange(e.target.value);
                    }}
                  >
                    <option value="all">All Regions ({directory.length})</option>
                    {regionFilters.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.heading} ({opt.count})
                      </option>
                    ))}
                  </select>
                )}

                {hasActiveFilters && filtered.length > 0 && (
                  <button
                    type="button"
                    className={joinClasses(
                      cx(controlStyles, 'pill-btn'),
                      cx(placesIndexStyles, 'places-clear-btn')
                    )}
                    onClick={handleClearFilters}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {showJumpStrip && (
              <DirectoryJumpStrip
                ariaLabel="Jump to places section"
                compact={view === 'az'}
                showCounts={view !== 'az'}
                items={sections.map((section) => ({
                  id: section.id,
                  label: section.shortLabel,
                  count: section.entries.length,
                  title: `${section.heading} (${section.entries.length})`,
                  ariaLabel:
                    view === 'az'
                      ? `Jump to letter ${section.heading} (${section.entries.length})`
                      : undefined,
                }))}
              />
            )}

            {filtered.length === 0 ? (
              <EmptyStateNotice
                title={
                  directory.length === 0
                    ? 'No documented places have been added to this archive yet.'
                    : KINLOOM_VOCABULARY.place.emptyPlacesFilter
                }
                action={
                  hasActiveFilters ? (
                    <button
                      type="button"
                      className={cx(controlStyles, 'pill-btn')}
                      onClick={handleClearFilters}
                    >
                      Clear filters
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div className={cx(placesIndexStyles, 'places-directory-shell')}>
                {sections.map((section, sectionIndex) => {
                  const isExpanded = expandedSections.has(section.id);
                  const slice = slicePlacesSection(section.entries, isExpanded);
                  return (
                    <section
                      key={section.id}
                      id={section.id}
                      className={cx(placesIndexStyles, 'places-directory-section')}
                      aria-labelledby={`${section.id}-heading`}
                    >
                      <header
                        className={cx(
                          placesIndexStyles,
                          sectionIndex === 0 ? 'places-section-header is-first' : 'places-section-header'
                        )}
                      >
                        <div className={cx(placesIndexStyles, 'places-section-heading-row')}>
                          <h2
                            id={`${section.id}-heading`}
                            className={cx(placesIndexStyles, 'places-section-heading')}
                          >
                            {section.heading}
                          </h2>
                          <span className={cx(placesIndexStyles, 'places-section-count')}>
                            ({section.entries.length})
                          </span>
                        </div>
                        {section.scentLink && (
                          <Link
                            to={section.scentLink.to}
                            className={cx(placesIndexStyles, 'places-section-scent')}
                          >
                            {section.scentLink.label}
                          </Link>
                        )}
                      </header>

                      <div className={cx(placesIndexStyles, 'places-ledger')}>
                        {slice.visible.map((entry) => (
                          <PlaceLedgerEntry key={entry.place.id} entry={entry} />
                        ))}
                      </div>

                      {slice.isCapped && (
                        <div className={cx(placesIndexStyles, 'places-section-expand-row')}>
                          <button
                            type="button"
                            className={cx(controlStyles, 'pill-btn')}
                            onClick={() => {
                              setExpandedSections((prev) => {
                                const next = new Set(prev);
                                next.add(section.id);
                                return next;
                              });
                            }}
                          >
                            Show all {section.entries.length}
                          </button>
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
