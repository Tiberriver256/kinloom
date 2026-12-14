import type { Person } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import treeToolbarStyles from './TreeToolbar.module.css';

const TREE_SEARCH_ANNOUNCEMENT_DEBOUNCE_MS = 250;

export function formatTreeSearchStatusMessage(query: string, candidateCount: number): string {
  const trimmed = query.trim();
  if (!trimmed) {
    return '';
  }
  if (candidateCount === 0) {
    return `No matching people for “${trimmed}”.`;
  }
  const noun = candidateCount === 1 ? 'matching person' : 'matching people';
  return `${candidateCount} ${noun} for “${trimmed}”.`;
}

function useTreeSearchAnnouncement(isOpen: boolean, query: string, candidateCount: number): string {
  const { message, announce, clear } = useStatusAnnouncement({
    debounceMs: TREE_SEARCH_ANNOUNCEMENT_DEBOUNCE_MS,
  });
  const prevStateRef = useRef<{
    readonly isOpen: boolean;
    readonly query: string;
    readonly count: number;
  }>({ isOpen, query, count: candidateCount });

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = { isOpen, query, count: candidateCount };
    if (prev.isOpen === isOpen && prev.query === query && prev.count === candidateCount) {
      return;
    }
    const nextMessage = isOpen ? formatTreeSearchStatusMessage(query, candidateCount) : '';
    if (nextMessage) {
      announce(nextMessage);
    } else {
      clear();
    }
  }, [isOpen, query, candidateCount, announce, clear]);

  return message;
}

function buildSearchCandidateMeta(candidate: TreeSearchCandidate): string {
  const metaBits: string[] = [candidate.lifespanLabel];
  if (candidate.genLabel) {
    metaBits.push(candidate.genLabel);
  }
  if (candidate.isOutsideCurrentBranch && candidate.branchLabel) {
    metaBits.push(candidate.branchLabel);
  } else if (candidate.isCollapsed) {
    metaBits.push(KINLOOM_VOCABULARY.tree.moreSiblingsTag);
  } else if (candidate.isOutsideCurrentMode) {
    metaBits.push(KINLOOM_VOCABULARY.tree.fullTree);
  }
  return metaBits.join(' · ');
}

function isFinePointerHover(): boolean {
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
  );
}

export interface TreePersonSearchListboxProps {
  readonly listboxId: string;
  readonly query: string;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly clampedActiveIdx: number;
  readonly onSetActiveIdx: (idx: number) => void;
  readonly onSelectCandidate: (person: Person) => void;
}

export const TreePersonSearchListbox: React.FC<TreePersonSearchListboxProps> = ({
  listboxId,
  query,
  candidates,
  clampedActiveIdx,
  onSetActiveIdx,
  onSelectCandidate,
}) => (
  <div
    id={listboxId}
    role="listbox"
    aria-label="Matching people in family tree"
    className={cx(treeToolbarStyles, 'tree-search-listbox')}
  >
    {candidates.length === 0 ? (
      <div className={cx(treeToolbarStyles, 'tree-search-empty')}>
        No matching people for “{query.trim()}”.
      </div>
    ) : (
      candidates.map((candidate, idx) => {
        const isActive = idx === clampedActiveIdx;
        return (
          <button
            key={candidate.person.id}
            id={`${listboxId}-opt-${candidate.person.id}`}
            type="button"
            role="option"
            aria-selected={isActive}
            className={cx(treeToolbarStyles, `tree-search-option${isActive ? ' is-active' : ''}`)}
            onPointerEnter={(e) => {
              if (e.pointerType === 'mouse') {
                onSetActiveIdx(idx);
              }
            }}
            onMouseEnter={() => {
              if (isFinePointerHover()) {
                onSetActiveIdx(idx);
              }
            }}
            onClick={() => {
              onSelectCandidate(candidate.person);
            }}
          >
            <span className={cx(treeToolbarStyles, 'tree-search-option-name')}>
              {candidate.person.full_name}
            </span>
            <span className={cx(treeToolbarStyles, 'tree-search-option-meta')}>
              {buildSearchCandidateMeta(candidate)}
            </span>
          </button>
        );
      })
    )}
  </div>
);

export interface TreePersonSearchDesktopProps {
  readonly inputId: string;
  readonly listboxId: string;
  readonly desktopInputRef: React.RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly showDesktopDropdown: boolean;
  readonly activeOptionId: string | undefined;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly clampedActiveIdx: number;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onDesktopOpenChange: (nextOpen: boolean) => void;
  readonly onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onSetActiveIdx: (idx: number) => void;
  readonly onCommitSelection: (person: Person) => void;
}

