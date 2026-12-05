import type {
  ArchiveDataSource,
  EditorCitationMode,
  EntityPayload,
  EntityType,
  Pronunciation,
} from '@kinloom/core';
import type { ChangeKind } from '@kinloom/core/changesets';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import { PronunciationEditorSection, readDraftPronunciation } from '../PronunciationEditorSection.js';
import wikiFormStyles from '../WikiForms.module.css';
import type { ContinuationWindowEntry } from './continuationWindow.js';
import { EntityDangerZone, EntityDrawerStatusBanners } from './EntityDrawerChrome.js';
import { EntityCitationFieldset } from './EntityEditDrawerSections.js';
import type { DerivedEditDrawerState } from './entityEditDrawerHelpers.js';
import { asString, asStringArray, type EntityEditFormEntry } from './fieldTypes.js';
import { PersonLivePreviewCard } from './PersonLivePreviewCard.js';
import { RecordChangeCard } from './RecordChangeCard.js';

export interface EntityEditDrawerBodyProps {
  readonly bodyRef: React.RefObject<HTMLDivElement | null>;
  readonly entityId: string;
  readonly title?: string | undefined;
  readonly formEntry: EntityEditFormEntry;
  readonly draft: EntityPayload;
  readonly summary: string;
  readonly changeKind: ChangeKind;
  readonly citationMode: EditorCitationMode;
  readonly sourceIds: readonly string[];
  readonly availableSources: readonly { readonly id: string; readonly citation: string }[];
  readonly baseRevisionId: number;
  readonly syncingRevision: boolean;
  readonly isSaving: boolean;
  readonly isSaved: boolean;
  readonly isBusy: boolean;
  readonly isConflict: boolean;
  readonly conflict: React.ComponentProps<typeof EntityDrawerStatusBanners>['conflict'];
  readonly isNetworkError: boolean;
  readonly networkError: string | null;
  readonly submitted: boolean;
  readonly derived: DerivedEditDrawerState;
  readonly activeContinuation: ContinuationWindowEntry | null;
  readonly primaryPersonId: string;
  readonly continuationMode: 'auto' | 'continue' | 'separate';
  readonly pronunciations: Readonly<Record<string, Pronunciation>>;
  readonly dataSource: ArchiveDataSource;
  readonly baseUrl?: string | undefined;
  readonly pronunciationFieldsetRef: React.RefObject<HTMLFieldSetElement | null>;
  readonly pronunciationPrimaryFocusRef: React.RefObject<HTMLElement | null>;
  readonly deleteConfirmOpen: boolean;
  readonly deleteSummary: string;
  readonly isDeleting: boolean;
  readonly deleteError: string | null;
  readonly updateField: (key: string, value: unknown) => void;
  readonly replaceDraft: (nextDraft: EntityPayload) => void;
  readonly onSetPronunciations: (next: Record<string, Pronunciation>) => void;
  readonly onCitationModeChange: (mode: EditorCitationMode) => void;
  readonly onSourceIdChange: (nextId: string) => void;
  readonly onSummaryChange: (nextSummary: string) => void;
  readonly onSummaryBlur: () => void;
  readonly onChangeKind: (nextKind: ChangeKind) => void;
  readonly onContinuationModeChange: (mode: 'continue' | 'separate') => void;
  readonly onSend: (
    event:
      | { type: 'STAY_EDITING' }
      | { type: 'CONFIRM_LEAVE' }
      | { type: 'START_EDIT' }
      | { type: 'DISMISS_SAVED' }
      | { type: 'ACCEPT_SERVER' }
      | { type: 'REBASE_AND_RETRY' }
      | { type: 'REBASE_TO_EDIT' }
      | { type: 'DISCARD_DRAFT' }
      | { type: 'RETRY_SAVE' }
      | { type: 'RETURN_TO_EDIT' }
      | { type: 'REQUEST_DELETE' }
      | { type: 'CANCEL_DELETE' }
      | { type: 'SET_DELETE_SUMMARY'; summary: string }
      | { type: 'CONFIRM_DELETE' }
  ) => void;
  readonly onReloadArchive: () => void;
  readonly onClose: () => void;
}

