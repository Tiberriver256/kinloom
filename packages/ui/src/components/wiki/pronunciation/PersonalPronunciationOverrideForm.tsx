import type { Pronunciation } from '@kinloom/core';
import { findIpaGlyphsInPhonetic } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import localStyles from '../PronunciationEditorSection.module.css';
import wikiFormStyles from '../WikiForms.module.css';
import {
  PersonalPronunciationAudioSection,
  PersonalPronunciationTextField,
} from './PersonalPronunciationFields.js';
import type { PronunciationStringFieldKey } from './pronunciationDraft.js';

export interface PersonalPronunciationOverrideFormProps {
  readonly idPrefix: string;
  readonly overridePanelId: string;
  readonly draftPronunciation: Pronunciation | null;
  readonly previewLabel: string;
  readonly baseUrl?: string | undefined;
  readonly isBusy: boolean;
  readonly hasEditablePersonTokens: boolean;
  readonly primaryFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly audioGenStatus: 'idle' | 'loading' | 'success' | 'error';
  readonly audioGenMessage: string | null;
  readonly onUpdateField: (key: PronunciationStringFieldKey, value: string) => void;
  readonly onGenerateAudio: () => Promise<void>;
}

function readDraftValues(draft: Pronunciation | null): Record<PronunciationStringFieldKey, string> {
  return {
    phonetic: draft?.phonetic ?? '',
    ipa: draft?.ipa ?? '',
    language: draft?.language ?? '',
    note: draft?.note ?? '',
    source_label: draft?.source_label ?? '',
    source_url: draft?.source_url ?? '',
    audio_url: draft?.audio_url ?? '',
    region: draft?.region ?? '',
  };
}

export const PersonalPronunciationOverrideForm: React.FC<PersonalPronunciationOverrideFormProps> = ({
  idPrefix,
  overridePanelId,
  draftPronunciation,
  previewLabel,
  baseUrl,
  isBusy,
  hasEditablePersonTokens,
  primaryFocusRef,
  audioGenStatus,
  audioGenMessage,
  onUpdateField,
  onGenerateAudio,
}) => {
  const values = readDraftValues(draftPronunciation);
  const personalPhoneticIpaGlyphs = findIpaGlyphsInPhonetic(draftPronunciation?.phonetic);
  const personalPhoneticHintId = `${idPrefix}-personal-phonetic-hint`;

  const bindPhoneticRef = !hasEditablePersonTokens
    ? (el: HTMLInputElement | null): void => {
        if (primaryFocusRef) {
          primaryFocusRef.current = el;
        }
      }
    : undefined;

  return (
    <div id={overridePanelId}>
      <div className={cx(wikiFormStyles, 'wiki-field-grid')}>
        <div className={cx(wikiFormStyles, 'wiki-field')}>
          <label htmlFor={`${idPrefix}-personal-phonetic`} className={cx(wikiFormStyles, 'wiki-field-label')}>
            Respelling
          </label>
          <input
            ref={bindPhoneticRef}
            id={`${idPrefix}-personal-phonetic`}
            type="text"
            className={cx(wikiFormStyles, 'wiki-input')}
            placeholder="e.g. MER-ser or LAY-den"
            autoCorrect="off"
            spellCheck={false}
            value={values.phonetic}
            aria-describedby={personalPhoneticIpaGlyphs.length > 0 ? personalPhoneticHintId : undefined}
            onChange={(e) => {
              onUpdateField('phonetic', e.target.value);
            }}
            disabled={isBusy}
          />
          {personalPhoneticIpaGlyphs.length > 0 && (
            <span id={personalPhoneticHintId} className={localStyles['ipa-hint']}>
              Found IPA symbol ({personalPhoneticIpaGlyphs.join(', ')}). Use plain English syllables in
              Respelling (e.g. DAN-yuhl) and put IPA symbols in IPA (optional).
            </span>
          )}
        </div>

        <PersonalPronunciationTextField
          id={`${idPrefix}-personal-ipa`}
          label="IPA (optional)"
          placeholder="e.g. /ˈmɜːr.sər/"
          value={values.ipa}
          fieldKey="ipa"
          disabled={isBusy}
          disableAutocorrect
          disableAutocapitalize
          onUpdateField={onUpdateField}
        />

        <PersonalPronunciationTextField
          id={`${idPrefix}-personal-lang`}
          label="Language / origin"
          placeholder="e.g. nl, pl, en-US"
          value={values.language}
          fieldKey="language"
          disabled={isBusy}
          disableAutocorrect
          disableAutocapitalize
          onUpdateField={onUpdateField}
        />

        <PersonalPronunciationTextField
          id={`${idPrefix}-personal-note`}
          label="Pronunciation note (optional)"
          placeholder="e.g. Stress on first syllable"
          value={values.note}
          fieldKey="note"
          disabled={isBusy}
          onUpdateField={onUpdateField}
        />

        <PersonalPronunciationTextField
          id={`${idPrefix}-personal-source-label`}
          label="Source label (optional)"
          placeholder="e.g. Wiktionary (Dutch IPA)"
          value={values.source_label}
          fieldKey="source_label"
          disabled={isBusy}
          onUpdateField={onUpdateField}
        />

        <PersonalPronunciationTextField
          id={`${idPrefix}-personal-source-url`}
          label="Source URL (optional)"
          placeholder="e.g. https://en.wiktionary.org/wiki/Leiden"
          value={values.source_url}
          fieldKey="source_url"
          inputType="url"
          disabled={isBusy}
          disableAutocorrect
          disableAutocapitalize
          onUpdateField={onUpdateField}
        />
      </div>

      <PersonalPronunciationAudioSection
        draftPronunciation={draftPronunciation}
        previewLabel={previewLabel}
        baseUrl={baseUrl}
        isBusy={isBusy}
        audioGenStatus={audioGenStatus}
        audioGenMessage={audioGenMessage}
        onGenerateAudio={onGenerateAudio}
      />
    </div>
  );
};
