import {
  CHANGE_KIND_LABELS,
  CHANGE_KINDS,
  CHANGE_TITLE_MAX_LENGTH,
  CHANGE_TITLE_MIN_LENGTH,
  type ChangeKind,
} from '@kinloom/core/changesets';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import wikiFormStyles from '../WikiForms.module.css';
import {
  type ContinuationSplitReason,
  type ContinuationWindowEntry,
  evaluateContinuationMatch,
  formatContinuationElapsed,
} from './continuationWindow.js';

const CHANGE_KIND_DESCRIPTIONS: Readonly<Record<ChangeKind, string>> = {
  addition: 'New person, place, or photo',
  story: 'New or expanded story or memory',
  research: 'Census record, source, or event',
  fix: 'Fixed date, spelling, or detail',
  chore: 'Tidying, spelling, or pronunciation',
};

const SPLIT_REASON_COPY: Readonly<Record<ContinuationSplitReason, string>> = {
  person: 'Starting a separate update for a different person.',
  change_kind: 'Starting a separate update for a different change type.',
  source: 'Starting a separate update for a different archival source.',
};

const REMAINING_COUNTER_THRESHOLD = 20;

export interface RecordChangeCardProps {
  readonly summary: string;
  readonly autoDefaultSummary: string;
  readonly changeKind: ChangeKind;
  readonly suggestedChangeKind: ChangeKind;
  readonly showSummaryError?: boolean | undefined;
  readonly isBusy?: boolean | undefined;
  readonly activeContinuation?: ContinuationWindowEntry | null | undefined;
  readonly primaryPersonId?: string | undefined;
  readonly sourceKey?: string | null | undefined;
  readonly continuationMode?: 'auto' | 'continue' | 'separate' | undefined;
  readonly nowMs?: number | undefined;
  readonly onChangeSummary: (summary: string) => void;
  readonly onBlurSummary?: (() => void) | undefined;
  readonly onChangeKind: (kind: ChangeKind) => void;
  readonly onContinuationModeChange?: ((mode: 'continue' | 'separate') => void) | undefined;
}

const RecordChangeContinuationView: React.FC<{
  readonly activeContinuation: ContinuationWindowEntry;
  readonly summary: string;
  readonly showSummaryError: boolean;
  readonly isBusy: boolean;
  readonly nowMs?: number | undefined;
  readonly summaryInputId: string;
  readonly summaryErrorId: string;
  readonly editingContinuationSummary: boolean;
  readonly onChangeSummary: (summary: string) => void;
  readonly onBlurSummary?: (() => void) | undefined;
  readonly onToggleEditSummary: () => void;
  readonly onStartSeparate: () => void;
}> = ({
  activeContinuation,
  summary,
  showSummaryError,
  isBusy,
  nowMs,
  summaryInputId,
  summaryErrorId,
  editingContinuationSummary,
  onChangeSummary,
  onBlurSummary,
  onToggleEditSummary,
  onStartSeparate,
}) => {
  const remaining = CHANGE_TITLE_MAX_LENGTH - summary.length;
  const showRemainingCounter = remaining <= REMAINING_COUNTER_THRESHOLD;
  const elapsedText = formatContinuationElapsed(activeContinuation.lastSavedAtMs, nowMs);
  const editCountLabel =
    activeContinuation.editCount === 1 ? '1 edit' : `${activeContinuation.editCount} edits`;

  return (
    <div className={cx(wikiFormStyles, 'wiki-record-change')}>
      <div className={cx(wikiFormStyles, 'wiki-record-change-continuation')}>
        <div className={cx(wikiFormStyles, 'wiki-record-change-continuation-eyebrow')}>
          <span>Adding to your update from {elapsedText}</span>
          <span className={cx(wikiFormStyles, 'wiki-record-change-continuation-meta')}>
            {CHANGE_KIND_LABELS[activeContinuation.changeKind]} · {editCountLabel}
          </span>
        </div>
        <p className={cx(wikiFormStyles, 'wiki-record-change-continuation-headline')}>
          {summary.trim() || activeContinuation.headline}
        </p>

        {editingContinuationSummary && (
          <div className={cx(wikiFormStyles, 'wiki-field')}>
            <label htmlFor={summaryInputId} className={cx(wikiFormStyles, 'wiki-field-label')}>
              Update grouped summary
            </label>
            <input
              id={summaryInputId}
              type="text"
              className={cx(wikiFormStyles, 'wiki-input wiki-record-change-input')}
              maxLength={CHANGE_TITLE_MAX_LENGTH}
              placeholder={activeContinuation.headline}
              enterKeyHint="done"
              aria-invalid={showSummaryError ? 'true' : undefined}
              aria-describedby={showSummaryError ? summaryErrorId : undefined}
              value={summary}
              onChange={(e) => onChangeSummary(e.target.value)}
              onBlur={onBlurSummary}
              disabled={isBusy}
            />
            {showRemainingCounter && (
              <span
                role="status"
                aria-live="polite"
                className={cx(wikiFormStyles, 'wiki-record-change-counter')}
              >
                {remaining} characters remaining
              </span>
            )}
            {showSummaryError && (
              <span id={summaryErrorId} className={cx(wikiFormStyles, 'wiki-field-error')} role="alert">
                Please write a short summary ({CHANGE_TITLE_MIN_LENGTH}–{CHANGE_TITLE_MAX_LENGTH} characters).
              </span>
            )}
          </div>
        )}

        <div className={cx(wikiFormStyles, 'wiki-record-change-continuation-actions')}>
          <button
            type="button"
            className={cx(wikiFormStyles, 'wiki-record-change-action-btn')}
            disabled={isBusy}
            onClick={onToggleEditSummary}
          >
            {editingContinuationSummary ? 'Hide summary' : 'Edit summary'}
          </button>
          <button
            type="button"
            className={cx(wikiFormStyles, 'wiki-record-change-action-btn')}
            disabled={isBusy}
            onClick={onStartSeparate}
          >
            Start a separate update
          </button>
        </div>
      </div>
    </div>
  );
};

