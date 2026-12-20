import type { PlaceDirectoryEntry } from '@kinloom/core';
import type React from 'react';
import { memo, useState } from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import {
  MobileFilterBackdrop,
  MobileFilterSheetHeader,
  MobileFilterTriggerButton,
} from '../../components/MobileFilterDrawerChrome.js';
import { useMobileFilterDrawer } from '../../hooks/useMobileFilterDrawer.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  PlaceRegionFilterOption,
  PlacesDirectorySection,
  PlacesDirectoryView,
} from '../../lib/placesDirectoryModel.js';
import { slicePlacesSection } from '../../lib/placesDirectoryModel.js';
import { formatCountWithUnit, formatYearSpan } from '../../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';

const PLACES_SEARCH_PLACEHOLDER = KINLOOM_VOCABULARY.place.filterPlaceholder.replaceAll('...', '…');

const VIEW_MODES: readonly { readonly id: PlacesDirectoryView; readonly label: string }[] = [
  { id: 'region', label: 'By Region' },
  { id: 'era', label: 'By Era' },
  { id: 'az', label: 'A–Z' },
];

export const PlaceLedgerEntry: React.FC<{
  readonly entry: PlaceDirectoryEntry;
  readonly styles: Readonly<Record<string, string>>;
}> = memo(({ entry, styles }) => {
  const yearSpan =
    entry.minYear && entry.maxYear ? formatYearSpan(entry.minYear, entry.maxYear, 'Undated') : 'Undated';
  const previewPeople = entry.people.slice(0, 8);
  const extraCount = Math.max(0, entry.people.length - previewPeople.length);

  return (
    <article className={cx(styles, 'place-ledger-row')}>
      <div className={'place-ledger-main'}>
        <div className={cx(styles, 'place-ledger-top')}>
          <div className={cx(styles, 'place-ledger-identity')}>
            <h3 className={cx(styles, 'place-ledger-name')}>
              <Link to={`/place/${entry.place.slug}`}>{entry.place.name}</Link>
            </h3>
            <div className={cx(styles, 'place-ledger-full')}>{entry.place.full_name}</div>
          </div>
          <div className={cx(styles, 'place-ledger-stats')}>
            <span className={cx(styles, 'place-ledger-span')}>{yearSpan}</span>
            <span className={cx(styles, 'place-ledger-counts')}>
              {formatCountWithUnit(entry.people.length, 'relative')} ·{' '}
              {formatCountWithUnit(entry.eventCount, 'event')}
            </span>
            <Link
              to={`/place/${entry.place.slug}`}
              className={joinClasses(cx(atomStyles, 'ink-link-btn'), cx(styles, 'place-ledger-cta'))}
            >
              {KINLOOM_VOCABULARY.place.placeProfileCta}
            </Link>
          </div>
        </div>

        {previewPeople.length > 0 && (
          <div className={cx(styles, 'place-ledger-people')}>
            <span className={cx(styles, 'place-ledger-people-label')}>Passed through:</span>
            <div className={cx(styles, 'place-ledger-people-list')}>
              {previewPeople.map((p) => (
                <Link
                  key={p.person.id}
                  to={
                    p.firstEventId
                      ? `/person/${p.person.slug}?event=${p.firstEventId}`
                      : `/person/${p.person.slug}`
                  }
                  className={cx(styles, 'place-resident-link')}
                >
                  {p.person.full_name}
                  {p.startYear > 0 && <span> ({formatYearSpan(p.startYear, p.endYear)})</span>}
                </Link>
              ))}
              {extraCount > 0 && (
                <Link to={`/place/${entry.place.slug}`} className={cx(styles, 'place-resident-more')}>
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

export const PlacesIndexToolbar: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly query: string;
  readonly view: PlacesDirectoryView;
  readonly effectiveRegion: string;
  readonly directoryCount: number;
  readonly regionFilters: readonly PlaceRegionFilterOption[];
  readonly showClearButton: boolean;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onViewChange: (nextView: PlacesDirectoryView) => void;
  readonly onRegionChange: (nextRegion: string) => void;
  readonly onClearFilters: () => void;
}> = ({
  styles,
  query,
  view,
  effectiveRegion,
  directoryCount,
  regionFilters,
  showClearButton,
  onQueryChange,
  onViewChange,
  onRegionChange,
  onClearFilters,
}) => {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const {
    panelId: filtersPanelId,
    titleId: filtersTitleId,
    shellRef: toolbarRef,
    triggerRef: filtersTriggerRef,
    closeButtonRef: filtersCloseBtnRef,
    dialogRef: filtersDialogRef,
    dialogProps,
    closeAndRestoreFocus,
  } = useMobileFilterDrawer({
    open: mobileFiltersOpen,
    onClose: () => {
      setMobileFiltersOpen(false);
    },
    backdropDataAttribute: 'data-places-filters-backdrop',
  });

  const activeSheetFilterCount = (effectiveRegion !== 'all' ? 1 : 0) + (view !== 'region' ? 1 : 0);

  return (
    <>
      <MobileFilterBackdrop
        open={mobileFiltersOpen}
        styles={styles}
        classPrefix="places-filters"
        dataAttribute="data-places-filters-backdrop"
        onClose={() => {
          setMobileFiltersOpen(false);
        }}
      />
      <div
        ref={toolbarRef}
        className={cx(styles, `places-toolbar${mobileFiltersOpen ? ' is-filters-open' : ''}`)}
      >
        <div className={joinClasses(cx(styles, 'places-search-wrap'), 'places-search-bar')}>
          <input
            type="search"
            className={cx(controlStyles, 'search-input')}
            placeholder={PLACES_SEARCH_PLACEHOLDER}
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              onQueryChange(e.target.value);
            }}
            aria-label={KINLOOM_VOCABULARY.place.filterAria}
          />
        </div>

        <MobileFilterTriggerButton
          styles={styles}
          classPrefix="places-filters"
          triggerRef={filtersTriggerRef}
          open={mobileFiltersOpen}
          activeCount={activeSheetFilterCount}
          controlsId={filtersPanelId}
          onToggle={() => {
            setMobileFiltersOpen((open) => !open);
          }}
        />

        <div
          ref={filtersDialogRef}
          id={filtersPanelId}
          {...dialogProps}
          className={cx(styles, `places-toolbar-controls${mobileFiltersOpen ? ' is-open' : ''}`)}
          data-filters-open={mobileFiltersOpen ? 'true' : 'false'}
        >
          <MobileFilterSheetHeader
            styles={styles}
            classPrefix="places-filters"
            titleId={filtersTitleId}
            title="Filter places"
            closeButtonRef={filtersCloseBtnRef}
            onClose={closeAndRestoreFocus}
          />

          <div
            role="group"
            aria-label="Places directory view"
            className={cx(styles, 'places-view-segmented')}
          >
            {VIEW_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                className={cx(styles, view === mode.id ? 'places-view-btn is-active' : 'places-view-btn')}
                aria-pressed={view === mode.id}
                onClick={() => {
                  onViewChange(mode.id);
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {view === 'region' && regionFilters.length > 1 && (
            <select
              className={cx(styles, 'places-stage-select')}
              aria-label="Filter places by region"
              value={effectiveRegion}
              onChange={(e) => {
                onRegionChange(e.target.value);
              }}
            >
              <option value="all">All Regions ({directoryCount})</option>
              {regionFilters.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.heading} ({opt.count})
                </option>
              ))}
            </select>
          )}

          {showClearButton && (
            <button
              type="button"
              className={joinClasses(cx(controlStyles, 'pill-btn'), cx(styles, 'places-clear-btn'))}
              onClick={onClearFilters}
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </>
  );
};

export const PlacesIndexSectionList: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly sections: readonly PlacesDirectorySection[];
  readonly expandedSections: ReadonlySet<string>;
  readonly onExpandSection: (sectionId: string) => void;
}> = ({ styles, sections, expandedSections, onExpandSection }) => (
  <div className={cx(styles, 'places-directory-shell')}>
    {sections.map((section, sectionIndex) => {
      const isExpanded = expandedSections.has(section.id);
      const slice = slicePlacesSection(section.entries, isExpanded);
      return (
        <section
          key={section.id}
          id={section.id}
          className={cx(styles, 'places-directory-section')}
          aria-labelledby={`${section.id}-heading`}
        >
          <header
            className={cx(
              styles,
              sectionIndex === 0 ? 'places-section-header is-first' : 'places-section-header'
            )}
          >
            <div className={cx(styles, 'places-section-heading-row')}>
              <h2 id={`${section.id}-heading`} className={cx(styles, 'places-section-heading')}>
                {section.heading}
              </h2>
              <span className={cx(styles, 'places-section-count')}>({section.entries.length})</span>
            </div>
            {section.scentLink && (
              <Link to={section.scentLink.to} className={cx(styles, 'places-section-scent')}>
                {section.scentLink.label}
              </Link>
            )}
          </header>

          <div className={cx(styles, 'places-ledger')}>
            {slice.visible.map((entry) => (
              <PlaceLedgerEntry key={entry.place.id} entry={entry} styles={styles} />
            ))}
          </div>

          {slice.isCapped && (
            <div className={cx(styles, 'places-section-expand-row')}>
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                onClick={() => {
                  onExpandSection(section.id);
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
);
