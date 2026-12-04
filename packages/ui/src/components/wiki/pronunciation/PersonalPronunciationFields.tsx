import type { Pronunciation } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import { hasPronunciationContent, PronunciationBadge } from '../../PronunciationBadge.js';
import pronunciationBadgeStyles from '../../PronunciationBadge.module.css';
import localStyles from '../PronunciationEditorSection.module.css';
import wikiFormStyles from '../WikiForms.module.css';
import type { PronunciationStringFieldKey } from './pronunciationDraft.js';

export interface PersonalPronunciationTextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly fieldKey: PronunciationStringFieldKey;
  readonly disabled: boolean;
  readonly inputType?: 'text' | 'url';
  readonly disableAutocorrect?: boolean;
  readonly disableAutocapitalize?: boolean;
  readonly onUpdateField: (key: PronunciationStringFieldKey, value: string) => void;
}

export const PersonalPronunciationTextField: React.FC<PersonalPronunciationTextFieldProps> = ({
  id,
  label,
  placeholder,
  value,
  fieldKey,
  disabled,
  inputType = 'text',
  disableAutocorrect = false,
  disableAutocapitalize = false,
  onUpdateField,
}) => (
  <div className={cx(wikiFormStyles, 'wiki-field')}>
    <label htmlFor={id} className={cx(wikiFormStyles, 'wiki-field-label')}>
      {label}
    </label>
    <input
      id={id}
      type={inputType}
      className={cx(wikiFormStyles, 'wiki-input')}
      placeholder={placeholder}
      autoCorrect={disableAutocorrect ? 'off' : undefined}
      autoCapitalize={disableAutocapitalize ? 'none' : undefined}
      spellCheck={disableAutocorrect ? false : undefined}
      value={value}
      onChange={(e) => {
        onUpdateField(fieldKey, e.target.value);
      }}
      disabled={disabled}
    />
  </div>
);

function getGenerateAudioButtonLabel(
  audioGenStatus: 'idle' | 'loading' | 'success' | 'error',
  hasAudioUrl: boolean
): string {
  if (audioGenStatus === 'loading') {
    return 'Generating…';
  }
  return hasAudioUrl ? 'Regenerate Audio' : 'Generate Audio';
}

export interface PersonalPronunciationAudioSectionProps {
  readonly draftPronunciation: Pronunciation | null;
  readonly previewLabel: string;
  readonly baseUrl?: string | undefined;
  readonly isBusy: boolean;
  readonly audioGenStatus: 'idle' | 'loading' | 'success' | 'error';
  readonly audioGenMessage: string | null;
  readonly onGenerateAudio: () => Promise<void>;
}

export const PersonalPronunciationAudioSection: React.FC<PersonalPronunciationAudioSectionProps> = ({
  draftPronunciation,
  previewLabel,
  baseUrl,
  isBusy,
  audioGenStatus,
  audioGenMessage,
  onGenerateAudio,
}) => {
  const isError = audioGenStatus === 'error';
  const buttonLabel = getGenerateAudioButtonLabel(audioGenStatus, Boolean(draftPronunciation?.audio_url));

  return (
    <>
      <div className={cx(pronunciationBadgeStyles, 'wiki-pronunciation-actions')}>
        <button
          type="button"
          className={'wiki-pronunciation-gen-btn'}
          disabled={isBusy || audioGenStatus === 'loading'}
          onClick={() => {
            void onGenerateAudio();
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </svg>
          {buttonLabel}
        </button>
        {hasPronunciationContent(draftPronunciation) && (
          <div className={cx(pronunciationBadgeStyles, 'wiki-pronunciation-preview')}>
            <PronunciationBadge pronunciation={draftPronunciation} label={previewLabel} baseUrl={baseUrl} />
          </div>
        )}
      </div>

      {audioGenMessage && (
        <div
          className={`${localStyles['status-note']} ${isError ? localStyles['is-error'] : localStyles['is-success']}`}
          role={isError ? 'alert' : 'status'}
        >
          {audioGenMessage}
        </div>
      )}
    </>
  );
};