const RecordChangeFreshView: React.FC<{
  readonly summary: string;
  readonly autoDefaultSummary: string;
  readonly changeKind: ChangeKind;
  readonly suggestedChangeKind: ChangeKind;
  readonly showSummaryError: boolean;
  readonly isBusy: boolean;
  readonly splitReason: ContinuationSplitReason | null;
  readonly summaryInputId: string;
  readonly summaryHintId: string;
  readonly summaryErrorId: string;
  readonly kindSelectId: string;
  readonly kindPickerOpen: boolean;
  readonly onChangeSummary: (summary: string) => void;
  readonly onBlurSummary?: (() => void) | undefined;
  readonly onChangeKind: (kind: ChangeKind) => void;
  readonly onToggleKindPicker: () => void;
  readonly onAddToPrevious: () => void;
}> = ({
  summary,
  autoDefaultSummary,
  changeKind,
  suggestedChangeKind,
  showSummaryError,
  isBusy,
  splitReason,
  summaryInputId,
  summaryHintId,
  summaryErrorId,
  kindSelectId,
  kindPickerOpen,
  onChangeSummary,
  onBlurSummary,
  onChangeKind,
  onToggleKindPicker,
  onAddToPrevious,
}) => {
  const remaining = CHANGE_TITLE_MAX_LENGTH - summary.length;
  const showRemainingCounter = remaining <= REMAINING_COUNTER_THRESHOLD;
  const describedBy =
    [autoDefaultSummary ? summaryHintId : null, showSummaryError ? summaryErrorId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div className={cx(wikiFormStyles, 'wiki-record-change')}>
      {splitReason && (
        <div className={cx(wikiFormStyles, 'wiki-record-change-split-note')}>
          <span className={cx(wikiFormStyles, 'wiki-field-helper')}>{SPLIT_REASON_COPY[splitReason]}</span>
          <button
            type="button"
            className={cx(wikiFormStyles, 'wiki-record-change-override-btn')}
            disabled={isBusy}
            onClick={onAddToPrevious}
          >
            Add to previous update instead
          </button>
        </div>
      )}

      <div className={cx(wikiFormStyles, 'wiki-field')}>
        <div className={cx(wikiFormStyles, 'wiki-field-label-row')}>
          <label htmlFor={summaryInputId} className={cx(wikiFormStyles, 'wiki-field-label')}>
            {autoDefaultSummary ? 'Short summary (optional)' : 'Short summary of this change'}
          </label>
          {showRemainingCounter && (
            <span
              role="status"
              aria-live="polite"
              className={cx(wikiFormStyles, 'wiki-record-change-counter')}
            >
              {remaining} characters remaining
            </span>
          )}
        </div>

        <input
          id={summaryInputId}
          type="text"
          className={cx(wikiFormStyles, 'wiki-input wiki-record-change-input')}
          required={!autoDefaultSummary}
          maxLength={CHANGE_TITLE_MAX_LENGTH}
          placeholder={autoDefaultSummary}
          enterKeyHint="done"
          aria-invalid={showSummaryError ? 'true' : undefined}
          aria-describedby={describedBy}
          value={summary}
          onChange={(e) => onChangeSummary(e.target.value)}
          onBlur={onBlurSummary}
          disabled={isBusy}
        />

        {autoDefaultSummary && (
          <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
            Leave blank to save as “{autoDefaultSummary}”.
          </span>
        )}

        {showSummaryError && (
          <span id={summaryErrorId} className={cx(wikiFormStyles, 'wiki-field-error')} role="alert">
            Please write a short summary ({CHANGE_TITLE_MIN_LENGTH}–{CHANGE_TITLE_MAX_LENGTH} characters).
          </span>
        )}
      </div>

      <div className={cx(wikiFormStyles, 'wiki-record-change-strip')}>
        <span className={cx(wikiFormStyles, 'wiki-record-change-type-label')}>
          Change type: <strong>{CHANGE_KIND_LABELS[changeKind]}</strong>
        </span>
        <button
          type="button"
          className={cx(wikiFormStyles, 'wiki-record-change-toggle')}
          aria-expanded={kindPickerOpen}
          aria-controls={kindSelectId}
          disabled={isBusy}
          onClick={onToggleKindPicker}
        >
          Change
        </button>
      </div>

      {kindPickerOpen && (
        <div className={cx(wikiFormStyles, 'wiki-field')}>
          <label htmlFor={kindSelectId} className={cx(wikiFormStyles, 'wiki-field-label')}>
            Type of change
          </label>
          <select
            id={kindSelectId}
            className={cx(wikiFormStyles, 'wiki-input wiki-record-change-input')}
            value={changeKind}
            disabled={isBusy}
            onChange={(e) => onChangeKind(e.target.value as ChangeKind)}
          >
            {CHANGE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {CHANGE_KIND_LABELS[kind]} — {CHANGE_KIND_DESCRIPTIONS[kind]}
                {kind === suggestedChangeKind ? ' (Suggested)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
};

export const RecordChangeCard: React.FC<RecordChangeCardProps> = ({
  summary,
  autoDefaultSummary,
  changeKind,
  suggestedChangeKind,
  showSummaryError = false,
  isBusy = false,
  activeContinuation = null,
  primaryPersonId = '',
  sourceKey = null,
  continuationMode,
  nowMs,
  onChangeSummary,
  onBlurSummary,
  onChangeKind,
  onContinuationModeChange,
}) => {
  const summaryInputId = useId();
  const summaryHintId = useId();
  const summaryErrorId = useId();
  const kindSelectId = useId();

  const [kindPickerOpen, setKindPickerOpen] = useState(false);
  const [editingContinuationSummary, setEditingContinuationSummary] = useState(false);
  const [localContinuationMode, setLocalContinuationMode] = useState<'auto' | 'continue' | 'separate'>(
    'auto'
  );

  const effectiveMode = continuationMode ?? localContinuationMode;
  const match = evaluateContinuationMatch(
    activeContinuation,
    { primaryPersonId, changeKind, sourceKey },
    nowMs
  );

  const isContinuing =
    activeContinuation !== null &&
    ((match.status === 'continue' && effectiveMode !== 'separate') ||
      (match.status === 'auto_split' && effectiveMode === 'continue'));

  const splitReason =
    activeContinuation !== null && match.status === 'auto_split' && effectiveMode !== 'continue'
      ? (match.splitReason ?? null)
      : null;

  const setMode = (next: 'continue' | 'separate'): void => {
    if (continuationMode === undefined) {
      setLocalContinuationMode(next);
    }
    onContinuationModeChange?.(next);
  };

  if (isContinuing && activeContinuation) {
    return (
      <RecordChangeContinuationView
        activeContinuation={activeContinuation}
        summary={summary}
        showSummaryError={showSummaryError}
        isBusy={isBusy}
        nowMs={nowMs}
        summaryInputId={summaryInputId}
        summaryErrorId={summaryErrorId}
        editingContinuationSummary={editingContinuationSummary}
        onChangeSummary={onChangeSummary}
        onBlurSummary={onBlurSummary}
        onToggleEditSummary={() => {
          if (!editingContinuationSummary && !summary.trim()) {
            onChangeSummary(activeContinuation.headline);
          }
          setEditingContinuationSummary((prev) => !prev);
        }}
        onStartSeparate={() => {
          setEditingContinuationSummary(false);
          setMode('separate');
        }}
      />
    );
  }

  return (
    <RecordChangeFreshView
      summary={summary}
      autoDefaultSummary={autoDefaultSummary}
      changeKind={changeKind}
      suggestedChangeKind={suggestedChangeKind}
      showSummaryError={showSummaryError}
      isBusy={isBusy}
      splitReason={splitReason}
      summaryInputId={summaryInputId}
      summaryHintId={summaryHintId}
      summaryErrorId={summaryErrorId}
      kindSelectId={kindSelectId}
      kindPickerOpen={kindPickerOpen}
      onChangeSummary={onChangeSummary}
      onBlurSummary={onBlurSummary}
      onChangeKind={onChangeKind}
      onToggleKindPicker={() => setKindPickerOpen((open) => !open)}
      onAddToPrevious={() => setMode('continue')}
    />
  );
};
