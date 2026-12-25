import type { Person } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import type { UseComboboxListboxResult } from '../../hooks/useComboboxListbox.js';
import type { TreeSearchCandidate } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { formatTreeCardName } from '../../lib/treeNodeDisplay.js';
import { TREE_GENERATION_DEPTH_OPTIONS } from '../../pages/tree/treePageHelpers.js';
import { ComboboxOption } from '../atoms/ComboboxOption.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import { formatTreeSearchStatusMessage } from './TreePersonSearchParts.js';
import treeToolbarStyles from './TreeToolbar.module.css';

const ANCHOR_SEARCH_ANNOUNCEMENT_DEBOUNCE_MS = 250;

export interface AnchorDisplayLabels {
  readonly hasCustomState: boolean;
  readonly displayAnchorLabel: string;
  readonly triggerAriaLabel: string;
}

export function buildAnchorDisplayLabels(
  activeAnchor: Person | null,
  maxGenerations: number | null
): AnchorDisplayLabels {
  const hasCustomState = activeAnchor !== null || maxGenerations !== null;
  const baseAnchorLabel = activeAnchor ? formatTreeCardName(activeAnchor.full_name, 26) : 'Default';
  const displayAnchorLabel =
    maxGenerations !== null ? `${baseAnchorLabel} · ${maxGenerations}\u00A0gen` : baseAnchorLabel;
  const depthSuffix = maxGenerations !== null ? ` (${maxGenerations} generations)` : '';
  const triggerAriaLabel = activeAnchor
    ? `Center on: ${activeAnchor.full_name}${depthSuffix}. Choose focal person for fan chart`
    : `Center on: Default${depthSuffix}. Choose focal person for fan chart`;
  return { hasCustomState, displayAnchorLabel, triggerAriaLabel };
}

export function buildDepthOptions(maxGenerations: number | null): readonly number[] {
  const base: number[] = [...TREE_GENERATION_DEPTH_OPTIONS];
  if (maxGenerations !== null && !base.includes(maxGenerations)) {
    base.push(maxGenerations);
    base.sort((a, b) => a - b);
  }
  return base;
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

type AnchorComboboxBindings = Pick<
  UseComboboxListboxResult<TreeSearchCandidate>,
  'getInputProps' | 'getListboxProps' | 'getOptionProps'
>;

interface TreeAnchorDepthRowProps {
  readonly maxGenerations: number | null;
  readonly depthOptions: readonly number[];
  readonly onMaxGenerationsChange: (nextDepth: number | null) => void;
}

const TreeAnchorDepthRow: React.FC<TreeAnchorDepthRowProps> = ({
  maxGenerations,
  depthOptions,
  onMaxGenerationsChange,
}) => (
  <div className={cx(treeToolbarStyles, 'tree-depth-row')}>
    <span className={cx(treeToolbarStyles, 'tree-depth-label')}>Depth</span>
    <div
      className={cx(treeToolbarStyles, 'tree-segmented tree-depth-segmented')}
      role="group"
      aria-label="Generation depth"
    >
      <button
        type="button"
        className={cx(treeToolbarStyles, `tree-depth-btn${maxGenerations === null ? ' active' : ''}`)}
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
          className={cx(treeToolbarStyles, `tree-depth-btn${maxGenerations === depth ? ' active' : ''}`)}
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
);

interface TreeAnchorCandidateOptionProps {
  readonly candidate: TreeSearchCandidate;
  readonly idx: number;
  readonly isActive: boolean;
  readonly isCurrentAnchor: boolean;
  readonly getOptionProps: AnchorComboboxBindings['getOptionProps'];
}

const TreeAnchorCandidateOption: React.FC<TreeAnchorCandidateOptionProps> = ({
  candidate,
  idx,
  isActive,
  isCurrentAnchor,
  getOptionProps,
}) => {
  const metaText = buildAnchorCandidateMeta(candidate, isCurrentAnchor);
  const optionClass = `tree-search-option${isActive ? ' is-active' : ''}${isCurrentAnchor ? ' is-current-anchor' : ''}`;

  return (
    <ComboboxOption
      {...getOptionProps(candidate, idx, {
        className: cx(treeToolbarStyles, optionClass),
      })}
    >
      <span className={cx(treeToolbarStyles, 'tree-search-option-name')}>{candidate.person.full_name}</span>
      <span className={cx(treeToolbarStyles, 'tree-search-option-meta')}>{metaText}</span>
    </ComboboxOption>
  );
};

export interface TreeAnchorPickerPopoverProps extends AnchorComboboxBindings {
  readonly popoverId: string;
  readonly inputId: string;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly activeAnchor: Person | null;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly maxGenerations: number | null;
  readonly depthOptions: readonly number[];
  readonly onMaxGenerationsChange?: ((nextDepth: number | null) => void) | undefined;
  readonly candidates: readonly TreeSearchCandidate[];
  readonly activeIndex: number;
  readonly onCommitReset: () => void;
}

export const TreeAnchorPickerPopover: React.FC<TreeAnchorPickerPopoverProps> = ({
  popoverId,
  inputId,
  inputRef,
  activeAnchor,
  query,
  onQueryChange,
  maxGenerations,
  depthOptions,
  onMaxGenerationsChange,
  candidates,
  activeIndex,
  getInputProps,
  getListboxProps,
  getOptionProps,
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
          {...getInputProps({
            id: inputId,
            type: 'search',
            className: cx(treeToolbarStyles, 'tree-anchor-search-input'),
            placeholder: 'Center fan chart on…',
            value: query,
            spellCheck: false,
            autoComplete: 'off',
            onChange: (e) => {
              onQueryChange(e.target.value);
            },
          })}
        />

        {onMaxGenerationsChange && (
          <TreeAnchorDepthRow
            maxGenerations={maxGenerations}
            depthOptions={depthOptions}
            onMaxGenerationsChange={onMaxGenerationsChange}
          />
        )}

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
        {...getListboxProps({
          'aria-label': 'Focal person candidates',
          className: cx(treeToolbarStyles, 'tree-search-listbox'),
        })}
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
              isActive={idx === activeIndex}
              isCurrentAnchor={activeAnchor?.id === candidate.person.id}
              getOptionProps={getOptionProps}
            />
          ))
        )}
      </div>
      <StatusAnnouncer message={statusAnnouncement} />
    </dialog>
  );
};
