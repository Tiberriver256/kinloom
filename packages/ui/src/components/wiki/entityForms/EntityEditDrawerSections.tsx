import type { EditorCitationMode } from '@kinloom/core';
import type React from 'react';
import { useId } from 'react';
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
        Saved to family history — you can undo this anytime.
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
  readonly onChangeMode: (mode: EditorCitationMode) => void;
  readonly onChangeSourceId: (sourceId: string) => void;
}

export const EntityCitationFieldset: React.FC<EntityCitationFieldsetProps> = ({
  entityId,
  citationMode,
  sourceIds,
  availableSources,
  isBusy,
  onChangeMode,
  onChangeSourceId,
}) => (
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
          Backed by an original or derivative archival source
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
          Oral recollection or family note (labeled as Family memory until you cite an archival source)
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
          {autoDefaultSummary ? 'What did you change? (optional)' : 'What did you change?'}
        </span>
        <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
          {autoDefaultSummary
            ? `Auto-filled on save as “${autoDefaultSummary}” if left blank.`
            : 'For example, corrected birth year from 1880 census or family Bible.'}
        </span>
        <input
          type="text"
          className={cx(wikiFormStyles, 'wiki-input')}
          required
          minLength={3}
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
            {suggestedSummary
              ? 'Please write a short note (at least 3 characters) or pick a suggestion below.'
              : 'Please write a short note (at least 3 characters).'}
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
  readonly isBusy: boolean;
  readonly dirty: boolean;
  readonly saveDisabledHint: string | null;
  readonly onStayEditing: () => void;
  readonly onConfirmLeave: () => void;
  readonly onCancelSave: () => void;
  readonly onCloseAttempt: () => void;
}

export const EntityEditDrawerFooter: React.FC<EntityEditDrawerFooterProps> = ({
  isConfirmingLeave,
  isSaving,
  isBusy,
  dirty,
  saveDisabledHint,
  onStayEditing,
  onConfirmLeave,
  onCancelSave,
  onCloseAttempt,
}) => {
  if (isConfirmingLeave) {
    return (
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
