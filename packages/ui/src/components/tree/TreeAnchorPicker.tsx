import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { useComboboxListbox } from '../../hooks/useComboboxListbox.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import {
  buildAnchorDisplayLabels,
  buildDepthOptions,
  TreeAnchorPickerPopover,
} from './TreeAnchorPickerPopover.js';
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

const getAnchorOptionId = (candidate: TreeSearchCandidate, _index: number, listboxId: string): string =>
  `${listboxId}-opt-${candidate.person.id}`;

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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const setOpenState = useCallback(
    (nextOpen: boolean): void => {
      setIsOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange]
  );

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

  const commitAnchor = useCallback(
    (person: Person): void => {
      onSelectAnchor(person);
      onQueryChange('');
      setOpenState(false);
      triggerRef.current?.focus();
    },
    [onQueryChange, onSelectAnchor, setOpenState]
  );

  const commitReset = useCallback((): void => {
    onResetAnchor();
    onQueryChange('');
    setOpenState(false);
    triggerRef.current?.focus();
  }, [onQueryChange, onResetAnchor, setOpenState]);

  const handleSelectCandidate = useCallback(
    (candidate: TreeSearchCandidate): void => {
      commitAnchor(candidate.person);
    },
    [commitAnchor]
  );

  const handleEscape = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      e.preventDefault();
      e.stopPropagation();
      if (query.length > 0) {
        onQueryChange('');
      } else {
        setOpenState(false);
        triggerRef.current?.focus();
      }
    },
    [onQueryChange, query.length, setOpenState]
  );

  const combobox = useComboboxListbox({
    items: candidates,
    listboxId,
    isOpen,
    resetKey: query,
    getOptionId: getAnchorOptionId,
    onSelect: handleSelectCandidate,
    onEscape: handleEscape,
    closeOnTab: false,
    closeOnBlur: false,
  });

  const { hasCustomState, displayAnchorLabel, triggerAriaLabel } = buildAnchorDisplayLabels(
    activeAnchor,
    maxGenerations
  );
  const depthOptions = useMemo(() => buildDepthOptions(maxGenerations), [maxGenerations]);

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
          inputRef={inputRef}
          activeAnchor={activeAnchor}
          query={query}
          onQueryChange={onQueryChange}
          maxGenerations={maxGenerations}
          depthOptions={depthOptions}
          onMaxGenerationsChange={onMaxGenerationsChange}
          candidates={candidates}
          activeIndex={combobox.activeIndex}
          getInputProps={combobox.getInputProps}
          getListboxProps={combobox.getListboxProps}
          getOptionProps={combobox.getOptionProps}
          onCommitReset={commitReset}
        />
      )}
    </div>
  );
};
