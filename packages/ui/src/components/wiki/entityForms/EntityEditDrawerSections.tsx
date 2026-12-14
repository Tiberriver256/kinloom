import type { EditorCitationMode } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import overlayStyles from '../../../styles/Overlays.module.css';
import { CitationBadge } from '../WikiBadges.js';
import wikiChromeStyles from '../WikiChrome.module.css';
import wikiFormStyles from '../WikiForms.module.css';
import wikiPanelStyles from '../WikiPanels.module.css';

export interface EntityEditDrawerHeaderProps {
  readonly title: string;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly onCloseAttempt: () => void;
}

export const EntityEditDrawerHeader: React.FC<EntityEditDrawerHeaderProps> = ({
  title,
  closeBtnRef,
  onCloseAttempt,
}) => (
  <div className={cx(overlayStyles, 'drawer-top')}>
    <div>
      <h2 className={'drawer-title'}>Edit {title}</h2>
      <div className={cx(wikiFormStyles, 'wiki-drawer-subtitle')}>
        Nothing changes until you select Save Changes — and you can undo anytime.
      </div>
    </div>
    <button
      ref={closeBtnRef}
      type="button"
      className={cx(wikiFormStyles, 'wiki-btn-ghost')}
      onClick={onCloseAttempt}
    >
      Close
    </button>
  </div>
);

export interface EntityCitationFieldsetProps {
  readonly entityId: string;
  readonly citationMode: EditorCitationMode;
  readonly sourceIds: readonly string[];
  readonly availableSources: readonly { readonly id: string; readonly citation: string }[];
  readonly isBusy: boolean;
  readonly collapseMinorEdit?: boolean | undefined;
  readonly onChangeMode: (mode: EditorCitationMode) => void;
  readonly onChangeSourceId: (sourceId: string) => void;
}

