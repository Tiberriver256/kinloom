import type React from 'react';
import { useEffect, useRef } from 'react';
import type { UseComboboxListboxResult } from '../../hooks/useComboboxListbox.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { ComboboxOption } from '../atoms/ComboboxOption.js';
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

type TreeSearchComboboxBindings = Pick<
  UseComboboxListboxResult<TreeSearchCandidate>,
  'getInputProps' | 'getListboxProps' | 'getOptionProps'
>;

export interface TreePersonSearchListboxProps {
  readonly query: string;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly activeIndex: number;
  readonly getListboxProps: TreeSearchComboboxBindings['getListboxProps'];
  readonly getOptionProps: TreeSearchComboboxBindings['getOptionProps'];
}

export const TreePersonSearchListbox: React.FC<TreePersonSearchListboxProps> = ({
  query,
  candidates,
  activeIndex,
  getListboxProps,
  getOptionProps,
}) => (
  <div
    {...getListboxProps({
      'aria-label': 'Matching people in family tree',
      className: cx(treeToolbarStyles, 'tree-search-listbox'),
    })}
  >
    {candidates.length === 0 ? (
      <div className={cx(treeToolbarStyles, 'tree-search-empty')}>
        No matching people for “{query.trim()}”.
      </div>
    ) : (
      candidates.map((candidate, idx) => {
        const isActive = idx === activeIndex;
        return (
          <ComboboxOption
            key={candidate.person.id}
            {...getOptionProps(candidate, idx, {
              className: cx(treeToolbarStyles, `tree-search-option${isActive ? ' is-active' : ''}`),
            })}
          >
            <span className={cx(treeToolbarStyles, 'tree-search-option-name')}>
              {candidate.person.full_name}
            </span>
            <span className={cx(treeToolbarStyles, 'tree-search-option-meta')}>
              {buildSearchCandidateMeta(candidate)}
            </span>
          </ComboboxOption>
        );
      })
    )}
  </div>
);

export interface TreePersonSearchDesktopProps extends TreeSearchComboboxBindings {
  readonly inputId: string;
  readonly desktopContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly desktopInputRef: React.RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly showDesktopDropdown: boolean;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly activeIndex: number;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onDesktopOpenChange: (nextOpen: boolean) => void;
}

export const TreePersonSearchDesktop: React.FC<TreePersonSearchDesktopProps> = ({
  inputId,
  desktopContainerRef,
  desktopInputRef,
  query,
  showDesktopDropdown,
  candidates,
  activeIndex,
  getInputProps,
  getListboxProps,
  getOptionProps,
  onQueryChange,
  onDesktopOpenChange,
}) => {
  const statusAnnouncement = useTreeSearchAnnouncement(showDesktopDropdown, query, candidates.length);

  return (
    <div ref={desktopContainerRef} className={cx(treeToolbarStyles, 'tree-search-desktop')}>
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
        {...getInputProps({
          id: inputId,
          type: 'search',
          className: cx(treeToolbarStyles, 'tree-search-input'),
          placeholder: 'Find person…',
          value: query,
          spellCheck: false,
          autoComplete: 'off',
          onFocus: () => {
            onDesktopOpenChange(true);
          },
          onChange: (e) => {
            onQueryChange(e.target.value);
            onDesktopOpenChange(true);
          },
        })}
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
            query={query}
            candidates={candidates}
            activeIndex={activeIndex}
            getListboxProps={getListboxProps}
            getOptionProps={getOptionProps}
          />
        </div>
      )}
    </div>
  );
};

export interface TreePersonSearchMobileProps extends TreeSearchComboboxBindings {
  readonly inputId: string;
  readonly listboxId: string;
  readonly mobileOpen: boolean;
  readonly mobileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly mobilePopoverRef: React.RefObject<HTMLDivElement | null>;
  readonly query: string;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly activeIndex: number;
  readonly onToggleMobileOpen: () => void;
  readonly onCloseMobile: () => void;
  readonly onQueryChange: (nextQuery: string) => void;
}

export const TreePersonSearchMobile: React.FC<TreePersonSearchMobileProps> = ({
  inputId,
  listboxId,
  mobileOpen,
  mobileInputRef,
  mobilePopoverRef,
  query,
  candidates,
  activeIndex,
  getInputProps,
  getListboxProps,
  getOptionProps,
  onToggleMobileOpen,
  onCloseMobile,
  onQueryChange,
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
              {...getInputProps({
                id: `${inputId}-mobile`,
                type: 'search',
                className: cx(treeToolbarStyles, 'tree-search-mobile-input'),
                placeholder: 'Find person by name or year…',
                value: query,
                spellCheck: false,
                autoComplete: 'off',
                onChange: (e) => {
                  onQueryChange(e.target.value);
                },
              })}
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
            query={query}
            candidates={candidates}
            activeIndex={activeIndex}
            getListboxProps={getListboxProps}
            getOptionProps={getOptionProps}
          />
        </div>
      )}
    </>
  );
};
