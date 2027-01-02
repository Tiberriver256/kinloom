import type { Person } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { Select } from '../../components/Select.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import kinshipStyles from '../KinshipPage.module.css';
import { formatKinshipPersonOption, type ResolvedKinshipPreset } from './kinshipPageHelpers.js';

export interface KinshipSelectorCardProps {
  readonly selectableCount: number;
  readonly filterExpanded: boolean;
  readonly filterPanelId: string;
  readonly filterInputRef: React.RefObject<HTMLInputElement | null>;
  readonly personFilter: string;
  readonly normalizedFilter: string;
  readonly filteredCount: number;
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly personA?: Person | undefined;
  readonly personB?: Person | undefined;
  readonly fromOptions: readonly Person[];
  readonly toOptions: readonly Person[];
  readonly isMobile?: boolean;
  readonly mobileSelectorExpanded?: boolean;
  readonly onToggleMobileSelector?: () => void;
  readonly onPersonFilterChange: (next: string) => void;
  readonly onSyncPair: (nextFromId: string, nextToId: string) => void;
}

const KinshipPairSummaryBar: React.FC<{
  readonly personA: Person;
  readonly personB: Person;
  readonly expanded: boolean;
  readonly panelId: string;
  readonly summaryId: string;
  readonly onSwap: () => void;
  readonly onToggle?: (() => void) | undefined;
}> = ({ personA, personB, expanded, panelId, summaryId, onSwap, onToggle }) => (
  <div className={cx(kinshipStyles, 'kinship-pair-summary')}>
    <div id={summaryId} className={cx(kinshipStyles, 'kinship-pair-summary-names')}>
      <span>{personA.full_name}</span>
      <span className={cx(kinshipStyles, 'kinship-pair-summary-sep')} aria-hidden="true">
        {' ⇄ '}
      </span>
      <span>{personB.full_name}</span>
    </div>
    <div className={cx(kinshipStyles, 'kinship-pair-summary-actions')}>
      {!expanded && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'cta-btn-secondary'),
            cx(kinshipStyles, 'kinship-pair-swap-btn')
          )}
          onClick={onSwap}
          aria-label="Swap relatives"
          title="Swap Person A and Person B"
        >
          <span aria-hidden="true">⇄</span>
        </button>
      )}
      <button
        type="button"
        className={joinClasses(
          cx(controlStyles, 'pill-btn'),
          cx(kinshipStyles, `kinship-pair-toggle-btn${expanded ? ' is-open' : ''}`)
        )}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-describedby={summaryId}
        onClick={onToggle}
      >
        {expanded ? 'Done' : 'Change'}
      </button>
    </div>
  </div>
);

const KinshipSearchRow: React.FC<{
  readonly filterPanelId: string;
  readonly filterInputRef: React.RefObject<HTMLInputElement | null>;
  readonly personFilter: string;
  readonly trimmedFilter: string;
  readonly normalizedFilter: string;
  readonly statusText: string;
  readonly onPersonFilterChange: (next: string) => void;
}> = ({
  filterPanelId,
  filterInputRef,
  personFilter,
  trimmedFilter,
  normalizedFilter,
  statusText,
  onPersonFilterChange,
}) => (
  <>
    <div id={filterPanelId} className={cx(kinshipStyles, 'kinship-search-row')}>
      <input
        ref={filterInputRef}
        type="search"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        enterKeyHint="search"
        className={joinClasses(cx(controlStyles, 'search-input'), cx(kinshipStyles, 'kinship-search-input'))}
        placeholder="Filter relatives by name or year…"
        value={personFilter}
        onChange={(e) => {
          onPersonFilterChange(e.target.value);
        }}
        onBlur={() => {
          if (personFilter !== trimmedFilter) {
            onPersonFilterChange(trimmedFilter);
          }
        }}
        aria-label="Filter relatives by name or year"
      />
      {normalizedFilter && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(kinshipStyles, 'kinship-search-clear-btn')
          )}
          aria-label="Clear relative filter"
          onClick={() => {
            onPersonFilterChange('');
          }}
        >
          Clear
        </button>
      )}
    </div>
    {normalizedFilter && (
      <p
        className={cx(controlStyles, 'empty-ring-note')}
        style={{ margin: '6px 0 0', fontSize: 'var(--text-xs)' }}
      >
        {statusText}
      </p>
    )}
  </>
);

