import type { InspectedPersonPronunciationToken } from '@kinloom/core';
import { findIpaGlyphsInPhonetic } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import controlStyles from '../../../styles/Controls.module.css';
import { hasPronunciationContent } from '../../PronunciationBadge.js';
import pronunciationBadgeStyles from '../../PronunciationBadge.module.css';
import localStyles from '../PronunciationEditorSection.module.css';
import wikiFormStyles from '../WikiForms.module.css';
import type { SharedTokenDraft } from './pronunciationDraft.js';
import { PRONUNCIATION_ROLE_LABELS, SAFE_EXTERNAL_URL_RE } from './pronunciationDraft.js';

export interface KeyedPronunciationToken {
  readonly token: InspectedPersonPronunciationToken;
  readonly key: string;
  readonly isFirstEditable: boolean;
}

export function buildKeyedTokens(
  tokens: readonly InspectedPersonPronunciationToken[]
): KeyedPronunciationToken[] {
  const tokenOccurrences = new Map<string, number>();
  let firstEditableSeen = false;
  return tokens.map((token) => {
    const baseKey = token.kind !== 'token' ? `${token.kind}-${token.text}` : `${token.role}-${token.text}`;
    const count = (tokenOccurrences.get(baseKey) ?? 0) + 1;
    tokenOccurrences.set(baseKey, count);
    const isFirstEditable = token.kind === 'token' && !firstEditableSeen;
    if (isFirstEditable) {
      firstEditableSeen = true;
    }
    return {
      token,
      key: count === 1 ? baseKey : `${baseKey}#${count}`,
      isFirstEditable,
    };
  });
}

function buildTokenChipViewModel(token: InspectedPersonPronunciationToken, isSelected: boolean) {
  const hasShared = hasPronunciationContent(token.entry);
  const sharedGuideText = token.entry?.phonetic || token.entry?.ipa || '';
  const sharedSecondaryIpa = token.entry?.phonetic && token.entry?.ipa ? ` ${token.entry.ipa}` : '';
  const sourceUrl = token.entry?.source_url?.trim() ?? '';
  const sourceLabel = token.entry?.source_label?.trim() ?? '';
  const hasSafeSourceUrl = Boolean(sourceUrl && SAFE_EXTERNAL_URL_RE.test(sourceUrl));
  const chipBtnClass = `${localStyles['token-chip-btn']}${isSelected ? ` ${localStyles['is-active']}` : ''}${!hasShared ? ` ${localStyles['is-missing']}` : ''}`;
  return {
    roleLabel: PRONUNCIATION_ROLE_LABELS[token.role],
    hasSharedGuide: Boolean(hasShared && sharedGuideText),
    sharedGuideText,
    sharedSecondaryIpa,
    sourceUrl,
    sourceLabel,
    hasSafeSourceUrl,
    chipBtnClass,
  };
}

const SharedTokenSourceMeta: React.FC<{
  readonly sourceUrl: string;
  readonly sourceLabel: string;
  readonly hasSafeSourceUrl: boolean;
}> = ({ sourceUrl, sourceLabel, hasSafeSourceUrl }) => (
  <span
    className={`${cx(pronunciationBadgeStyles, 'pronunciation-source')} ${localStyles['token-source-meta']}`}
  >
    {hasSafeSourceUrl ? (
      <a
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={localStyles['token-source-link']}
      >
        {sourceLabel || 'Source'}
      </a>
    ) : (
      sourceLabel
    )}
  </span>
);

export interface SharedTokenChipItemProps {
  readonly token: InspectedPersonPronunciationToken;
  readonly isFirstEditable: boolean;
  readonly isSelected: boolean;
  readonly sharedEditorId: string;
  readonly isBusy: boolean;
  readonly primaryFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly onToggleToken: (token: InspectedPersonPronunciationToken) => void;
}

