import type { Person } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { formatTreeCardName } from '../../lib/treeNodeDisplay.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import { formatTreeSearchStatusMessage } from './TreePersonSearchParts.js';
import treeToolbarStyles from './TreeToolbar.module.css';

const ANCHOR_SEARCH_ANNOUNCEMENT_DEBOUNCE_MS = 250;

export interface AnchorDisplayLabels {
  readonly hasCustomState: boolean;
  readonly displayAnchorLabel: string;
  readonly triggerAriaLabel: string;
}

export function buildAnchorDisplayLabels(activeAnchor: Person | null): AnchorDisplayLabels {
  const hasCustomState = activeAnchor !== null;
  const displayAnchorLabel = activeAnchor ? formatTreeCardName(activeAnchor.full_name, 26) : 'Default';
  const triggerAriaLabel = activeAnchor
    ? `Center on: ${activeAnchor.full_name}. Choose focal person for fan chart`
    : 'Center on: Default. Choose focal person for fan chart';
  return { hasCustomState, displayAnchorLabel, triggerAriaLabel };
}

export function buildAnchorCandidateMeta(candidate: TreeSearchCandidate, isCurrentAnchor: boolean): string {
  const metaBits: string[] = [candidate.lifespanLabel];
  if (candidate.genLabel) {
    metaBits.push(candidate.genLabel);
  }
  if (candidate.isOutsideCurrentBranch && candidate.branchLabel) {
    metaBits.push(candidate.branchLabel);
  }
  if (isCurrentAnchor) {
    metaBits.push('Fan center');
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

interface TreeAnchorCandidateOptionProps {
  readonly candidate: TreeSearchCandidate;
  readonly idx: number;
  readonly listboxId: string;
  readonly isActive: boolean;
  readonly isCurrentAnchor: boolean;
  readonly onSetActiveIdx: (idx: number) => void;
  readonly onSelect: (person: Person) => void;
}

const TreeAnchorCandidateOption: React.FC<TreeAnchorCandidateOptionProps> = ({
  candidate,
  idx,
  listboxId,
  isActive,
  isCurrentAnchor,
  onSetActiveIdx,
  onSelect,
}) => {
  const metaText = buildAnchorCandidateMeta(candidate, isCurrentAnchor);
  const optionClass = `tree-search-option${isActive ? ' is-active' : ''}${isCurrentAnchor ? ' is-current-anchor' : ''}`;

  return (
    <button
      id={`${listboxId}-opt-${candidate.person.id}`}
      type="button"
      role="option"
      aria-selected={isActive}
      className={cx(treeToolbarStyles, optionClass)}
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
        onSelect(candidate.person);
      }}
    >
      <span className={cx(treeToolbarStyles, 'tree-search-option-name')}>{candidate.person.full_name}</span>
      <span className={cx(treeToolbarStyles, 'tree-search-option-meta')}>{metaText}</span>
    </button>
  );
};

export interface TreeAnchorPickerPopoverProps {
  readonly popoverId: string;
  readonly inputId: string;
  readonly listboxId: string;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly activeAnchor: Person | null;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onInputKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly activeOptionId: string | undefined;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly clampedActiveIdx: number;
  readonly onSetActiveIdx: (idx: number) => void;
  readonly onCommitAnchor: (person: Person) => void;
  readonly onCommitReset: () => void;
}

export const TreeAnchorPickerPopover: React.FC<TreeAnchorPickerPopoverProps> = ({
  popoverId,
  inputId,
  listboxId,
  inputRef,
  activeAnchor,
  query,
  onQueryChange,
  onInputKeyDown,
  activeOptionId,
  candidates,
  clampedActiveIdx,
  onSetActiveIdx,
  onCommitAnchor,
  onCommitReset,
}) => {
  const {
    message: statusAnnouncement,
    announce,
    clear,
  } = useStatusAnnouncement({
    debounceMs: ANCHOR_SEARCH_ANNOUNCEMENT_DEBOUNCE_MS,
  });
  const prevSearchRef = useRef<{ readonly query: string; readonly count: number }>({
    query,
    count: candidates.length,
  });

  useEffect(() => {
    const prev = prevSearchRef.current;
    prevSearchRef.current = { query, count: candidates.length };
    if (prev.query === query && prev.count === candidates.length) {
      return;
    }
    const nextMessage = formatTreeSearchStatusMessage(query, candidates.length);
    if (nextMessage) {
      announce(nextMessage);
    } else {
      clear();
    }
  }, [query, candidates.length, announce, clear]);

  return (
    <dialog
      id={popoverId}
      open
      aria-label="Choose focal person for fan chart"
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
          placeholder="Center fan chart on…"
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
          onKeyDown={onInputKeyDown}
        />

        {activeAnchor && (
          <button
            type="button"
            className={cx(treeToolbarStyles, 'tree-anchor-popover-reset')}
            onClick={onCommitReset}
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
          candidates.map((candidate, idx) => (
            <TreeAnchorCandidateOption
              key={candidate.person.id}
              candidate={candidate}
              idx={idx}
              listboxId={listboxId}
              isActive={idx === clampedActiveIdx}
              isCurrentAnchor={activeAnchor?.id === candidate.person.id}
              onSetActiveIdx={onSetActiveIdx}
              onSelect={onCommitAnchor}
            />
          ))
        )}
      </div>
      <StatusAnnouncer message={statusAnnouncement} />
    </dialog>
  );
};