export const EntityCitationFieldset: React.FC<EntityCitationFieldsetProps> = ({
  entityId,
  citationMode,
  sourceIds,
  availableSources,
  isBusy,
  collapseMinorEdit = false,
  onChangeMode,
  onChangeSourceId,
}) => {
  const [expanded, setExpanded] = useState(false);
  const isCollapsed =
    collapseMinorEdit && !expanded && citationMode === 'familyMemory' && sourceIds.length === 0;

  if (isCollapsed) {
    return (
      <div className={cx(wikiFormStyles, 'wiki-record-change-strip')}>
        <span className={cx(wikiFormStyles, 'wiki-record-change-type-label')}>
          Source: <strong>Family memory</strong>
        </span>
        <button
          type="button"
          className={cx(wikiFormStyles, 'wiki-record-change-toggle')}
          aria-expanded={false}
          disabled={isBusy}
          onClick={() => {
            setExpanded(true);
          }}
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <fieldset className={cx(wikiFormStyles, 'wiki-citation-fieldset')}>
      <legend className={cx(wikiFormStyles, 'wiki-field-label')}>Source Verification</legend>
      <div className={cx(wikiFormStyles, 'wiki-citation-options')}>
        <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
          <input
            type="radio"
            name={`citation-mode-${entityId}`}
            checked={citationMode === 'cited'}
            onChange={() => {
              onChangeMode('cited');
            }}
            disabled={isBusy}
          />
          <CitationBadge hasPrimarySource />
          <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
            Backed by a record (census, certificate, newspaper, or book)
          </span>
        </label>

        <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
          <input
            type="radio"
            name={`citation-mode-${entityId}`}
            checked={citationMode === 'familyMemory'}
            onChange={() => {
              onChangeMode('familyMemory');
            }}
            disabled={isBusy}
          />
          <CitationBadge hasPrimarySource={false} />
          <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
            Family story or personal memory (you can add a record later)
          </span>
        </label>
      </div>

      {citationMode === 'cited' && availableSources.length > 0 && (
        <label className={cx(wikiFormStyles, 'wiki-field wiki-citation-source-field')}>
          <span className={cx(wikiFormStyles, 'wiki-field-label')}>Link archival source (optional)</span>
          <select
            className={cx(wikiFormStyles, 'wiki-input')}
            value={sourceIds[0] ?? ''}
            onChange={(e) => {
              onChangeSourceId(e.target.value);
            }}
            disabled={isBusy}
          >
            <option value="">Select archived source…</option>
            {availableSources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.citation}
              </option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  );
};

export interface EntityEditSummaryFieldProps {
  readonly summary: string;
  readonly autoDefaultSummary: string;
  readonly suggestedSummary?: string | undefined;
  readonly showSummaryError: boolean;
  readonly isBusy: boolean;
  readonly onChangeSummary: (summary: string) => void;
  readonly onBlurSummary: () => void;
}

export const EntityEditSummaryField: React.FC<EntityEditSummaryFieldProps> = ({
  summary,
  autoDefaultSummary,
  suggestedSummary,
  showSummaryError,
  isBusy,
  onChangeSummary,
  onBlurSummary,
}) => {
  const summaryHintId = useId();
  const summaryErrorId = useId();
  const applied = Boolean(suggestedSummary && summary.trim() === suggestedSummary);

  return (
    <div className={cx(wikiFormStyles, 'wiki-field')}>
      <label className={cx(wikiFormStyles, 'wiki-field')}>
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>
          {autoDefaultSummary ? 'Short summary (optional)' : 'Short summary of this change'}
        </span>
        <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
          {autoDefaultSummary
            ? `Leave blank to save as “${autoDefaultSummary}”.`
            : 'For example, corrected birth year from 1880 census or family Bible.'}
        </span>
        <input
          type="text"
          className={cx(wikiFormStyles, 'wiki-input')}
          required={!autoDefaultSummary}
          maxLength={120}
          placeholder={autoDefaultSummary}
          enterKeyHint="done"
          aria-invalid={showSummaryError ? 'true' : undefined}
          aria-describedby={[summaryHintId, showSummaryError ? summaryErrorId : null]
            .filter(Boolean)
            .join(' ')}
          value={summary}
          onChange={(e) => {
            onChangeSummary(e.target.value);
          }}
          onBlur={onBlurSummary}
          disabled={isBusy}
        />
        {showSummaryError && (
          <span id={summaryErrorId} className={cx(wikiFormStyles, 'wiki-field-error')} role="alert">
            Please write a short summary (5–120 characters).
          </span>
        )}
      </label>
      {suggestedSummary && (
        <div
          className={cx(wikiFormStyles, 'wiki-summary-chips')}
          role="group"
          aria-label="Suggested edit note"
        >
          <button
            type="button"
            aria-pressed={applied}
            className={cx(wikiFormStyles, `wiki-summary-chip${applied ? ' is-selected' : ''}`)}
            disabled={isBusy}
            onClick={() => {
              onChangeSummary(suggestedSummary);
            }}
          >
            {applied ? `✓ Using “${suggestedSummary}”` : `Use: “${suggestedSummary}”`}
          </button>
        </div>
      )}
    </div>
  );
};

export interface EntityEditDrawerFooterProps {
  readonly isConfirmingLeave: boolean;
  readonly isSaving: boolean;
  readonly isSaved?: boolean | undefined;
  readonly isReverting?: boolean | undefined;
  readonly isReverted?: boolean | undefined;
  readonly isBusy: boolean;
  readonly dirty: boolean;
  readonly saveDisabledHint: string | null;
  readonly entityDisplayName?: string | undefined;
  readonly isLivingPerson?: boolean | undefined;
  readonly savedChangeKindLabel?: string | undefined;
  readonly canUndo?: boolean | undefined;
  readonly revertError?: string | null | undefined;
  readonly doneBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly reopenBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly onStayEditing: () => void;
  readonly onConfirmLeave: () => void;
  readonly onCancelSave: () => void;
  readonly onCloseAttempt: () => void;
  readonly onUndoSave?: (() => void) | undefined;
  readonly onDone?: (() => void) | undefined;
  readonly onReopenAfterUndo?: (() => void) | undefined;
}

const EntityEditDrawerConfirmLeaveFooter: React.FC<{
  readonly onStayEditing: () => void;
  readonly onConfirmLeave: () => void;
}> = ({ onStayEditing, onConfirmLeave }) => (
  <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
    <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint is-warning')} role="alert">
      Unsaved changes — discard your edits?
    </span>
    <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
      <button type="button" className={cx(wikiFormStyles, 'wiki-btn-ghost')} onClick={onStayEditing}>
        Keep Editing
      </button>
      <button type="button" className={cx(wikiFormStyles, 'wiki-danger-btn')} onClick={onConfirmLeave}>
        Discard &amp; Close
      </button>
    </div>
  </div>
);

const EntityEditDrawerRevertedFooter: React.FC<{
  readonly reopenBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly onReopenAfterUndo?: (() => void) | undefined;
  readonly onDone: () => void;
}> = ({ reopenBtnRef, onReopenAfterUndo, onDone }) => (
  <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cx(wikiFormStyles, 'wiki-drawer-footer-status')}
    >
      <span className={cx(wikiFormStyles, 'wiki-drawer-footer-status-primary')}>Change undone.</span>
    </div>
    <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
      <button
        ref={reopenBtnRef}
        type="button"
        className={cx(wikiFormStyles, 'wiki-btn-ghost')}
        onClick={onReopenAfterUndo}
      >
        Re-open to edit
      </button>
      <button type="button" className={cx(wikiChromeStyles, 'wiki-btn-primary')} onClick={onDone}>
        Done
      </button>
    </div>
  </div>
);

const EntityEditDrawerSavedFooter: React.FC<{
  readonly entityDisplayName: string;
  readonly isLivingPerson: boolean;
  readonly savedChangeKindLabel: string;
  readonly canUndo: boolean;
  readonly revertError: string | null;
  readonly doneBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly onUndoSave?: (() => void) | undefined;
  readonly onDone: () => void;
}> = ({
  entityDisplayName,
  isLivingPerson,
  savedChangeKindLabel,
  canUndo,
  revertError,
  doneBtnRef,
  onUndoSave,
  onDone,
}) => {
  const subline = isLivingPerson
    ? `Recorded privately in Revision History · ${savedChangeKindLabel}`
    : `Recorded in Revision History · ${savedChangeKindLabel}`;

  return (
    <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cx(wikiFormStyles, 'wiki-drawer-footer-status')}
      >
        <span className={cx(wikiFormStyles, 'wiki-drawer-footer-status-primary')}>
          Saved changes to {entityDisplayName}.
        </span>
        <span className={cx(wikiFormStyles, 'wiki-drawer-footer-status-subline')}>
          {revertError ? `Undo failed: ${revertError}` : subline}
        </span>
      </div>
      <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
        {canUndo && onUndoSave && (
          <button type="button" className={cx(wikiFormStyles, 'wiki-btn-ghost')} onClick={onUndoSave}>
            Undo
          </button>
        )}
        <button
          ref={doneBtnRef}
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          onClick={onDone}
        >
          Done
        </button>
      </div>
    </div>
  );
};

export const EntityEditDrawerFooter: React.FC<EntityEditDrawerFooterProps> = ({
  isConfirmingLeave,
  isSaving,
  isSaved = false,
  isReverting = false,
  isReverted = false,
  isBusy,
  dirty,
  saveDisabledHint,
  entityDisplayName = 'record',
  isLivingPerson = false,
  savedChangeKindLabel = 'Correction',
  canUndo = false,
  revertError = null,
  doneBtnRef,
  reopenBtnRef,
  onStayEditing,
  onConfirmLeave,
  onCancelSave,
  onCloseAttempt,
  onUndoSave,
  onDone,
  onReopenAfterUndo,
}) => {
  if (isConfirmingLeave) {
    return (
      <EntityEditDrawerConfirmLeaveFooter onStayEditing={onStayEditing} onConfirmLeave={onConfirmLeave} />
    );
  }
  if (isReverting) {
    return (
      <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={cx(wikiFormStyles, 'wiki-drawer-footer-status')}
        >
          <span className={cx(wikiFormStyles, 'wiki-drawer-footer-status-primary')}>Undoing change…</span>
        </div>
      </div>
    );
  }
  if (isReverted) {
    return (
      <EntityEditDrawerRevertedFooter
        reopenBtnRef={reopenBtnRef}
        onReopenAfterUndo={onReopenAfterUndo}
        onDone={onDone ?? onCloseAttempt}
      />
    );
  }
  if (isSaved) {
    return (
      <EntityEditDrawerSavedFooter
        entityDisplayName={entityDisplayName}
        isLivingPerson={isLivingPerson}
        savedChangeKindLabel={savedChangeKindLabel}
        canUndo={canUndo}
        revertError={revertError}
        doneBtnRef={doneBtnRef}
        onUndoSave={onUndoSave}
        onDone={onDone ?? onCloseAttempt}
      />
    );
  }

  return (
    <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
      {saveDisabledHint && (
        <span
          role="status"
          aria-live="polite"
          className={cx(
            wikiFormStyles,
            `wiki-drawer-footer-hint${saveDisabledHint.startsWith('✓') ? ' is-ready' : ''}`
          )}
        >
          {saveDisabledHint}
        </span>
      )}
      <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
        <button
          type="button"
          className={cx(wikiFormStyles, 'wiki-btn-ghost')}
          onClick={isSaving ? onCancelSave : onCloseAttempt}
        >
          {isSaving ? 'Cancel Save' : 'Cancel'}
        </button>
        <button
          type="submit"
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          disabled={isBusy || !dirty}
        >
          {isSaving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
};
