import type { InspectedPersonPronunciationToken, Pronunciation } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import { PronunciationBadge } from '../../PronunciationBadge.js';
import pronunciationBadgeStyles from '../../PronunciationBadge.module.css';
import localStyles from '../PronunciationEditorSection.module.css';
import type { SharedTokenDraft } from './pronunciationDraft.js';
import {
  buildKeyedTokens,
  SharedTokenChipItem,
  SharedTokenDraftForm,
} from './SharedTokenPronunciationParts.js';

export interface SharedTokenPronunciationEditorProps {
  readonly idPrefix: string;
  readonly tokens: readonly InspectedPersonPronunciationToken[];
  readonly composed: Pronunciation | null;
  readonly previewLabel: string;
  readonly baseUrl?: string | undefined;
  readonly isBusy: boolean;
  readonly primaryFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly activeTokenDraft: SharedTokenDraft | null;
  readonly sharedSaveStatus: 'idle' | 'saving' | 'success' | 'error';
  readonly sharedSaveMessage: string | null;
  readonly onToggleToken: (token: InspectedPersonPronunciationToken) => void;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<SharedTokenDraft | null>>;
  readonly onSaveSharedToken: () => Promise<void>;
  readonly onCancelSharedToken: () => void;
}

function isTokenSelected(
  token: InspectedPersonPronunciationToken,
  activeTokenDraft: SharedTokenDraft | null
): boolean {
  if (!activeTokenDraft || token.kind !== 'token') {
    return false;
  }
  const termKey = (token.lexiconKey ?? token.text).trim().toLowerCase();
  return activeTokenDraft.term.toLowerCase() === termKey;
}

export const SharedTokenPronunciationEditor: React.FC<SharedTokenPronunciationEditorProps> = ({
  idPrefix,
  tokens,
  composed,
  previewLabel,
  baseUrl,
  isBusy,
  primaryFocusRef,
  activeTokenDraft,
  sharedSaveStatus,
  sharedSaveMessage,
  onToggleToken,
  onUpdateDraft,
  onSaveSharedToken,
  onCancelSharedToken,
}) => {
  const sharedEditorId = `${idPrefix}-shared-editor`;
  const keyedTokens = buildKeyedTokens(tokens);
  const isError = sharedSaveStatus === 'error';

  return (
    <div
      className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-breakdown')} ${localStyles['token-section']}`}
    >
      <p className={localStyles['pronunciation-intro']}>
        Select any name token to edit its shared Respelling and IPA across all matching records.
      </p>

      <div
        className={`${cx(pronunciationBadgeStyles, 'wiki-pronunciation-breakdown-parts')} ${localStyles['token-chip-list']}`}
        data-testid="pronunciation-token-chips"
      >
        {keyedTokens.map(({ token, key, isFirstEditable }) => (
          <SharedTokenChipItem
            key={key}
            token={token}
            isFirstEditable={isFirstEditable}
            isSelected={isTokenSelected(token, activeTokenDraft)}
            sharedEditorId={sharedEditorId}
            isBusy={isBusy}
            primaryFocusRef={primaryFocusRef}
            onToggleToken={onToggleToken}
          />
        ))}
      </div>

      {composed && (
        <div className={localStyles['composed-preview']} data-testid="pronunciation-composed-preview">
          <span className={localStyles['composed-label']}>Composed from shared names:</span>
          <PronunciationBadge pronunciation={composed} label={previewLabel} baseUrl={baseUrl} />
        </div>
      )}

      {activeTokenDraft && (
        <SharedTokenDraftForm
          idPrefix={idPrefix}
          sharedEditorId={sharedEditorId}
          activeTokenDraft={activeTokenDraft}
          isSaving={sharedSaveStatus === 'saving'}
          onUpdateDraft={onUpdateDraft}
          onSaveSharedToken={onSaveSharedToken}
          onCancelSharedToken={onCancelSharedToken}
        />
      )}

      {sharedSaveMessage && (
        <div
          className={`${localStyles['status-note']} ${isError ? localStyles['is-error'] : localStyles['is-success']}`}
          role={isError ? 'alert' : 'status'}
        >
          {sharedSaveMessage}
        </div>
      )}
    </div>
  );
};
