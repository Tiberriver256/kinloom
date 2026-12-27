import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { searchNavNext, searchNavPrev, searchNavReset } from '../../lib/searchNavigation.js';
import { TreePersonSearchDesktop, TreePersonSearchMobile } from './TreePersonSearchParts.js';

export interface TreePersonSearchProps {
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly onSelectCandidate: (person: Person) => void;
  readonly mobileOpen: boolean;
  readonly onMobileOpenChange: (open: boolean) => void;
  readonly onDesktopOpenChange?: ((open: boolean) => void) | undefined;
}

interface QueryScopedActiveIndex {
  readonly query: string;
  readonly index: number;
}

function handlePersonSearchKeyDown(params: {
  readonly e: React.KeyboardEvent<HTMLInputElement>;
  readonly isOpen: boolean;
  readonly mobileOpen: boolean;
  readonly candidatesCount: number;
  readonly activeCandidate: TreeSearchCandidate | undefined;
  readonly query: string;
  readonly updateDesktopOpen: (nextOpen: boolean) => void;
  readonly onMobileOpenChange: (open: boolean) => void;
  readonly setActiveIdx: React.Dispatch<React.SetStateAction<number>>;
  readonly commitSelection: (person: Person) => void;
  readonly onQueryChange: (nextQuery: string) => void;
}): void {
  const {
    e,
    isOpen,
    mobileOpen,
    candidatesCount,
    activeCandidate,
    query,
    updateDesktopOpen,
    onMobileOpenChange,
    setActiveIdx,
    commitSelection,
    onQueryChange,
  } = params;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!isOpen && !mobileOpen) {
      updateDesktopOpen(true);
    }
    setActiveIdx((i) => searchNavNext(i, candidatesCount));
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (!isOpen && !mobileOpen) {
      updateDesktopOpen(true);
    }
    setActiveIdx((i) => searchNavPrev(i));
  } else if (e.key === 'Enter' && activeCandidate) {
    e.preventDefault();
    commitSelection(activeCandidate.person);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (query.length > 0) {
      onQueryChange('');
    } else {
      updateDesktopOpen(false);
      onMobileOpenChange(false);
      e.currentTarget.blur();
    }
  }
}

export const TreePersonSearch: React.FC<TreePersonSearchProps> = ({
  query,
  onQueryChange,
  candidates,
  onSelectCandidate,
  mobileOpen,
  onMobileOpenChange,
  onDesktopOpenChange,
}) => {
  const inputId = useId();
  const listboxId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [navState, setNavState] = useState<QueryScopedActiveIndex>(() => ({
    query,
    index: searchNavReset(),
  }));
  const desktopInputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const mobilePopoverRef = useRef<HTMLDivElement | null>(null);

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

  const clampedActiveIdx = useMemo(() => {
    if (candidates.length === 0) {
      return -1;
    }
    return Math.max(0, Math.min(activeIdx, candidates.length - 1));
  }, [activeIdx, candidates.length]);

  useEffect(() => {
    if (!mobileOpen) {
      return undefined;
    }
    const timerId = window.setTimeout(() => {
      mobileInputRef.current?.focus();
    }, 10);
    const popoverEl = mobilePopoverRef.current;
    const onMouseDown = (e: MouseEvent): void => {
      if (!(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
      }
    };
    popoverEl?.addEventListener('mousedown', onMouseDown);
    return (): void => {
      window.clearTimeout(timerId);
      popoverEl?.removeEventListener('mousedown', onMouseDown);
    };
  }, [mobileOpen]);

  const showDesktopDropdown = isOpen && !mobileOpen;

  const updateDesktopOpen = (nextOpen: boolean): void => {
    if (nextOpen !== isOpen) {
      setIsOpen(nextOpen);
      onDesktopOpenChange?.(nextOpen && !mobileOpen);
    }
  };

  const activeCandidate = clampedActiveIdx >= 0 ? candidates[clampedActiveIdx] : undefined;
  const activeOptionId = activeCandidate ? `${listboxId}-opt-${activeCandidate.person.id}` : undefined;

  const commitSelection = (person: Person): void => {
    onSelectCandidate(person);
    handleQueryChange('');
    updateDesktopOpen(false);
    onMobileOpenChange(false);
    desktopInputRef.current?.blur();
    mobileInputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    handlePersonSearchKeyDown({
      e,
      isOpen,
      mobileOpen,
      candidatesCount: candidates.length,
      activeCandidate,
      query,
      updateDesktopOpen,
      onMobileOpenChange,
      setActiveIdx,
      commitSelection,
      onQueryChange: handleQueryChange,
    });
  };

  return (
    <>
      <TreePersonSearchDesktop
        inputId={inputId}
        listboxId={listboxId}
        desktopInputRef={desktopInputRef}
        query={query}
        showDesktopDropdown={showDesktopDropdown}
        activeOptionId={activeOptionId}
        candidates={candidates}
        clampedActiveIdx={clampedActiveIdx}
        onQueryChange={handleQueryChange}
        onDesktopOpenChange={updateDesktopOpen}
        onKeyDown={handleKeyDown}
        onSetActiveIdx={setActiveIdx}
        onCommitSelection={commitSelection}
      />
      <TreePersonSearchMobile
        inputId={inputId}
        listboxId={listboxId}
        mobileOpen={mobileOpen}
        mobileInputRef={mobileInputRef}
        mobilePopoverRef={mobilePopoverRef}
        query={query}
        activeOptionId={activeOptionId}
        candidates={candidates}
        clampedActiveIdx={clampedActiveIdx}
        onToggleMobileOpen={() => {
          const nextMobileOpen = !mobileOpen;
          if (nextMobileOpen && isOpen) {
            setIsOpen(false);
            onDesktopOpenChange?.(false);
          }
          onMobileOpenChange(nextMobileOpen);
        }}
        onCloseMobile={() => {
          onMobileOpenChange(false);
          handleQueryChange('');
        }}
        onQueryChange={handleQueryChange}
        onKeyDown={handleKeyDown}
        onSetActiveIdx={setActiveIdx}
        onCommitSelection={commitSelection}
      />
    </>
  );
};
