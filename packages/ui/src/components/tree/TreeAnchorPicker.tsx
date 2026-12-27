import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { searchNavNext, searchNavPrev, searchNavReset } from '../../lib/searchNavigation.js';
import { buildAnchorDisplayLabels, TreeAnchorPickerPopover } from './TreeAnchorPickerPopover.js';
import treeToolbarStyles from './TreeToolbar.module.css';

export interface TreeAnchorPickerProps {
  readonly activeAnchor: Person | null;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly onSelectAnchor: (person: Person) => void;
  readonly onResetAnchor: () => void;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

function handleAnchorPickerKeyDown(params: {
  readonly e: React.KeyboardEvent<HTMLInputElement>;
  readonly candidatesCount: number;
  readonly activeCandidate: TreeSearchCandidate | undefined;
  readonly query: string;
  readonly setActiveIdx: React.Dispatch<React.SetStateAction<number>>;
  readonly commitAnchor: (person: Person) => void;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onCloseToTrigger: () => void;
}): void {
  const {
    e,
    candidatesCount,
    activeCandidate,
    query,
    setActiveIdx,
    commitAnchor,
    onQueryChange,
    onCloseToTrigger,
  } = params;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    setActiveIdx((i) => searchNavNext(i, candidatesCount));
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
      onCloseToTrigger();
    }
  }
}

interface QueryScopedActiveIndex {
  readonly query: string;
  readonly index: number;
}

export const TreeAnchorPicker: React.FC<TreeAnchorPickerProps> = ({
  activeAnchor,
  query,
  onQueryChange,
  candidates,
  onSelectAnchor,
  onResetAnchor,
  onOpenChange,
}) => {
  const triggerId = useId();
  const popoverId = useId();
  const inputId = useId();
  const listboxId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [navState, setNavState] = useState<QueryScopedActiveIndex>(() => ({
    query,
    index: searchNavReset(),
  }));

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const activeIdx = navState.query === query ? navState.index : searchNavReset();

  const setActiveIdx = useCallback(
    (next: React.SetStateAction<number>): void => {
      setNavState((prev) => {
        const currentIdx = prev.query === query ? prev.index : searchNavReset();
        const nextIdx = typeof next === 'function' ? next(currentIdx) : next;
        if (prev.query === query && prev.index === nextIdx) {
          return prev;
        }
        return { query, index: nextIdx };
      });
    },
    [query]
  );

  const handleQueryChange = useCallback(
    (nextQuery: string): void => {
      const resetIdx = searchNavReset();
      if (navState.index !== resetIdx) {
        setNavState({ query: nextQuery, index: resetIdx });
      }
      onQueryChange(nextQuery);
    },
    [navState.index, onQueryChange]
  );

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
    handleQueryChange('');
    setOpenState(false);
    triggerRef.current?.focus();
  };

  const commitReset = (): void => {
    onResetAnchor();
    handleQueryChange('');
    setOpenState(false);
    triggerRef.current?.focus();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    handleAnchorPickerKeyDown({
      e,
      candidatesCount: candidates.length,
      activeCandidate,
      query,
      setActiveIdx,
      commitAnchor,
      onQueryChange: handleQueryChange,
      onCloseToTrigger: () => {
        setOpenState(false);
        triggerRef.current?.focus();
      },
    });
  };

  const { hasCustomState, displayAnchorLabel, triggerAriaLabel } = buildAnchorDisplayLabels(activeAnchor);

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
            Center on: <strong>{displayAnchorLabel}</strong>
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
        <TreeAnchorPickerPopover
          popoverId={popoverId}
          inputId={inputId}
          listboxId={listboxId}
          inputRef={inputRef}
          activeAnchor={activeAnchor}
          query={query}
          onQueryChange={handleQueryChange}
          onInputKeyDown={handleInputKeyDown}
          activeOptionId={activeOptionId}
          candidates={candidates}
          clampedActiveIdx={clampedActiveIdx}
          onSetActiveIdx={setActiveIdx}
          onCommitAnchor={commitAnchor}
          onCommitReset={commitReset}
        />
      )}
    </div>
  );
};