function useKinshipFilterAnnouncement(params: {
  readonly showSearch: boolean;
  readonly normalizedFilter: string;
  readonly filteredCount: number;
  readonly statusText: string;
}): string {
  const { showSearch, normalizedFilter, filteredCount, statusText } = params;
  const {
    message: filterAnnouncement,
    announce: announceFilter,
    clear: clearFilterAnnouncement,
  } = useStatusAnnouncement({
    debounceMs: 250,
  });
  const prevStateRef = useRef<{
    readonly showSearch: boolean;
    readonly filter: string;
    readonly count: number;
  }>({ showSearch, filter: normalizedFilter, count: filteredCount });

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = { showSearch, filter: normalizedFilter, count: filteredCount };
    if (prev.showSearch === showSearch && prev.filter === normalizedFilter && prev.count === filteredCount) {
      return;
    }
    if (!showSearch) {
      clearFilterAnnouncement();
      return;
    }
    if (normalizedFilter) {
      announceFilter(statusText);
    } else if (prev.filter) {
      announceFilter('Relative filter cleared.', { immediate: true });
    } else {
      clearFilterAnnouncement();
    }
  }, [showSearch, normalizedFilter, filteredCount, statusText, announceFilter, clearFilterAnnouncement]);

  return filterAnnouncement;
}

function formatKinshipFilterStatus(filteredCount: number, trimmedFilter: string): string {
  if (filteredCount === 0) {
    return `No relatives match “${trimmedFilter}”.`;
  }
  const noun = filteredCount === 1 ? 'relative' : 'relatives';
  return `${filteredCount} ${noun} matching “${trimmedFilter}”`;
}

const MAX_VISIBLE_KINSHIP_OPTIONS = 100;

function limitKinshipOptions(
  options: readonly Person[],
  selectedId: string,
  limit: number
): readonly Person[] {
  if (options.length <= limit) {
    return options;
  }
  const sliced = options.slice(0, limit);
  if (!selectedId || sliced.some((p) => p.id === selectedId)) {
    return sliced;
  }
  const selected = options.find((p) => p.id === selectedId);
  if (!selected) {
    return sliced;
  }
  return [selected, ...options.slice(0, limit - 1)];
}

const KinshipSelectorGrid: React.FC<{
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly fromOptions: readonly Person[];
  readonly toOptions: readonly Person[];
  readonly onSyncPair: (nextFromId: string, nextToId: string) => void;
}> = ({ effectiveFromId, effectiveToId, fromOptions, toOptions, onSyncPair }) => {
  const visibleFromOptions = limitKinshipOptions(fromOptions, effectiveFromId, MAX_VISIBLE_KINSHIP_OPTIONS);
  const visibleToOptions = limitKinshipOptions(toOptions, effectiveToId, MAX_VISIBLE_KINSHIP_OPTIONS);
  const totalCount = Math.max(fromOptions.length, toOptions.length);
  const isTruncated = totalCount > MAX_VISIBLE_KINSHIP_OPTIONS;

  return (
    <>
      <div className={cx(kinshipStyles, 'kinship-selector-grid')}>
        <label className={cx(kinshipStyles, 'kinship-field kinship-field-a')}>
          <span>Person A</span>
          <Select
            variant="compact"
            value={effectiveFromId}
            onChange={(e) => {
              onSyncPair(e.target.value, effectiveToId);
            }}
          >
            {visibleFromOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {formatKinshipPersonOption(p)}
              </option>
            ))}
          </Select>
        </label>

        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'cta-btn-secondary'),
            cx(kinshipStyles, 'kinship-swap-btn')
          )}
          onClick={() => {
            onSyncPair(effectiveToId, effectiveFromId);
          }}
          aria-label="Swap relatives"
          title="Swap Person A and Person B"
        >
          <span aria-hidden="true">⇄</span>
          <span className={cx(kinshipStyles, 'kinship-swap-text')}> Swap</span>
        </button>

        <label className={cx(kinshipStyles, 'kinship-field kinship-field-b')}>
          <span>Person B</span>
          <Select
            variant="compact"
            value={effectiveToId}
            onChange={(e) => {
              onSyncPair(effectiveFromId, e.target.value);
            }}
          >
            {visibleToOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {formatKinshipPersonOption(p)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {isTruncated && (
        <p
          className={cx(controlStyles, 'empty-ring-note')}
          style={{ margin: '6px 0 0', fontSize: 'var(--text-xs)' }}
        >
          Showing first {MAX_VISIBLE_KINSHIP_OPTIONS} of {totalCount} relatives — filter by name or year to
          narrow.
        </p>
      )}
    </>
  );
};