export const TreePersonSearchDesktop: React.FC<TreePersonSearchDesktopProps> = ({
  inputId,
  listboxId,
  desktopInputRef,
  query,
  showDesktopDropdown,
  activeOptionId,
  candidates,
  clampedActiveIdx,
  onQueryChange,
  onDesktopOpenChange,
  onKeyDown,
  onSetActiveIdx,
  onCommitSelection,
}) => {
  const blurCloseTimer = useManagedTimeout();
  const statusAnnouncement = useTreeSearchAnnouncement(showDesktopDropdown, query, candidates.length);

  return (
    <div className={cx(treeToolbarStyles, 'tree-search-desktop')}>
      <StatusAnnouncer message={statusAnnouncement} />
      <label htmlFor={inputId} className={'visually-hidden'}>
        Find person in family tree
      </label>
      <span className={cx(treeToolbarStyles, 'tree-search-icon')} aria-hidden="true">
        <svg viewBox="0 0 20 20" width="14" height="14" focusable="false" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
          <path d="M13 13l4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </span>
      <input
        ref={desktopInputRef}
        id={inputId}
        type="search"
        role="combobox"
        className={cx(treeToolbarStyles, 'tree-search-input')}
        placeholder="Find person…"
        value={query}
        spellCheck={false}
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={showDesktopDropdown}
        aria-controls={listboxId}
        aria-activedescendant={showDesktopDropdown ? activeOptionId : undefined}
        onFocus={() => {
          blurCloseTimer.cancel();
          onDesktopOpenChange(true);
        }}
        onBlur={() => {
          blurCloseTimer.schedule(() => {
            onDesktopOpenChange(false);
          }, 140);
        }}
        onChange={(e) => {
          onQueryChange(e.target.value);
          onDesktopOpenChange(true);
        }}
        onKeyDown={onKeyDown}
      />
      {query.length > 0 && (
        <button
          type="button"
          className={cx(treeToolbarStyles, 'tree-search-clear')}
          aria-label="Clear person search"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={() => {
            onQueryChange('');
            desktopInputRef.current?.focus();
          }}
        >
          ✕
        </button>
      )}
      {showDesktopDropdown && (
        // biome-ignore lint/a11y/noStaticElementInteractions: prevents input blur while clicking dropdown items
        <div
          className={cx(treeToolbarStyles, 'tree-search-popover')}
          onMouseDown={(e) => {
            e.preventDefault();
          }}
        >
          <TreePersonSearchListbox
            listboxId={listboxId}
            query={query}
            candidates={candidates}
            clampedActiveIdx={clampedActiveIdx}
            onSetActiveIdx={onSetActiveIdx}
            onSelectCandidate={onCommitSelection}
          />
        </div>
      )}
    </div>
  );
};

export interface TreePersonSearchMobileProps {
  readonly inputId: string;
  readonly listboxId: string;
  readonly mobileOpen: boolean;
  readonly mobileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly mobilePopoverRef: React.RefObject<HTMLDivElement | null>;
  readonly query: string;
  readonly activeOptionId: string | undefined;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly clampedActiveIdx: number;
  readonly onToggleMobileOpen: () => void;
  readonly onCloseMobile: () => void;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly onSetActiveIdx: (idx: number) => void;
  readonly onCommitSelection: (person: Person) => void;
}

export const TreePersonSearchMobile: React.FC<TreePersonSearchMobileProps> = ({
  inputId,
  listboxId,
  mobileOpen,
  mobileInputRef,
  mobilePopoverRef,
  query,
  activeOptionId,
  candidates,
  clampedActiveIdx,
  onToggleMobileOpen,
  onCloseMobile,
  onQueryChange,
  onKeyDown,
  onSetActiveIdx,
  onCommitSelection,
}) => {
  const statusAnnouncement = useTreeSearchAnnouncement(mobileOpen, query, candidates.length);

  return (
    <>
      <StatusAnnouncer message={statusAnnouncement} />
      <button
        type="button"
        className={joinClasses(
          cx(controlStyles, 'pill-btn'),
          cx(treeToolbarStyles, 'tree-search-toggle-btn'),
          mobileOpen ? ' active' : ''
        )}
        aria-label="Find person in tree"
        aria-expanded={mobileOpen}
        aria-controls={mobileOpen ? listboxId : undefined}
        title="Find person"
        onClick={onToggleMobileOpen}
      >
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M13 13l4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>

      {mobileOpen && (
        <div ref={mobilePopoverRef} className={cx(treeToolbarStyles, 'tree-search-popover is-mobile-open')}>
          <div className={cx(treeToolbarStyles, 'tree-search-mobile-bar')}>
            <label htmlFor={`${inputId}-mobile`} className={'visually-hidden'}>
              Find person in family tree
            </label>
            <input
              ref={mobileInputRef}
              id={`${inputId}-mobile`}
              type="search"
              role="combobox"
              className={cx(treeToolbarStyles, 'tree-search-mobile-input')}
              placeholder="Find person by name or year…"
              value={query}
              spellCheck={false}
              autoComplete="off"
              aria-autocomplete="list"
              aria-expanded={true}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              onChange={(e) => {
                onQueryChange(e.target.value);
              }}
              onKeyDown={onKeyDown}
            />
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(treeToolbarStyles, 'tree-search-mobile-close')
              )}
              onClick={onCloseMobile}
            >
              Done
            </button>
          </div>
          <TreePersonSearchListbox
            listboxId={listboxId}
            query={query}
            candidates={candidates}
            clampedActiveIdx={clampedActiveIdx}
            onSetActiveIdx={onSetActiveIdx}
            onSelectCandidate={onCommitSelection}
          />
        </div>
      )}
    </>
  );
};
