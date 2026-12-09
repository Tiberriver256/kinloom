import type { LineageRouteMode, MigrationEraConfig, Person } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SharePageButton } from '../../components/SharePageButton.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatYearSpan } from '../../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import mapStyles from '../MapPage.module.css';

export interface EraOverflowLayout {
  readonly visibleEraIds: readonly string[];
  readonly overflowEraIds: readonly string[];
}

export function computeEraOverflowLayout(params: {
  readonly containerWidth: number;
  readonly allButtonWidth: number;
  readonly moreButtonWidth: number;
  readonly gapPx: number;
  readonly eras: readonly { readonly id: string; readonly width: number }[];
  readonly selectedEraId: string;
}): EraOverflowLayout {
  const { containerWidth, allButtonWidth, moreButtonWidth, gapPx, eras, selectedEraId } = params;
  if (containerWidth <= 0 || eras.length === 0) {
    return {
      visibleEraIds: eras.map((era) => era.id),
      overflowEraIds: [],
    };
  }

  let totalWidth = allButtonWidth;
  for (const era of eras) {
    totalWidth += gapPx + era.width;
  }
  if (totalWidth <= containerWidth) {
    return {
      visibleEraIds: eras.map((era) => era.id),
      overflowEraIds: [],
    };
  }

  const availableForEras = Math.max(0, containerWidth - allButtonWidth - gapPx - moreButtonWidth);
  const selectedIndex = eras.findIndex((era) => era.id === selectedEraId);
  const visibleIndices: number[] = [];
  let usedWidth = 0;

  for (const [i, era] of eras.entries()) {
    const needed = gapPx + era.width;
    if (usedWidth + needed <= availableForEras) {
      visibleIndices.push(i);
      usedWidth += needed;
    } else {
      break;
    }
  }

  const selectedEra = selectedIndex >= 0 ? eras[selectedIndex] : undefined;
  if (selectedEra && !visibleIndices.includes(selectedIndex)) {
    const selectedNeeded = gapPx + selectedEra.width;
    while (visibleIndices.length > 0 && usedWidth + selectedNeeded > availableForEras) {
      const removed = visibleIndices.pop();
      if (removed !== undefined) {
        usedWidth -= gapPx + (eras[removed]?.width ?? 0);
      }
    }
    if (usedWidth + selectedNeeded <= availableForEras) {
      visibleIndices.push(selectedIndex);
    }
  }

  const visibleSet = new Set(visibleIndices);
  const visibleEraIds: string[] = [];
  const overflowEraIds: string[] = [];
  for (const [i, era] of eras.entries()) {
    if (visibleSet.has(i)) {
      visibleEraIds.push(era.id);
    } else {
      overflowEraIds.push(era.id);
    }
  }

  return { visibleEraIds, overflowEraIds };
}

function attachToolbarDismissListeners(
  toolbarRef: React.RefObject<HTMLDivElement | null>,
  triggerRef: React.RefObject<HTMLButtonElement | null>,
  onClose: () => void
): () => void {
  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof Node && toolbarRef.current?.contains(target)) {
      return;
    }
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      triggerRef.current?.focus();
    }
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  return (): void => {
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  };
}

interface MapToolbarPrimaryRowProps {
  readonly selectedPersonId: string;
  readonly selectedPerson: Person | null;
  readonly sharePageTitle: string;
  readonly shareIsLiving: boolean;
  readonly routeMode: LineageRouteMode;
  readonly activeFilterCount: number;
  readonly mobileFiltersOpen: boolean;
  readonly filtersPanelId: string;
  readonly filtersTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onSetRouteMode: (mode: LineageRouteMode) => void;
  readonly onClearPerson: () => void;
  readonly onToggleFilters: () => void;
}

