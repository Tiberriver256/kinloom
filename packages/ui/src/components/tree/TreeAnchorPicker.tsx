import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { searchNavNext, searchNavPrev, searchNavReset } from '../../lib/searchNavigation.js';
import { formatTreeCardName } from '../../lib/treeNodeDisplay.js';
import { TREE_GENERATION_DEPTH_OPTIONS } from '../../pages/tree/treePageHelpers.js';
import treeToolbarStyles from './TreeToolbar.module.css';

export interface TreeAnchorPickerProps {
  readonly activeAnchor: Person | null;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly onSelectAnchor: (person: Person) => void;
  readonly onResetAnchor: () => void;
  readonly maxGenerations?: number | null | undefined;
  readonly onMaxGenerationsChange?: ((nextDepth: number | null) => void) | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export const TreeAnchorPicker: React.FC<TreeAnchorPickerProps> = ({
  activeAnchor,
  query,
  onQueryChange,
  candidates,
  onSelectAnchor,
  onResetAnchor,
  maxGenerations = null,
  onMaxGenerationsChange,
  onOpenChange,
}) => {
  const triggerId = useId();
  const popoverId = useId();
  const inputId = useId();
  const listboxId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [prevQuery, setPrevQuery] = useState(query);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (query !== prevQuery) {
    setPrevQuery(query);
    setActiveIdx(searchNavReset());
  }

  const setOpenState = useCallback(
    (nextOpen: boolean): void => {
      setIsOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange]
  );

  const clampedActiveIdx = useMemo(() => {
    if (candidates.length === 0) {
      return -1;
    }
    return Math.max(0, Math.min(activeIdx, candidates.length - 1));
  }, [activeIdx, candidates.length]);

  const closeFromEffect = useEffectEvent((): void => {
    setOpenState(false);
  });

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);

    const onPointerDown = (e: MouseEvent): void => {
      if (containerRef.current && e.target instanceof Node && !containerRef.current.contains(e.target)) {
        closeFromEffect();
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFromEffect();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return (): void => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen]);

  const activeCandidate = clampedActiveIdx >= 0 ? candidates[clampedActiveIdx] : undefined;
  const activeOptionId = activeCandidate ? `${listboxId}-opt-${activeCandidate.person.id}` : undefined;

  const commitAnchor = (person: Person): void => {
    onSelectAnchor(person);
    onQueryChange('');
    setOpenState(false);
    triggerRef.current?.focus();
  };