export const SharedTokenChipItem: React.FC<SharedTokenChipItemProps> = ({
  token,
  isFirstEditable,
  isSelected,
  sharedEditorId,
  isBusy,
  primaryFocusRef,
  onToggleToken,
}) => {
  const vm = buildTokenChipViewModel(token, isSelected);
  if (token.kind !== 'token') {
    return (
      <span className={localStyles['token-chip-static']}>
        <span className={localStyles['token-role']}>{vm.roleLabel}</span>
        <strong className={localStyles['token-name']}>{token.text}</strong>
      </span>
    );
  }

  const bindFocusRef = isFirstEditable
    ? (el: HTMLButtonElement | null): void => {
        if (primaryFocusRef) {
          primaryFocusRef.current = el;
        }
      }
    : undefined;

  return (
    <div
      className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-part')} ${localStyles['token-chip-item']}`}
    >
      <button
        ref={bindFocusRef}
        type="button"
        data-pronunciation-token={token.text}
        data-token-role={token.role}
        className={vm.chipBtnClass}
        disabled={isBusy}
        aria-expanded={isSelected}
        aria-controls={isSelected ? sharedEditorId : undefined}
        onClick={() => {
          onToggleToken(token);
        }}
      >
        <span
          className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-part-label')} ${localStyles['token-role']}`}
        >
          {vm.roleLabel}
        </span>
        <strong className={localStyles['token-name']}>{token.text}</strong>
        {vm.hasSharedGuide ? (
          <span
            className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-part-shared')} ${localStyles['token-guide']}`}
            translate="no"
          >
            {vm.sharedGuideText}
            {vm.sharedSecondaryIpa}
          </span>
        ) : (
          <span className={localStyles['token-missing-label']}>Not set</span>
        )}
      </button>

      {(vm.sourceLabel || vm.hasSafeSourceUrl) && (
        <SharedTokenSourceMeta
          sourceUrl={vm.sourceUrl}
          sourceLabel={vm.sourceLabel}
          hasSafeSourceUrl={vm.hasSafeSourceUrl}
        />
      )}
    </div>
  );
};

type SharedTokenEditableKey = 'ipa' | 'language' | 'note' | 'source_label' | 'source_url';

interface SharedTokenTextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly fieldKey: SharedTokenEditableKey;
  readonly disabled: boolean;
  readonly inputType?: 'text' | 'url';
  readonly disableAutocorrect?: boolean;
  readonly disableAutocapitalize?: boolean;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<SharedTokenDraft | null>>;
}

const SharedTokenTextField: React.FC<SharedTokenTextFieldProps> = ({
  id,
  label,
  placeholder,
  value,
  fieldKey,
  disabled,
  inputType = 'text',
  disableAutocorrect = false,
  disableAutocapitalize = false,
  onUpdateDraft,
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
        const nextValue = e.target.value;
        onUpdateDraft((prev) => (prev ? { ...prev, [fieldKey]: nextValue } : prev));
      }}
      disabled={disabled}
    />
  </div>
);

export interface SharedTokenDraftFormProps {
  readonly idPrefix: string;
  readonly sharedEditorId: string;
  readonly activeTokenDraft: SharedTokenDraft;
  readonly isSaving: boolean;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<SharedTokenDraft | null>>;
  readonly onSaveSharedToken: () => Promise<void>;
  readonly onCancelSharedToken: () => void;
}