const MapToolbarPrimaryRow: React.FC<MapToolbarPrimaryRowProps> = ({
  selectedPersonId,
  selectedPerson,
  sharePageTitle,
  shareIsLiving,
  routeMode,
  activeFilterCount,
  mobileFiltersOpen,
  filtersPanelId,
  filtersTriggerRef,
  onSetRouteMode,
  onClearPerson,
  onToggleFilters,
}) => (
  <div className={cx(mapStyles, 'map-toolbar-primary-row')}>
    {selectedPersonId === 'all' ? (
      <fieldset
        data-map-route-mode="true"
        className={cx(mapStyles, 'map-route-mode')}
        aria-label="Full lineage route mode"
      >
        <button
          type="button"
          className={joinClasses(
            cx(mapStyles, 'map-route-seg-btn'),
            routeMode === 'per-person' ? 'active' : ''
          )}
          aria-pressed={routeMode === 'per-person'}
          onClick={() => {
            onSetRouteMode('per-person');
          }}
        >
          {KINLOOM_VOCABULARY.map.byPersonMode}
        </button>
        <button
          type="button"
          className={joinClasses(
            cx(mapStyles, 'map-route-seg-btn'),
            routeMode === 'chronological' ? 'active' : ''
          )}
          aria-pressed={routeMode === 'chronological'}
          onClick={() => {
            onSetRouteMode('chronological');
          }}
        >
          {KINLOOM_VOCABULARY.map.chronologicalMode}
        </button>
      </fieldset>
    ) : (
      <div className={cx(mapStyles, 'map-mobile-active-person')}>
        <span className={cx(mapStyles, 'map-mobile-active-person-name')}>
          {selectedPerson ? selectedPerson.full_name : 'Filtered person'}
        </span>
        <button
          type="button"
          className={cx(mapStyles, 'map-mobile-active-person-clear')}
          aria-label="Show all people"
          onClick={onClearPerson}
        >
          ×
        </button>
      </div>
    )}

    <button
      ref={filtersTriggerRef}
      type="button"
      className={joinClasses(
        cx(controlStyles, 'pill-btn'),
        cx(
          mapStyles,
          `map-filters-toggle-btn${mobileFiltersOpen ? ' active' : ''}${activeFilterCount > 0 ? ' has-active' : ''}`
        )
      )}
      aria-expanded={mobileFiltersOpen}
      aria-controls={filtersPanelId}
      aria-label={
        activeFilterCount > 0 ? `Map filters and eras (${activeFilterCount} active)` : 'Map filters and eras'
      }
      onClick={onToggleFilters}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path
          d="M2.5 4h11M4.5 8h7M6.5 12h3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span>Filters</span>
      {activeFilterCount > 0 && (
        <span
          className={cx(mapStyles, 'map-filters-badge')}
          data-active-count={activeFilterCount}
          aria-hidden="true"
        >
          {activeFilterCount}
        </span>
      )}
    </button>

    <SharePageButton
      pageTitle={sharePageTitle}
      isLiving={shareIsLiving}
      className={joinClasses(cx(controlStyles, 'pill-btn'), cx(mapStyles, 'map-share-btn'), 'print-hide')}
    />
  </div>
);

interface MapToolbarFiltersPanelProps {
  readonly filtersPanelId: string;
  readonly mobileFiltersOpen: boolean;
  readonly selectablePeople: readonly Person[];
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly allStopsCount: number;
  readonly populatedEras: readonly MigrationEraConfig[];
  readonly eraStopCounts: ReadonlyMap<string, number>;
  readonly activeFilterCount: number;
  readonly onClosePanel: () => void;
  readonly onSelectPersonId: (personId: string) => void;
  readonly onSelectEraId: (eraId: string) => void;
  readonly onClearAll: () => void;
}

const MapToolbarFiltersPanel: React.FC<MapToolbarFiltersPanelProps> = ({
  filtersPanelId,
  mobileFiltersOpen,
  selectablePeople,
  selectedPersonId,
  selectedEraId,
  allStopsCount,
  populatedEras,
  eraStopCounts,
  activeFilterCount,
  onClosePanel,
  onSelectPersonId,
  onSelectEraId,
  onClearAll,
}) => (
  <div
    id={filtersPanelId}
    className={cx(mapStyles, `map-toolbar-filters-panel${mobileFiltersOpen ? ' is-open' : ''}`)}
    data-filters-open={mobileFiltersOpen ? 'true' : 'false'}
  >
    <div className={cx(mapStyles, 'map-filters-sheet-header')}>
      <span className={cx(mapStyles, 'map-filters-sheet-title')}>Filters &amp; Stages</span>
      <button
        type="button"
        className={cx(mapStyles, 'map-filters-sheet-close')}
        aria-label="Close map filters"
        onClick={onClosePanel}
      >
        Done
      </button>
    </div>

    <label data-map-trace-label="true" className={cx(mapStyles, 'map-trace-label')}>
      <span className={cx(mapStyles, 'map-trace-label-text')}>Trace:</span>
      <select
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(mapStyles, 'map-trace-select'))}
        aria-label={KINLOOM_VOCABULARY.map.filterByPersonAria}
        value={selectedPersonId}
        onChange={(event) => {
          onSelectPersonId(event.target.value);
        }}
      >
        <option value="all">All People ({selectablePeople.length})</option>
        {selectablePeople.map((person) => (
          <option key={person.id} value={person.id}>
            {person.full_name} ({formatYearSpan(person.birth_year || '?', person.death_year || '?')})
          </option>
        ))}
      </select>
    </label>

    <label data-map-stage-label="true" className={cx(mapStyles, 'map-stage-label')}>
      <span className={cx(mapStyles, 'map-trace-label-text')}>Stage:</span>
      <select
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(mapStyles, 'map-stage-select'))}
        aria-label="Filter migration map by stage"
        value={selectedEraId}
        onChange={(event) => {
          onSelectEraId(event.target.value);
        }}
      >
        <option value="all">
          {KINLOOM_VOCABULARY.map.allEras} ({allStopsCount})
        </option>
        {populatedEras.map((era) => (
          <option key={era.id} value={era.id}>
            {era.label} ({eraStopCounts.get(era.id) ?? 0})
          </option>
        ))}
      </select>
    </label>

    {activeFilterCount > 0 && (
      <button type="button" className={cx(mapStyles, 'map-filters-clear-btn')} onClick={onClearAll}>
        Clear filters
      </button>
    )}
  </div>
);

