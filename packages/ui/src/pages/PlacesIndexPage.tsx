import type React from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../components/Atoms.js';
import atomStyles from '../components/Atoms.module.css';
import { DirectoryJumpStrip } from '../components/atoms/DirectoryJumpStrip.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../lib/cx.js';
import type { PlacesDirectorySection, PlacesDirectoryView } from '../lib/placesDirectoryModel.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import placesIndexStyles from './PlacesIndexPage.module.css';
import { PlacesIndexSectionList, PlacesIndexToolbar } from './place/PlacesIndexParts.js';
import { usePlacesDirectoryState } from './place/usePlacesDirectoryState.js';

function buildJumpStripItems(sections: readonly PlacesDirectorySection[], view: PlacesDirectoryView) {
  return sections.map((section) => ({
    id: section.id,
    label: section.shortLabel,
    count: section.entries.length,
    title: `${section.heading} (${section.entries.length})`,
    ariaLabel: view === 'az' ? `Jump to letter ${section.heading} (${section.entries.length})` : undefined,
  }));
}

export const PlacesIndexPage: React.FC = () => {
  const { siteConfig, bundle, placesById, peopleById, loading, error, reloadArchive } = useArchiveData();
  const state = usePlacesDirectoryState({ siteConfig, bundle, placesById, peopleById });

  const emptyTitle =
    state.directory.length === 0
      ? 'This archive has no documented places yet.'
      : KINLOOM_VOCABULARY.place.emptyPlacesFilter;
  const emptyBody =
    state.directory.length === 0
      ? 'Towns, counties, and homesteads appear here once linked to a family event or residence.'
      : undefined;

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
            Towns, counties, and homesteads: who lived or passed through, and when.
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
            <PlacesIndexToolbar
              styles={placesIndexStyles}
              query={state.query}
              view={state.view}
              effectiveRegion={state.effectiveRegion}
              activeStageLabel={state.activeStageLabel}
              directoryCount={state.directory.length}
              regionFilters={state.regionFilters}
              showClearButton={state.hasActiveFilters && state.filtered.length > 0}
              onQueryChange={state.handleQueryChange}
              onViewChange={state.handleViewChange}
              onRegionChange={state.handleRegionChange}
              onClearStage={state.handleClearStage}
              onClearFilters={state.handleClearFilters}
            />

            {state.showJumpStrip && (
              <DirectoryJumpStrip
                ariaLabel="Jump to places section"
                compact={state.view === 'az'}
                showCounts={state.view !== 'az'}
                items={buildJumpStripItems(state.sections, state.view)}
              />
            )}

            {state.filtered.length === 0 ? (
              <EmptyStateNotice
                title={emptyTitle}
                {...(emptyBody ? { body: emptyBody } : {})}
                action={
                  state.hasActiveFilters ? (
                    <button
                      type="button"
                      className={cx(controlStyles, 'pill-btn')}
                      onClick={state.handleClearFilters}
                    >
                      Clear filters
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <PlacesIndexSectionList
                styles={placesIndexStyles}
                sections={state.sections}
                expandedSections={state.expandedSections}
                onExpandSection={state.handleExpandSection}
              />
            )}
          </>
        )}
      </main>
      <KinloomFooter />
    </div>
  );
};