  const commitReset = (): void => {
    onResetAnchor();
    onQueryChange('');
    setOpenState(false);
    triggerRef.current?.focus();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => searchNavNext(i, candidates.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => searchNavPrev(i));
    } else if (e.key === 'Enter' && activeCandidate) {
      e.preventDefault();
      commitAnchor(activeCandidate.person);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query.length > 0) {
        onQueryChange('');
      } else {
        setOpenState(false);
        triggerRef.current?.focus();
      }
    }
  };

  const hasCustomState = activeAnchor !== null || maxGenerations !== null;
  const baseAnchorLabel = activeAnchor ? formatTreeCardName(activeAnchor.full_name, 18) : 'Default';
  const displayAnchorLabel =
    maxGenerations !== null ? `${baseAnchorLabel} · ${maxGenerations}\u00A0gen` : baseAnchorLabel;
  const triggerAriaLabel = activeAnchor
    ? `Trace from: ${activeAnchor.full_name}${maxGenerations !== null ? ` (${maxGenerations} generations)` : ''}. Select focal person`
    : `Trace from: Default${maxGenerations !== null ? ` (${maxGenerations} generations)` : ''}. Select focal person`;

  const depthOptions = useMemo(() => {
    const base: number[] = [...TREE_GENERATION_DEPTH_OPTIONS];
    if (maxGenerations !== null && !base.includes(maxGenerations)) {
      base.push(maxGenerations);
      base.sort((a, b) => a - b);
    }
    return base;
  }, [maxGenerations]);

  return (
    <div
      ref={containerRef}
      className={cx(treeToolbarStyles, `tree-anchor-picker${isOpen ? ' is-open' : ''}`)}
    >
      <div className={cx(treeToolbarStyles, `tree-anchor-control${hasCustomState ? ' is-custom' : ''}`)}>
        <button
          ref={triggerRef}
          id={triggerId}
          type="button"
          className={cx(treeToolbarStyles, `tree-anchor-trigger${hasCustomState ? ' is-custom' : ''}`)}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-controls={isOpen ? popoverId : undefined}
          aria-label={triggerAriaLabel}
          onClick={() => {
            setOpenState(!isOpen);
          }}
        >
          <span className={cx(treeToolbarStyles, 'tree-anchor-trigger-label')}>
            Trace from: <strong>{displayAnchorLabel}</strong>
          </span>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
            <path
              d="M2.5 4.25L6 7.75l3.5-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {activeAnchor && (
          <button
            type="button"
            className={cx(treeToolbarStyles, 'tree-anchor-clear-btn')}
            aria-label="Reset trace anchor to default"
            title="Reset to default"
            onClick={commitReset}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>

      {isOpen && (
        <dialog
          id={popoverId}
          open
          aria-label="Select focal person to trace ancestors from"
          className={cx(treeToolbarStyles, 'tree-search-popover tree-anchor-popover')}
          style={{ padding: 0, margin: 0, color: 'inherit' }}
        >
          <div className={cx(treeToolbarStyles, 'tree-anchor-popover-header')}>
            <label htmlFor={inputId} className={'visually-hidden'}>
              Trace ancestors from person
            </label>
            <input
              ref={inputRef}
              id={inputId}
              type="search"
              role="combobox"
              className={cx(treeToolbarStyles, 'tree-anchor-search-input')}
              placeholder="Trace ancestors from…"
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
              onKeyDown={handleInputKeyDown}
            />

            {onMaxGenerationsChange && (
              <div className={cx(treeToolbarStyles, 'tree-depth-row')}>
                <span className={cx(treeToolbarStyles, 'tree-depth-label')}>Depth</span>
                <div
                  className={cx(treeToolbarStyles, 'tree-segmented tree-depth-segmented')}
                  role="group"
                  aria-label="Generation depth"
                >
                  <button
                    type="button"
                    className={cx(
                      treeToolbarStyles,
                      `tree-depth-btn${maxGenerations === null ? ' active' : ''}`
                    )}
                    aria-pressed={maxGenerations === null}
                    onClick={() => {
                      onMaxGenerationsChange(null);
                    }}
                  >
                    All
                  </button>
                  {depthOptions.map((depth) => (
                    <button
                      key={depth}
                      type="button"
                      className={cx(
                        treeToolbarStyles,
                        `tree-depth-btn${maxGenerations === depth ? ' active' : ''}`
                      )}
                      aria-pressed={maxGenerations === depth}
                      onClick={() => {
                        onMaxGenerationsChange(depth);
                      }}
                    >
                      {depth} gen
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeAnchor && (
              <button
                type="button"
                className={cx(treeToolbarStyles, 'tree-anchor-popover-reset')}
                onClick={commitReset}
              >
                Reset to default
              </button>
            )}
          </div>

          <div
            id={listboxId}
            role="listbox"
            aria-label="Focal person candidates"
            className={cx(treeToolbarStyles, 'tree-search-listbox')}
          >
            {candidates.length === 0 ? (
              <div className={cx(treeToolbarStyles, 'tree-search-empty')}>
                No matching people for “{query.trim()}”.
              </div>
            ) : (
              candidates.map((candidate, idx) => {
                const isActive = idx === clampedActiveIdx;
                const isCurrentAnchor = activeAnchor?.id === candidate.person.id;
                const metaBits: string[] = [candidate.lifespanLabel];
                if (candidate.genLabel) {
                  metaBits.push(candidate.genLabel);
                }
                if (candidate.isOutsideCurrentBranch && candidate.branchLabel) {
                  metaBits.push(candidate.branchLabel);
                }
                if (isCurrentAnchor) {
                  metaBits.push('Spine anchor');
                }

                return (
                  <button
                    key={candidate.person.id}
                    id={`${listboxId}-opt-${candidate.person.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={cx(
                      treeToolbarStyles,
                      `tree-search-option${isActive ? ' is-active' : ''}${isCurrentAnchor ? ' is-current-anchor' : ''}`
                    )}
                    onPointerEnter={(e) => {
                      if (e.pointerType === 'mouse') {
                        setActiveIdx(idx);
                      }
                    }}
                    onMouseEnter={() => {
                      if (
                        typeof window === 'undefined' ||
                        typeof window.matchMedia !== 'function' ||
                        window.matchMedia('(hover: hover) and (pointer: fine)').matches
                      ) {
                        setActiveIdx(idx);
                      }
                    }}
                    onClick={() => {
                      commitAnchor(candidate.person);
                    }}
                  >
                    <span className={cx(treeToolbarStyles, 'tree-search-option-name')}>
                      {candidate.person.full_name}
                    </span>
                    <span className={cx(treeToolbarStyles, 'tree-search-option-meta')}>
                      {metaBits.join(' · ')}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </dialog>
      )}
    </div>
  );
};
