import type { Person } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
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
  readonly fromOptions: readonly Person[];
  readonly toOptions: readonly Person[];
  readonly onPersonFilterChange: (next: string) => void;
  readonly onSyncPair: (nextFromId: string, nextToId: string) => void;
}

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
  fromOptions,
  toOptions,
  onPersonFilterChange,
  onSyncPair,
}) => {
  const showSearch = selectableCount > 12 && (filterExpanded || Boolean(normalizedFilter));
  const trimmedFilter = personFilter.trim();
  const statusText =
    filteredCount === 0
      ? `No relatives match “${trimmedFilter}”.`
      : `${filteredCount} ${filteredCount === 1 ? 'relative' : 'relatives'} matching “${trimmedFilter}”`;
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

  return (
    <section className={cx(kinshipStyles, 'kinship-selector-card print-hide')}>
      <StatusAnnouncer message={filterAnnouncement} />
      {showSearch && (
        <div id={filterPanelId} className={cx(kinshipStyles, 'kinship-search-row')}>
          <input
            ref={filterInputRef}
            type="search"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            enterKeyHint="search"
            className={joinClasses(
              cx(controlStyles, 'search-input'),
              cx(kinshipStyles, 'kinship-search-input')
            )}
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
      )}
      {showSearch && normalizedFilter && (
        <p
          className={cx(controlStyles, 'empty-ring-note')}
          style={{ margin: '6px 0 0', fontSize: 'var(--text-xs)' }}
        >
          {statusText}
        </p>
      )}

      <div className={cx(kinshipStyles, 'kinship-selector-grid')}>
        <label className={cx(kinshipStyles, 'kinship-field kinship-field-a')}>
          <span>Person A</span>
          <select
            className={cx(controlStyles, 'pill-btn')}
            value={effectiveFromId}
            onChange={(e) => {
              onSyncPair(e.target.value, effectiveToId);
            }}
          >
            {fromOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {formatKinshipPersonOption(p)}
              </option>
            ))}
          </select>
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
          <select
            className={cx(controlStyles, 'pill-btn')}
            value={effectiveToId}
            onChange={(e) => {
              onSyncPair(effectiveFromId, e.target.value);
            }}
          >
            {toOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {formatKinshipPersonOption(p)}
              </option>
            ))}
          </select>
        </label>
      </div>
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

  useHorizontalScrollFade(examplesRailRef, visiblePresetsKey);

  useEffect(() => {
    if (examplesRailRef.current && (visiblePresetsKey || effectiveFromId || effectiveToId)) {
      examplesRailRef.current.scrollLeft = 0;
    }
  }, [visiblePresetsKey, effectiveFromId, effectiveToId]);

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
