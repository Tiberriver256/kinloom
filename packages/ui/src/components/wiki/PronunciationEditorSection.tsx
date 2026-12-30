import type { ArchiveDataSource, EntityType, Pronunciation } from '@kinloom/core';
import { inspectPersonPronunciationTokens } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { hasPronunciationContent } from '../PronunciationBadge.js';
import pronunciationBadgeStyles from '../PronunciationBadge.module.css';
import localStyles from './PronunciationEditorSection.module.css';
import { PersonalPronunciationOverrideForm } from './pronunciation/PersonalPronunciationOverrideForm.js';
import type { PronunciationStringFieldKey } from './pronunciation/pronunciationDraft.js';
import {
  cleanPronunciation,
  PRONUNCIATION_STRING_KEYS,
  readDraftPronunciation,
} from './pronunciation/pronunciationDraft.js';
import { SharedTokenPronunciationEditor } from './pronunciation/SharedTokenPronunciationEditor.js';
import {
  usePronunciationAudioGenerator,
  useSharedTokenEditor,
} from './pronunciation/usePronunciationEditorActions.js';
import wikiFormStyles from './WikiForms.module.css';

export type { PronunciationStringFieldKey };
export { cleanPronunciation, PRONUNCIATION_STRING_KEYS, readDraftPronunciation };

export interface PronunciationEditorSectionProps {
  entityType: Extract<EntityType, 'person' | 'place'>;
  entityId: string;
  fullName: string;
  givenName: string;
  surname: string;
  placeName: string;
  previewLabel: string;
  draftPronunciation: Pronunciation | null;
  pronunciations: Readonly<Record<string, Pronunciation>>;
  dataSource?: ArchiveDataSource;
  baseUrl?: string;
  isBusy: boolean;
  fieldsetRef?: React.RefObject<HTMLFieldSetElement | null>;
  primaryFocusRef?: React.RefObject<HTMLElement | null>;
  onUpdatePronunciation: (next: Pronunciation | null) => void;
  onSetPronunciations: (next: Record<string, Pronunciation>) => void;
}

interface PersonalOverrideHeaderRowProps {
  hasPersonalOverride: boolean;
  hasAnySharedToken: boolean;
  allTokensResolved: boolean;
  userExpandedOverride: boolean;
  overridePanelId: string;
  isBusy: boolean;
  onClearPersonalOverride: () => void;
  onToggleExpand: () => void;
}

const PersonalOverrideHeaderRow: React.FC<PersonalOverrideHeaderRowProps> = ({
  hasPersonalOverride,
  hasAnySharedToken,
  allTokensResolved,
  userExpandedOverride,
  overridePanelId,
  isBusy,
  onClearPersonalOverride,
  onToggleExpand,
}) => (
  <div className={localStyles['override-header-row']}>
    <div className={cx(pronunciationBadgeStyles, 'wiki-pronunciation-override-heading')}>
      Override for this person only (optional)
    </div>

    {hasPersonalOverride && hasAnySharedToken && (
      <button
        type="button"
        className={localStyles['clear-override-btn']}
        disabled={isBusy}
        onClick={onClearPersonalOverride}
      >
        Use shared name pronunciations (clear override)
      </button>
    )}

    {!hasPersonalOverride && allTokensResolved && (
      <button
        type="button"
        className={localStyles['override-toggle-btn']}
        disabled={isBusy}
        aria-expanded={userExpandedOverride}
        aria-controls={overridePanelId}
        onClick={onToggleExpand}
      >
        {userExpandedOverride ? 'Hide person override' : 'Customize for this person only'}
      </button>
    )}
  </div>
);

export const PronunciationEditorSection: React.FC<PronunciationEditorSectionProps> = (props) => (
  <PronunciationEditorSectionContent key={`${props.entityType}:${props.entityId}`} {...props} />
);