export const SharedTokenDraftForm: React.FC<SharedTokenDraftFormProps> = ({
  idPrefix,
  sharedEditorId,
  activeTokenDraft,
  isSaving,
  onUpdateDraft,
  onSaveSharedToken,
  onCancelSharedToken,
}) => {
  const sharedPhoneticIpaGlyphs = findIpaGlyphsInPhonetic(activeTokenDraft.phonetic);
  const sharedPhoneticHintId = `${idPrefix}-shared-phonetic-hint`;

  return (
    <div
      id={sharedEditorId}
      className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-shared-editor')} ${localStyles['shared-editor']}`}
    >
      <div className={localStyles['shared-editor-header']}>
        <strong>Shared pronunciation for &ldquo;{activeTokenDraft.displayText}&rdquo;</strong>
        <span className={localStyles['shared-editor-hint']}>
          Applies immediately to every archive record sharing this name (does not wait for Save Changes).
          Generates audio if automatic audio is enabled.
        </span>
      </div>

      <div className={cx(wikiFormStyles, 'wiki-field-grid')}>
        <div className={cx(wikiFormStyles, 'wiki-field')}>
          <label htmlFor={`${idPrefix}-shared-phonetic`} className={cx(wikiFormStyles, 'wiki-field-label')}>
            Respelling
          </label>
          <input
            id={`${idPrefix}-shared-phonetic`}
            type="text"
            className={cx(wikiFormStyles, 'wiki-input')}
            placeholder="e.g. DAN-yuhl or MER-ser"
            autoCorrect="off"
            spellCheck={false}
            value={activeTokenDraft.phonetic}
            aria-describedby={sharedPhoneticIpaGlyphs.length > 0 ? sharedPhoneticHintId : undefined}
            onChange={(e) => {
              const nextValue = e.target.value;
              onUpdateDraft((prev) => (prev ? { ...prev, phonetic: nextValue } : prev));
            }}
            disabled={isSaving}
          />
          {sharedPhoneticIpaGlyphs.length > 0 && (
            <span id={sharedPhoneticHintId} className={localStyles['ipa-hint']}>
              Found IPA symbol ({sharedPhoneticIpaGlyphs.join(', ')}). Use plain English syllables in
              Respelling (e.g. DAN-yuhl) and put IPA symbols in IPA (optional).
            </span>
          )}
        </div>

        <SharedTokenTextField
          id={`${idPrefix}-shared-ipa`}
          label="IPA (optional)"
          placeholder="e.g. /ˈdæn.jəl/"
          value={activeTokenDraft.ipa}
          fieldKey="ipa"
          disabled={isSaving}
          disableAutocorrect
          disableAutocapitalize
          onUpdateDraft={onUpdateDraft}
        />

        <SharedTokenTextField
          id={`${idPrefix}-shared-lang`}
          label="Language"
          placeholder="e.g. en-US, nl, pl"
          value={activeTokenDraft.language}
          fieldKey="language"
          disabled={isSaving}
          disableAutocorrect
          disableAutocapitalize
          onUpdateDraft={onUpdateDraft}
        />

        <SharedTokenTextField
          id={`${idPrefix}-shared-note`}
          label="Note"
          placeholder="e.g. Stress on first syllable"
          value={activeTokenDraft.note}
          fieldKey="note"
          disabled={isSaving}
          onUpdateDraft={onUpdateDraft}
        />

        <SharedTokenTextField
          id={`${idPrefix}-shared-source-label`}
          label="Source label (optional)"
          placeholder="e.g. Wiktionary (Dutch IPA) or Family oral tradition"
          value={activeTokenDraft.source_label}
          fieldKey="source_label"
          disabled={isSaving}
          onUpdateDraft={onUpdateDraft}
        />

        <SharedTokenTextField
          id={`${idPrefix}-shared-source-url`}
          label="Source URL (optional)"
          placeholder="e.g. https://en.wiktionary.org/wiki/…"
          value={activeTokenDraft.source_url}
          fieldKey="source_url"
          inputType="url"
          disabled={isSaving}
          disableAutocorrect
          disableAutocapitalize
          onUpdateDraft={onUpdateDraft}
        />
      </div>

      <div className={localStyles['shared-editor-actions']}>
        <button
          type="button"
          className={'wiki-pronunciation-shared-save-btn'}
          disabled={isSaving}
          onClick={() => {
            void onSaveSharedToken();
          }}
        >
          {isSaving ? 'Saving…' : `Save for all ${activeTokenDraft.displayText} records`}
        </button>
        <button
          type="button"
          className={cx(controlStyles, 'pill-btn')}
          disabled={isSaving}
          onClick={onCancelSharedToken}
        >
          Cancel
        </button>
      </div>
    </div>
  );
};