export interface MapToolbarProps {
  readonly toolbarRef?: React.RefObject<HTMLDivElement | null>;
  readonly pageHeading?: string | undefined;
  readonly selectablePeople: readonly Person[];
  readonly selectedPersonId: string;
  readonly selectedEraId: string;
  readonly routeMode: LineageRouteMode;
  readonly allStopsCount: number;
  readonly migrationEras: readonly MigrationEraConfig[];
  readonly eraStopCounts: ReadonlyMap<string, number>;
  readonly stageColorMap?: ReadonlyMap<string, string>;
  readonly onSelectPersonId: (personId: string) => void;
  readonly onSelectEraId: (eraId: string) => void;
  readonly onSetRouteMode: (mode: LineageRouteMode) => void;
  readonly onClearFilters?: () => void;
}

export const MapToolbar: React.FC<MapToolbarProps> = memo(
  ({
    toolbarRef,
    pageHeading,
    selectablePeople,
    selectedPersonId,
    selectedEraId,
    routeMode,
    allStopsCount,
    migrationEras,
    eraStopCounts,
    onSelectPersonId,
    onSelectEraId,
    onSetRouteMode,
    onClearFilters,
  }) => {
    const filtersPanelId = useId();
    const internalToolbarRef = useRef<HTMLDivElement | null>(null);
    const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
    const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

    const populatedEras = useMemo(
      () => migrationEras.filter((era) => (eraStopCounts.get(era.id) ?? 0) > 0 || era.id === selectedEraId),
      [migrationEras, eraStopCounts, selectedEraId]
    );
    const selectedPerson = useMemo(
      () =>
        selectedPersonId === 'all'
          ? null
          : (selectablePeople.find((person) => person.id === selectedPersonId) ?? null),
      [selectablePeople, selectedPersonId]
    );
    const shareIsLiving = Boolean(
      selectedPerson && (selectedPerson.is_living || isRedactedLivingPlaceholder(selectedPerson))
    );
    const sharePageTitle =
      selectedPerson && !shareIsLiving
        ? `${selectedPerson.full_name} — ${KINLOOM_VOCABULARY.map.title}`
        : (pageHeading ?? KINLOOM_VOCABULARY.map.title);
    const activeFilterCount = (selectedPersonId !== 'all' ? 1 : 0) + (selectedEraId !== 'all' ? 1 : 0);

    const setCombinedToolbarRef = useCallback(
      (node: HTMLDivElement | null) => {
        internalToolbarRef.current = node;
        if (toolbarRef && 'current' in toolbarRef) {
          (toolbarRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }
      },
      [toolbarRef]
    );

    useEffect(() => {
      if (!mobileFiltersOpen) {
        return undefined;
      }
      return attachToolbarDismissListeners(internalToolbarRef, filtersTriggerRef, () => {
        setMobileFiltersOpen(false);
      });
    }, [mobileFiltersOpen]);

    return (
      <div
        ref={setCombinedToolbarRef}
        className={cx(mapStyles, `map-overlay map-toolbar${mobileFiltersOpen ? ' is-filters-open' : ''}`)}
      >
        <MapToolbarPrimaryRow
          selectedPersonId={selectedPersonId}
          selectedPerson={selectedPerson}
          sharePageTitle={sharePageTitle}
          shareIsLiving={shareIsLiving}
          routeMode={routeMode}
          activeFilterCount={activeFilterCount}
          mobileFiltersOpen={mobileFiltersOpen}
          filtersPanelId={filtersPanelId}
          filtersTriggerRef={filtersTriggerRef}
          onSetRouteMode={(mode) => {
            setMobileFiltersOpen(false);
            onSetRouteMode(mode);
          }}
          onClearPerson={() => {
            onSelectPersonId('all');
          }}
          onToggleFilters={() => {
            setMobileFiltersOpen((open) => !open);
          }}
        />

        <MapToolbarFiltersPanel
          filtersPanelId={filtersPanelId}
          mobileFiltersOpen={mobileFiltersOpen}
          selectablePeople={selectablePeople}
          selectedPersonId={selectedPersonId}
          selectedEraId={selectedEraId}
          allStopsCount={allStopsCount}
          populatedEras={populatedEras}
          eraStopCounts={eraStopCounts}
          activeFilterCount={activeFilterCount}
          onClosePanel={() => {
            setMobileFiltersOpen(false);
            filtersTriggerRef.current?.focus();
          }}
          onSelectPersonId={onSelectPersonId}
          onSelectEraId={onSelectEraId}
          onClearAll={() => {
            if (onClearFilters) {
              onClearFilters();
            } else {
              onSelectPersonId('all');
              onSelectEraId('all');
            }
            setMobileFiltersOpen(false);
          }}
        />
      </div>
    );
  }
);

MapToolbar.displayName = 'MapToolbar';