export const KinshipSelectorCard: React.FC<KinshipSelectorCardProps> = ({
  selectableCount,
  filterExpanded,
  filterPanelId,
  filterInputRef,
  personFilter,
  normalizedFilter,
  filteredCount,
  effectiveFromId,
  effectiveToId,
  personA,
  personB,
  fromOptions,
  toOptions,
  isMobile = false,
  mobileSelectorExpanded = false,
  onToggleMobileSelector,
  onPersonFilterChange,
  onSyncPair,
}) => {
  const selectorPanelId = useId();
  const pairSummaryId = useId();
  const canCollapseMobile = isMobile && Boolean(personA && personB);
  const showControls = !canCollapseMobile || mobileSelectorExpanded;
  const searchTriggerActive = canCollapseMobile
    ? mobileSelectorExpanded
    : filterExpanded || Boolean(normalizedFilter);
  const showSearch = selectableCount > 12 && searchTriggerActive;
  const trimmedFilter = personFilter.trim();
  const statusText = formatKinshipFilterStatus(filteredCount, trimmedFilter);
  const filterAnnouncement = useKinshipFilterAnnouncement({
    showSearch,
    normalizedFilter,
    filteredCount,
    statusText,
  });
  const collapsedClass = canCollapseMobile && !mobileSelectorExpanded ? ' is-mobile-collapsed' : '';

  return (
    <section className={cx(kinshipStyles, `kinship-selector-card print-hide${collapsedClass}`)}>
      <StatusAnnouncer message={filterAnnouncement} />
      {canCollapseMobile && personA && personB && (
        <KinshipPairSummaryBar
          personA={personA}
          personB={personB}
          expanded={mobileSelectorExpanded}
          panelId={selectorPanelId}
          summaryId={pairSummaryId}
          onSwap={() => {
            onSyncPair(effectiveToId, effectiveFromId);
          }}
          onToggle={onToggleMobileSelector}
        />
      )}
      {showControls && (
        <div
          id={selectorPanelId}
          className={cx(kinshipStyles, canCollapseMobile ? 'kinship-selector-drawer' : '')}
        >
          {showSearch && (
            <KinshipSearchRow
              filterPanelId={filterPanelId}
              filterInputRef={filterInputRef}
              personFilter={personFilter}
              trimmedFilter={trimmedFilter}
              normalizedFilter={normalizedFilter}
              statusText={statusText}
              onPersonFilterChange={onPersonFilterChange}
            />
          )}
          <KinshipSelectorGrid
            effectiveFromId={effectiveFromId}
            effectiveToId={effectiveToId}
            fromOptions={fromOptions}
            toOptions={toOptions}
            onSyncPair={onSyncPair}
          />
        </div>
      )}
    </section>
  );
};

export interface KinshipExamplesBarProps {
  readonly visiblePresets: readonly ResolvedKinshipPreset[];
  readonly visiblePresetsKey: string;
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly resultSectionRef: React.RefObject<HTMLElement | null>;
  readonly onSelectPreset: (fromId: string, toId: string) => void;
}

export const KinshipExamplesBar: React.FC<KinshipExamplesBarProps> = ({
  visiblePresets,
  visiblePresetsKey,
  effectiveFromId,
  effectiveToId,
  resultSectionRef,
  onSelectPreset,
}) => {
  const examplesRailRef = useRef<HTMLDivElement | null>(null);
  const resetKey = `${visiblePresetsKey}|${effectiveFromId}|${effectiveToId}`;
  const prevResetKeyRef = useRef<string>(resetKey);

  useHorizontalScrollFade(examplesRailRef, visiblePresetsKey);

  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) {
      return;
    }
    prevResetKeyRef.current = resetKey;
    if (examplesRailRef.current && (visiblePresetsKey || effectiveFromId || effectiveToId)) {
      examplesRailRef.current.scrollLeft = 0;
    }
  }, [resetKey, visiblePresetsKey, effectiveFromId, effectiveToId]);

  if (visiblePresets.length === 0) {
    return null;
  }

  return (
    <div
      className={joinClasses(
        cx(controlStyles, 'filter-bar print-hide'),
        cx(kinshipStyles, 'kinship-examples-bar')
      )}
    >
      <span className={cx(kinshipStyles, 'kinship-examples-label')}>Examples:</span>
      <div ref={examplesRailRef} className={cx(kinshipStyles, 'kinship-examples-rail')}>
        {visiblePresets.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(kinshipStyles, 'kinship-example-chip'))}
            title={preset.note}
            onClick={() => {
              onSelectPreset(preset.fromId, preset.toId);
              window.requestAnimationFrame(() => {
                const target = resultSectionRef.current;
                if (target && typeof target.scrollIntoView === 'function') {
                  target.scrollIntoView({
                    behavior: scrollBehaviorForMotion(),
                    block: 'start',
                  });
                }
              });
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
};
