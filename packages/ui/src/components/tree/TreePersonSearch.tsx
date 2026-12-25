import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useComboboxListbox } from '../../hooks/useComboboxListbox.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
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

const getTreeSearchOptionId = (candidate: TreeSearchCandidate, _index: number, listboxId: string): string =>
  `${listboxId}-opt-${candidate.person.id}`;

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
  const desktopContainerRef = useRef<HTMLDivElement | null>(null);
  const desktopInputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const mobilePopoverRef = useRef<HTMLDivElement | null>(null);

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

  const updateDesktopOpen = useCallback(
    (nextOpen: boolean): void => {
      setIsOpen(nextOpen);
      onDesktopOpenChange?.(nextOpen && !mobileOpen);
    },
    [mobileOpen, onDesktopOpenChange]
  );

  const commitSelection = useCallback(
    (person: Person): void => {
      onSelectCandidate(person);
      onQueryChange('');
      updateDesktopOpen(false);
      onMobileOpenChange(false);
      desktopInputRef.current?.blur();
      mobileInputRef.current?.blur();
    },
    [onMobileOpenChange, onQueryChange, onSelectCandidate, updateDesktopOpen]
  );

  const handleSelectCandidate = useCallback(
    (candidate: TreeSearchCandidate): void => {
      commitSelection(candidate.person);
    },
    [commitSelection]
  );

  const handleEscape = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      e.preventDefault();
      e.stopPropagation();
      if (query.length > 0) {
        onQueryChange('');
      } else {
        updateDesktopOpen(false);
        onMobileOpenChange(false);
        e.currentTarget.blur();
      }
    },
    [onMobileOpenChange, onQueryChange, query.length, updateDesktopOpen]
  );

  const desktopCombobox = useComboboxListbox({
    items: candidates,
    listboxId,
    isOpen: showDesktopDropdown,
    resetKey: query,
    getOptionId: getTreeSearchOptionId,
    onSelect: handleSelectCandidate,
    onOpenChange: updateDesktopOpen,
    onEscape: handleEscape,
    closeOnTab: true,
    openOnArrowKey: true,
    closeOnBlur: true,
    containerRef: desktopContainerRef,
  });

  const mobileCombobox = useComboboxListbox({
    items: candidates,
    listboxId,
    isOpen: mobileOpen,
    resetKey: query,
    getOptionId: getTreeSearchOptionId,
    onSelect: handleSelectCandidate,
    onEscape: handleEscape,
    closeOnTab: false,
    openOnArrowKey: false,
    closeOnBlur: false,
  });

  return (
    <>
      <TreePersonSearchDesktop
        inputId={inputId}
        desktopContainerRef={desktopContainerRef}
        desktopInputRef={desktopInputRef}
        query={query}
        showDesktopDropdown={showDesktopDropdown}
        candidates={candidates}
        activeIndex={desktopCombobox.activeIndex}
        getInputProps={desktopCombobox.getInputProps}
        getListboxProps={desktopCombobox.getListboxProps}
        getOptionProps={desktopCombobox.getOptionProps}
        onQueryChange={onQueryChange}
        onDesktopOpenChange={updateDesktopOpen}
      />
      <TreePersonSearchMobile
        inputId={inputId}
        listboxId={listboxId}
        mobileOpen={mobileOpen}
        mobileInputRef={mobileInputRef}
        mobilePopoverRef={mobilePopoverRef}
        query={query}
        candidates={candidates}
        activeIndex={mobileCombobox.activeIndex}
        getInputProps={mobileCombobox.getInputProps}
        getListboxProps={mobileCombobox.getListboxProps}
        getOptionProps={mobileCombobox.getOptionProps}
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
          onQueryChange('');
        }}
        onQueryChange={onQueryChange}
      />
    </>
  );
};