const PronunciationEditorSectionContent: React.FC<PronunciationEditorSectionProps> = ({
  entityType,
  entityId,
  fullName,
  givenName,
  surname,
  placeName,
  previewLabel,
  draftPronunciation,
  pronunciations,
  dataSource: dataSourceProp,
  baseUrl,
  isBusy,
  fieldsetRef,
  primaryFocusRef,
  onUpdatePronunciation,
  onSetPronunciations,
}) => {
  const optionalArchive = useOptionalArchiveData();
  const resolvedDataSource = dataSourceProp ?? optionalArchive?.dataSource;
  const idPrefix = useId();
  const [overrideClearedNotice, setOverrideClearedNotice] = useState<string | null>(null);
  const [userExpandedOverride, setUserExpandedOverride] = useState<boolean>(false);

  const sharedToken = useSharedTokenEditor(resolvedDataSource, onSetPronunciations);

  const updatePronunciationField = (key: PronunciationStringFieldKey, value: string): void => {
    setOverrideClearedNotice(null);
    const current = draftPronunciation ?? {};
    const next: Record<string, unknown> = { ...current, [key]: value };
    if (value === '') {
      delete next[key];
    }
    onUpdatePronunciation(cleanPronunciation(next, false));
  };

  const audioGenerator = usePronunciationAudioGenerator({
    entityType,
    entityId,
    fullName,
    placeName,
    draftPronunciation,
    resolvedDataSource,
    onAudioUrlGenerated: (audioUrl) => {
      updatePronunciationField('audio_url', audioUrl);
    },
  });

  const inspection =
    entityType === 'person'
      ? inspectPersonPronunciationTokens(
          { full_name: fullName, given_name: givenName, surname, is_living: false },
          pronunciations
        )
      : null;

  const hasPersonalOverride = hasPronunciationContent(draftPronunciation);
  const allTokensResolved = Boolean(inspection?.allTokensResolved);
  const hasAnySharedToken = Boolean(inspection?.hasAnySharedToken);
  const showPersonalOverrideFields =
    entityType !== 'person' || hasPersonalOverride || !allTokensResolved || userExpandedOverride;

  const overridePanelId = `${idPrefix}-override-panel`;
  const hasEditablePersonTokens = Boolean(inspection?.tokens.some((tok) => tok.kind === 'token'));

  return (
    <fieldset
      ref={fieldsetRef}
      className={joinClasses(
        cx(wikiFormStyles, 'wiki-citation-fieldset'),
        cx(pronunciationBadgeStyles, 'wiki-pronunciation-fieldset'),
        localStyles['pronunciation-fieldset']
      )}
    >
      <legend className={cx(wikiFormStyles, 'wiki-field-label')}>Pronunciation</legend>

      {entityType === 'person' && inspection && inspection.tokens.length > 0 && (
        <SharedTokenPronunciationEditor
          idPrefix={idPrefix}
          tokens={inspection.tokens}
          composed={inspection.composed}
          previewLabel={previewLabel}
          baseUrl={baseUrl}
          isBusy={isBusy}
          primaryFocusRef={primaryFocusRef}
          activeTokenDraft={sharedToken.activeTokenDraft}
          sharedSaveStatus={sharedToken.sharedSaveStatus}
          sharedSaveMessage={sharedToken.sharedSaveMessage}
          onToggleToken={sharedToken.openOrToggleTokenEditor}
          onUpdateDraft={sharedToken.setActiveTokenDraft}
          onSaveSharedToken={sharedToken.handleSaveSharedToken}
          onCancelSharedToken={sharedToken.handleCancelSharedToken}
        />
      )}

      {entityType === 'person' && (
        <PersonalOverrideHeaderRow
          hasPersonalOverride={hasPersonalOverride}
          hasAnySharedToken={hasAnySharedToken}
          allTokensResolved={allTokensResolved}
          userExpandedOverride={userExpandedOverride}
          overridePanelId={overridePanelId}
          isBusy={isBusy}
          onClearPersonalOverride={() => {
            onUpdatePronunciation(null);
            setUserExpandedOverride(false);
            setOverrideClearedNotice('Personal override cleared. Save changes to inherit from shared names.');
          }}
          onToggleExpand={() => {
            setUserExpandedOverride((prev) => !prev);
          }}
        />
      )}

      {overrideClearedNotice && (
        <div className={`${localStyles['status-note']} ${localStyles['is-success']}`} role="status">
          {overrideClearedNotice}
        </div>
      )}

      {showPersonalOverrideFields && (
        <PersonalPronunciationOverrideForm
          idPrefix={idPrefix}
          overridePanelId={overridePanelId}
          draftPronunciation={draftPronunciation}
          previewLabel={previewLabel}
          baseUrl={baseUrl}
          isBusy={isBusy}
          hasEditablePersonTokens={hasEditablePersonTokens}
          primaryFocusRef={primaryFocusRef}
          audioGenStatus={audioGenerator.audioGenStatus}
          audioGenMessage={audioGenerator.audioGenMessage}
          onUpdateField={updatePronunciationField}
          onGenerateAudio={audioGenerator.handleGeneratePronunciationAudio}
        />
      )}
    </fieldset>
  );
};