export const EntityEditDrawerBody: React.FC<EntityEditDrawerBodyProps> = ({
  bodyRef,
  entityId,
  title,
  formEntry,
  draft,
  summary,
  changeKind,
  citationMode,
  sourceIds,
  availableSources,
  baseRevisionId,
  syncingRevision,
  isSaving,
  isBusy,
  isConflict,
  conflict,
  isNetworkError,
  networkError,
  submitted,
  derived,
  activeContinuation,
  primaryPersonId,
  continuationMode,
  pronunciations,
  dataSource,
  baseUrl,
  pronunciationFieldsetRef,
  pronunciationPrimaryFocusRef,
  deleteConfirmOpen,
  deleteSummary,
  isDeleting,
  deleteError,
  updateField,
  replaceDraft,
  onSetPronunciations,
  onCitationModeChange,
  onSourceIdChange,
  onSummaryChange,
  onSummaryBlur,
  onChangeKind,
  onContinuationModeChange,
  onSend,
  onReloadArchive,
  onClose,
}) => {
  const EntityFields = formEntry.Fields;
  const pronunciationEntityType: Extract<EntityType, 'person' | 'place'> | undefined =
    formEntry.pronunciationEntityType;
  const canEditPronunciation = Boolean(pronunciationEntityType && formEntry.supportsPronunciation?.(draft));
  const pronunciationPreviewLabel =
    formEntry.getPronunciationPreviewLabel?.(draft, title, entityId) ?? title ?? entityId;

  return (
    <div ref={bodyRef} className={cx(wikiFormStyles, 'wiki-edit-drawer-body')}>
      <EntityDrawerStatusBanners
        syncingRevision={syncingRevision}
        isSaving={isSaving}
        isConfirmingLeave={false}
        isSaved={false}
        baseRevisionId={baseRevisionId}
        isConflict={isConflict}
        conflict={conflict}
        draft={draft}
        isNetworkError={isNetworkError}
        networkError={networkError}
        validationErrors={derived.combinedValidationErrors}
        onStayEditing={() => onSend({ type: 'STAY_EDITING' })}
        onConfirmLeave={() => {
          onSend({ type: 'CONFIRM_LEAVE' });
          onClose();
        }}
        onEditAgain={() => onSend({ type: 'START_EDIT' })}
        onDismissSaved={() => {
          onSend({ type: 'DISMISS_SAVED' });
          onClose();
        }}
        onAcceptServer={() => {
          onSend({ type: 'ACCEPT_SERVER' });
          onReloadArchive();
          onClose();
        }}
        onRebaseAndRetry={() => onSend({ type: 'REBASE_AND_RETRY' })}
        onRebaseToEdit={() => onSend({ type: 'REBASE_TO_EDIT' })}
        onDiscardDraft={() => {
          onSend({ type: 'DISCARD_DRAFT' });
          onClose();
        }}
        onRetrySave={() => onSend({ type: 'RETRY_SAVE' })}
        onReturnToEdit={() => onSend({ type: 'RETURN_TO_EDIT' })}
      />

      {derived.isPerson && (
        <PersonLivePreviewCard
          fullName={asString(draft['full_name'])}
          birthEdtf={asString(draft['birth_edtf'])}
          deathEdtf={asString(draft['death_edtf'])}
          isLiving={Boolean(draft['is_living'])}
          hasPrimarySource={citationMode === 'cited'}
          altNames={asStringArray(draft['alt_names'])}
        />
      )}

      <div className={cx(wikiFormStyles, 'wiki-edit-form')}>
        <EntityFields
          key={entityId}
          draft={draft}
          isBusy={isBusy}
          showErrors={submitted}
          updateField={updateField}
          replaceDraft={replaceDraft}
        />

        {canEditPronunciation && pronunciationEntityType && (
          <PronunciationEditorSection
            entityType={pronunciationEntityType}
            entityId={entityId}
            fullName={asString(draft['full_name'])}
            givenName={asString(draft['given_name'])}
            surname={asString(draft['surname'])}
            placeName={asString(draft['name'])}
            previewLabel={pronunciationPreviewLabel}
            draftPronunciation={readDraftPronunciation(draft['pronunciation'])}
            pronunciations={pronunciations}
            dataSource={dataSource}
            {...(baseUrl !== undefined ? { baseUrl } : {})}
            isBusy={isBusy}
            fieldsetRef={pronunciationFieldsetRef}
            primaryFocusRef={pronunciationPrimaryFocusRef}
            onUpdatePronunciation={(next) => updateField('pronunciation', next)}
            onSetPronunciations={onSetPronunciations}
          />
        )}

        <EntityCitationFieldset
          entityId={entityId}
          citationMode={citationMode}
          sourceIds={sourceIds}
          availableSources={availableSources}
          isBusy={isBusy}
          collapseMinorEdit={changeKind === 'chore'}
          onChangeMode={onCitationModeChange}
          onChangeSourceId={onSourceIdChange}
        />

        <RecordChangeCard
          summary={summary}
          autoDefaultSummary={derived.autoDefaultSummary}
          changeKind={changeKind}
          suggestedChangeKind={derived.suggestedChangeKind}
          showSummaryError={derived.showSummaryError}
          isBusy={isBusy}
          activeContinuation={activeContinuation}
          primaryPersonId={primaryPersonId}
          sourceKey={sourceIds[0] ?? null}
          continuationMode={continuationMode}
          onChangeSummary={onSummaryChange}
          onBlurSummary={onSummaryBlur}
          onChangeKind={onChangeKind}
          onContinuationModeChange={onContinuationModeChange}
        />
      </div>

      {dataSource.deleteEntity && (
        <EntityDangerZone
          confirmOpen={deleteConfirmOpen}
          summary={deleteSummary}
          busy={isDeleting}
          error={deleteError}
          onOpenConfirm={() => onSend({ type: 'REQUEST_DELETE' })}
          onCancelConfirm={() => onSend({ type: 'CANCEL_DELETE' })}
          onSummaryChange={(nextSummary) => onSend({ type: 'SET_DELETE_SUMMARY', summary: nextSummary })}
          onConfirmDelete={() => onSend({ type: 'CONFIRM_DELETE' })}
        />
      )}
    </div>
  );
};
