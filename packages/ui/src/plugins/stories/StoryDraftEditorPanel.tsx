import type { SpecialtyStory } from '@kinloom/core';
import type React from 'react';
import { useId } from 'react';
import { FieldError, RequiredMark } from '../../components/FormValidationPrimitives.js';
import { cx } from '../../lib/cx.js';
import { buildFieldAriaProps, type FieldErrorMap } from '../../lib/formValidation.js';
import styles from './Stories.module.css';
import {
  type StoryDraftFieldKey,
  type StoryEditorDraft,
  storyBeatProseFieldKey,
  storyBeatTitleFieldKey,
} from './storyDraftHelpers.js';

export const StoryDraftEditorPanel: React.FC<{
  readonly formRef: React.RefObject<HTMLFormElement | null>;
  readonly storyFormat: SpecialtyStory['format'];
  readonly draft: StoryEditorDraft;
  readonly isDirty: boolean;
  readonly hasSavedLocalDraft: boolean;
  readonly validationError: string | null;
  readonly fieldErrors: FieldErrorMap<StoryDraftFieldKey>;
  readonly onChangeDraft: (next: StoryEditorDraft, clearedKey?: StoryDraftFieldKey) => void;
  readonly onSaveDraft: () => void;
  readonly onResetToPublished: () => void;
  readonly onRequestCancel: () => void;
}> = ({
  formRef,
  storyFormat,
  draft,
  isDirty,
  hasSavedLocalDraft,
  validationError,
  fieldErrors,
  onChangeDraft,
  onSaveDraft,
  onResetToPublished,
  onRequestCancel,
}) => {
  const titleId = useId();
  const summaryId = useId();
  const beatPrefix = useId();

  return (
    <form
      ref={formRef}
      noValidate
      className={cx(styles, 'story-editor-form')}
      aria-label="Story draft editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSaveDraft();
      }}
    >
      <p className={cx(styles, 'player-summary')} role="note">
        Preview only. Edits stay in this browser tab until you close it and are not published to the archive
        or visible to others.
      </p>

      <fieldset className={cx(styles, 'story-editor-fieldset')}>
        <legend className={cx(styles, 'story-editor-legend')}>Story Details</legend>

        <div className={cx(styles, 'story-editor-field')}>
          <label htmlFor={titleId} className={cx(styles, 'story-editor-label')}>
            Story Title <RequiredMark />
          </label>
          <input
            id={titleId}
            name="story_title"
            type="text"
            required
            maxLength={160}
            value={draft.title}
            className={cx(styles, 'story-editor-input')}
            {...buildFieldAriaProps({
              errorId: `${titleId}-error`,
              hasError: Boolean(fieldErrors.title),
            })}
            onChange={(e) => {
              onChangeDraft({ ...draft, title: e.target.value }, 'title');
            }}
            onBlur={() => {
              const trimmed = draft.title.trim();
              if (trimmed !== draft.title) {
                onChangeDraft({ ...draft, title: trimmed });
              }
            }}
          />
          <FieldError id={`${titleId}-error`} message={fieldErrors.title} />
        </div>

        <div className={cx(styles, 'story-editor-field')}>
          <label htmlFor={summaryId} className={cx(styles, 'story-editor-label')}>
            Summary <RequiredMark />
          </label>
          <textarea
            id={summaryId}
            name="story_summary"
            required
            rows={2}
            maxLength={400}
            value={draft.summary}
            className={cx(styles, 'story-editor-textarea')}
            {...buildFieldAriaProps({
              errorId: `${summaryId}-error`,
              hasError: Boolean(fieldErrors.summary),
            })}
            onChange={(e) => {
              onChangeDraft({ ...draft, summary: e.target.value }, 'summary');
            }}
          />
          <FieldError id={`${summaryId}-error`} message={fieldErrors.summary} />
        </div>
      </fieldset>

      <fieldset className={cx(styles, 'story-editor-fieldset')}>
        <legend className={cx(styles, 'story-editor-legend')}>
          {storyFormat === 'map' ? 'Journey Stops' : 'Chapters & Narration'}
        </legend>

        {draft.beats.map((beat, idx) => {
          const titleKey = storyBeatTitleFieldKey(idx);
          const proseKey = storyBeatProseFieldKey(idx);
          const beatTitleError = fieldErrors[titleKey];
          const beatProseError = fieldErrors[proseKey];
          const beatTitleErrorId = `${beatPrefix}-${idx}-title-error`;
          const beatProseErrorId = `${beatPrefix}-${idx}-prose-error`;

          return (
            <div key={beat.id} className={cx(styles, 'story-editor-beat-card')}>
              <h3 className={cx(styles, 'story-editor-beat-heading')}>
                {storyFormat === 'map' ? `Stop ${idx + 1}` : `Chapter ${idx + 1}`}
              </h3>

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-title`} className={cx(styles, 'story-editor-label')}>
                  Heading <RequiredMark />
                </label>
                <input
                  id={`${beatPrefix}-${idx}-title`}
                  type="text"
                  required
                  maxLength={140}
                  value={beat.title}
                  className={cx(styles, 'story-editor-input')}
                  {...buildFieldAriaProps({
                    errorId: beatTitleErrorId,
                    hasError: Boolean(beatTitleError),
                  })}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, title: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats }, titleKey);
                  }}
                />
                <FieldError id={beatTitleErrorId} message={beatTitleError} />
              </div>

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-prose`} className={cx(styles, 'story-editor-label')}>
                  Narrative Prose (Blank Line Separates Paragraphs) <RequiredMark />
                </label>
                <textarea
                  id={`${beatPrefix}-${idx}-prose`}
                  required
                  rows={4}
                  value={beat.prose}
                  className={cx(styles, 'story-editor-textarea')}
                  {...buildFieldAriaProps({
                    errorId: beatProseErrorId,
                    hasError: Boolean(beatProseError),
                  })}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, prose: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats }, proseKey);
                  }}
                />
                <FieldError id={beatProseErrorId} message={beatProseError} />
              </div>

              {storyFormat === 'scroll' && (
                <div className={cx(styles, 'story-editor-field')}>
                  <label htmlFor={`${beatPrefix}-${idx}-quote`} className={cx(styles, 'story-editor-label')}>
                    Pull Quote (Optional)
                  </label>
                  <input
                    id={`${beatPrefix}-${idx}-quote`}
                    type="text"
                    maxLength={240}
                    value={beat.pullQuote}
                    className={cx(styles, 'story-editor-input')}
                    onChange={(e) => {
                      const nextBeats = draft.beats.map((item, i) =>
                        i === idx ? { ...item, pullQuote: e.target.value } : item
                      );
                      onChangeDraft({ ...draft, beats: nextBeats });
                    }}
                  />
                </div>
              )}

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-caption`} className={cx(styles, 'story-editor-label')}>
                  Caption
                </label>
                <input
                  id={`${beatPrefix}-${idx}-caption`}
                  type="text"
                  maxLength={280}
                  value={beat.caption}
                  className={cx(styles, 'story-editor-input')}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, caption: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats });
                  }}
                />
              </div>
            </div>
          );
        })}
      </fieldset>

      {validationError && (
        <p role="alert" className={cx(styles, 'story-editor-error')}>
          {validationError}
        </p>
      )}

      <div className={cx(styles, 'story-editor-actions')}>
        <button type="submit" className={cx(styles, 'player-btn player-btn-primary')}>
          Apply Tab Preview
        </button>
        <button type="button" onClick={onRequestCancel} className={cx(styles, 'player-btn')}>
          Cancel
        </button>
        {hasSavedLocalDraft && (
          <button
            type="button"
            onClick={onResetToPublished}
            className={cx(styles, 'player-btn player-btn-danger')}
          >
            Discard Preview &amp; Restore Published
          </button>
        )}
        {isDirty && <span className={cx(styles, 'story-editor-dirty-note')}>Unsaved edits</span>}
      </div>
    </form>
  );
};
