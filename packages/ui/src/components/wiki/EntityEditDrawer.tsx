import type { EditorCitationMode, EntityPayload, EntityType } from '@kinloom/core';
import { CHANGE_KIND_LABELS, type ChangeKind } from '@kinloom/core/changesets';
import { useMachine } from '@xstate/react';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { entityEditorMachine } from '../../machines/entityEditorMachine.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import overlayStyles from '../../styles/Overlays.module.css';
import {
  type ContinuationWindowEntry,
  evaluateContinuationMatch,
  readContinuationWindow,
  readLatestAuthorContinuation,
  recordContinuationSave,
} from './entityForms/continuationWindow.js';
import { EntityEditDrawerBody } from './entityForms/EntityEditDrawerBody.js';
import { EntityEditDrawerFooter, EntityEditDrawerHeader } from './entityForms/EntityEditDrawerSections.js';
import { getEntityEditFormEntry } from './entityForms/editRegistry.js';
import { deriveEditDrawerState, isPreparedEditNoOp } from './entityForms/entityEditDrawerHelpers.js';
import { asString, isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import {
  useEditorMachineSideEffects,
  useInitialSectionFocus,
} from './entityForms/useEntityEditDrawerEffects.js';
import wikiFormStyles from './WikiForms.module.css';

export type EntityEditDrawerSection = 'pronunciation';

export interface EntityEditDrawerProps {
  open: boolean;
  initialSection?: EntityEditDrawerSection | undefined;
  entityType: EntityType;
  entityId: string;
  revisionId: number;
  initialData: EntityPayload;
  hasPrimarySource?: boolean | undefined;
  title?: string | undefined;
  onClose: () => void;
  onSaved?: ((revisionId: number, snapshot: EntityPayload) => void) | undefined;
  onDeleted?: (() => void) | undefined;
}

function focusFirstInvalidControl(dialogEl: HTMLDialogElement | null): void {
  const firstInvalid = dialogEl?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (firstInvalid) {
    if (typeof firstInvalid.scrollIntoView === 'function') {
      firstInvalid.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    firstInvalid.focus();
  }
}

function resolvePrimaryPersonId(entityType: EntityType, entityId: string, draft: EntityPayload): string {
  if (entityType === 'person') {
    return entityId;
  }
  const linkedPerson = asString(draft['person_id']).trim();
  return linkedPerson || entityId;
}

export const EntityEditDrawer: React.FC<EntityEditDrawerProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <EntityEditDrawerContent key={`${props.entityType}:${props.entityId}`} {...props} />;
};

const EntityEditDrawerContent: React.FC<EntityEditDrawerProps> = ({
  initialSection,
  entityType,
  entityId,
  revisionId,
  initialData,
  hasPrimarySource = true,
  title,
  onClose,
  onSaved,
  onDeleted,
}) => {
  const { dataSource, bundle, session, baseUrl, reloadArchive, pronunciations, setPronunciations } =
    useArchiveData();
  const { entityEditForms } = useKinloomPlugins();
  const pronunciationFieldsetRef = useRef<HTMLFieldSetElement | null>(null);
  const pronunciationPrimaryFocusRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const doneBtnRef = useRef<HTMLButtonElement | null>(null);
  const reopenBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeHandlerRef = useRef<() => void>(onClose);
  const invalidFocusTimer = useManagedTimeout();
  const [summaryTouched, setSummaryTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [noOpNotice, setNoOpNotice] = useState<string | null>(null);
  const [selectedChangeKind, setSelectedChangeKind] = useState<ChangeKind | null>(null);
  const [continuationMode, setContinuationMode] = useState<'auto' | 'continue' | 'separate'>('auto');
  const [lastSavedChangeKind, setLastSavedChangeKind] = useState<ChangeKind>('fix');

  const authorId = session?.email ?? session?.displayName ?? 'local-author';
  const initialPrimaryPersonId = resolvePrimaryPersonId(entityType, entityId, initialData);
  const [activeContinuation, setActiveContinuation] = useState<ContinuationWindowEntry | null>(
    () => readContinuationWindow(authorId, initialPrimaryPersonId) ?? readLatestAuthorContinuation(authorId)
  );

  const [snapshot, send, actorRef] = useMachine(entityEditorMachine, {
    input: { entityType, entityId, revisionId, snapshot: initialData, hasPrimarySource, dataSource },
  });

  const initialOpenTargetRef = useRef({ entityType, entityId, revisionId, initialData, hasPrimarySource });
  useEffect(() => {
    const t = initialOpenTargetRef.current;
    send({
      type: 'OPEN_EDIT',
      entityType: t.entityType,
      entityId: t.entityId,
      revisionId: t.revisionId,
      snapshot: t.initialData,
      hasPrimarySource: t.hasPrimarySource,
    });
  }, [send]);

  const ctx = snapshot.context;
  const formEntry = getEntityEditFormEntry(entityType, entityEditForms);
  const syncingRevision = snapshot.hasTag('syncing');
  const isSaving = snapshot.matches('saving');
  const isDeleting = snapshot.matches('deleting');
  const isReverting = snapshot.matches('reverting');
  const isReverted = snapshot.matches('reverted');
  const isBusy = snapshot.hasTag('busy');
  const isSaved = snapshot.matches('saved');

  const availableSources = bundle?.sources ?? [];
  const selectedSourceId = ctx.sourceIds[0] ?? null;
  const selectedSourceLabel = selectedSourceId
    ? availableSources.find((s) => s.id === selectedSourceId)?.citation
    : undefined;

  const derived = deriveEditDrawerState({
    entityType,
    baseSnapshot: ctx.baseSnapshot,
    draft: ctx.draft,
    summary: ctx.summary,
    citationMode: ctx.citationMode,
    sourceIds: ctx.sourceIds,
    sourceLabel: selectedSourceLabel,
    entityTitle: title,
    hasPrimarySource,
    validationErrors: ctx.validationErrors,
    summaryTouched,
    submitted,
    syncingRevision,
    isSaving,
    dirty: ctx.dirty,
    noOpNotice,
  });

  const effectiveChangeKind: ChangeKind = selectedChangeKind ?? derived.suggestedChangeKind;
  const primaryPersonId = resolvePrimaryPersonId(entityType, entityId, ctx.draft);

  const saveMetaRef = useRef({
    authorId,
    primaryPersonId,
    effectiveChangeKind,
    selectedSourceId,
    continuationMode,
    activeContinuation,
    summary: ctx.summary,
    autoDefaultSummary: derived.autoDefaultSummary,
  });
  saveMetaRef.current = {
    authorId,
    primaryPersonId,
    effectiveChangeKind,
    selectedSourceId,
    continuationMode,
    activeContinuation,
    summary: ctx.summary,
    autoDefaultSummary: derived.autoDefaultSummary,
  };

  const handleSavedCallback = useCallback(
    (savedRevisionId: number, savedSnapshot: EntityPayload) => {
      const meta = saveMetaRef.current;
      const match = evaluateContinuationMatch(meta.activeContinuation, {
        primaryPersonId: meta.primaryPersonId,
        changeKind: meta.effectiveChangeKind,
        sourceKey: meta.selectedSourceId,
      });
      const resolvedMode: 'continue' | 'separate' =
        meta.continuationMode === 'separate'
          ? 'separate'
          : meta.continuationMode === 'continue'
            ? 'continue'
            : match.status === 'continue'
              ? 'continue'
              : 'separate';
      const headline = meta.summary.trim() || meta.activeContinuation?.headline || meta.autoDefaultSummary;
      const nextWindow = recordContinuationSave({
        authorId: meta.authorId,
        primaryPersonId: meta.primaryPersonId,
        changeKind: meta.effectiveChangeKind,
        sourceKey: meta.selectedSourceId,
        headline,
        mode: resolvedMode,
        previousWindow: meta.activeContinuation,
      });
      setActiveContinuation(nextWindow);
      setLastSavedChangeKind(meta.effectiveChangeKind);
      setContinuationMode('auto');
      setSelectedChangeKind(null);
      onSaved?.(savedRevisionId, savedSnapshot);
    },
    [onSaved]
  );

  const callbacksRef = useRef({
    reloadArchive,
    onSaved: handleSavedCallback,
    onDeleted,
    onClose,
  });
  useEffect(() => {
    callbacksRef.current = {
      reloadArchive,
      onSaved: handleSavedCallback,
      onDeleted,
      onClose,
    };
  }, [reloadArchive, handleSavedCallback, onDeleted, onClose]);

  const resetFormFlags = useCallback((): void => {
    setSummaryTouched(false);
    setSubmitted(false);
  }, []);

  useEditorMachineSideEffects(actorRef, send, bodyRef, callbacksRef, resetFormFlags);

  useEffect(() => {
    if (isSaved) {
      doneBtnRef.current?.focus();
    } else if (isReverted) {
      reopenBtnRef.current?.focus();
    }
  }, [isSaved, isReverted]);

  const dialogRef = useDialogFocusTrap({
    open: true,
    onClose: () => closeHandlerRef.current(),
    initialFocusRef: closeBtnRef,
  });

  useInitialSectionFocus(
    initialSection,
    syncingRevision,
    dialogRef,
    closeBtnRef,
    pronunciationFieldsetRef,
    pronunciationPrimaryFocusRef
  );

  const updateField = (key: string, value: unknown): void => {
    setNoOpNotice(null);
    send({ type: 'EDIT_FIELD', draft: { ...ctx.draft, [key]: value } });
  };

  const replaceDraft = (nextDraft: EntityPayload): void => {
    setNoOpNotice(null);
    send({ type: 'EDIT_FIELD', draft: nextDraft });
  };

  const handleCloseAttempt = (): void => {
    if (snapshot.hasTag('dirty')) {
      send({
        type: 'ENTITY_CHANGED',
        entityType,
        entityId,
        revisionId: ctx.baseRevisionId,
        snapshot: ctx.baseSnapshot,
        hasPrimarySource,
      });
      return;
    }
    send({ type: isSaved || isReverted ? 'DISMISS_SAVED' : 'CANCEL_EDIT' });
    onClose();
  };
  useEffect(() => {
    closeHandlerRef.current = handleCloseAttempt;
  });

  const handleCitationModeChange = (mode: EditorCitationMode): void => {
    send({ type: 'SET_CITATION', mode, sourceIds: mode === 'cited' ? ctx.sourceIds : [] });
  };

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const preparedDraft = formEntry.prepareSubmitDraft?.(ctx.draft);
    if (
      isPreparedEditNoOp(
        preparedDraft,
        ctx.baseSnapshot,
        derived.citationChanged,
        derived.placeCoordinateError
      )
    ) {
      send({ type: 'EDIT_FIELD', draft: preparedDraft });
      resetFormFlags();
      setNoOpNotice('No changes to save — dates already match the saved record.');
      return;
    }
    setSubmitted(true);
    setSummaryTouched(true);
    if (derived.hasValidationBlocker) {
      invalidFocusTimer.schedule(() => {
        focusFirstInvalidControl(dialogRef.current);
      }, 0);
      return;
    }
    if (preparedDraft) {
      send({ type: 'EDIT_FIELD', draft: preparedDraft });
    }
    const trimmedSummary = ctx.summary.trim();
    const match = evaluateContinuationMatch(activeContinuation, {
      primaryPersonId,
      changeKind: effectiveChangeKind,
      sourceKey: selectedSourceId,
    });
    const isContinuing =
      activeContinuation !== null &&
      ((match.status === 'continue' && continuationMode !== 'separate') ||
        (match.status === 'auto_split' && continuationMode === 'continue'));

    const fallbackSummary =
      isContinuing && activeContinuation ? activeContinuation.headline : derived.autoDefaultSummary;

    if (!trimmedSummary && fallbackSummary) {
      send({ type: 'SET_SUMMARY', summary: fallbackSummary });
    } else if (trimmedSummary && trimmedSummary !== ctx.summary) {
      send({ type: 'SET_SUMMARY', summary: trimmedSummary });
    }
    send({ type: 'SUBMIT' });
  };

  const entityDisplayName =
    asString(ctx.draft['full_name']).trim() ||
    asString(ctx.draft['name']).trim() ||
    asString(ctx.draft['title']).trim() ||
    title ||
    `${entityType}/${entityId}`;

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'drawer-backdrop wiki-edit-drawer-backdrop')}
      aria-label={`Edit ${title ?? `${entityType} ${entityId}`}`}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close edit drawer"
        onClick={handleCloseAttempt}
      />
      <aside
        className={joinClasses(
          cx(overlayStyles, 'drawer-panel'),
          cx(wikiFormStyles, 'wiki-edit-drawer-panel')
        )}
      >
        <EntityEditDrawerHeader
          title={title ?? `${entityType}/${entityId}`}
          closeBtnRef={closeBtnRef}
          onCloseAttempt={handleCloseAttempt}
        />

        <form
          ref={formRef}
          noValidate
          className={cx(wikiFormStyles, 'wiki-edit-drawer-form')}
          onKeyDown={(e) => {
            if (
              e.target instanceof HTMLTextAreaElement &&
              isTextareaSubmitShortcut(e.nativeEvent) &&
              !isBusy &&
              ctx.dirty
            ) {
              e.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
          onSubmit={handleSubmit}
        >
          <EntityEditDrawerBody
            bodyRef={bodyRef}
            entityId={entityId}
            title={title}
            formEntry={formEntry}
            draft={ctx.draft}
            summary={ctx.summary}
            changeKind={effectiveChangeKind}
            citationMode={ctx.citationMode}
            sourceIds={ctx.sourceIds}
            availableSources={availableSources}
            baseRevisionId={ctx.baseRevisionId}
            syncingRevision={syncingRevision}
            isSaving={isSaving}
            isSaved={isSaved}
            isBusy={isBusy}
            isConflict={snapshot.matches('conflict409')}
            conflict={ctx.conflict}
            isNetworkError={snapshot.matches('networkErrorRetryable')}
            networkError={ctx.networkError}
            submitted={submitted}
            derived={derived}
            activeContinuation={activeContinuation}
            primaryPersonId={primaryPersonId}
            continuationMode={continuationMode}
            pronunciations={pronunciations}
            dataSource={dataSource}
            baseUrl={baseUrl}
            pronunciationFieldsetRef={pronunciationFieldsetRef}
            pronunciationPrimaryFocusRef={pronunciationPrimaryFocusRef}
            deleteConfirmOpen={snapshot.matches('confirmingDelete') || isDeleting}
            deleteSummary={ctx.deleteSummary}
            isDeleting={isDeleting}
            deleteError={ctx.deleteError}
            updateField={updateField}
            replaceDraft={replaceDraft}
            onSetPronunciations={setPronunciations}
            onCitationModeChange={handleCitationModeChange}
            onSourceIdChange={(nextId) => {
              send({ type: 'SET_CITATION', mode: 'cited', sourceIds: nextId ? [nextId] : [] });
            }}
            onSummaryChange={(nextSummary) => send({ type: 'SET_SUMMARY', summary: nextSummary })}
            onSummaryBlur={() => setSummaryTouched(true)}
            onChangeKind={(nextKind) => setSelectedChangeKind(nextKind)}
            onContinuationModeChange={(mode) => setContinuationMode(mode)}
            onSend={send}
            onReloadArchive={reloadArchive}
            onClose={onClose}
          />

          <EntityEditDrawerFooter
            isConfirmingLeave={snapshot.matches('confirmingLeave')}
            isSaving={isSaving}
            isSaved={isSaved}
            isReverting={isReverting}
            isReverted={isReverted}
            isBusy={isBusy}
            dirty={ctx.dirty}
            saveDisabledHint={derived.saveDisabledHint}
            entityDisplayName={entityDisplayName}
            isLivingPerson={entityType === 'person' && Boolean(ctx.draft['is_living'])}
            savedChangeKindLabel={CHANGE_KIND_LABELS[lastSavedChangeKind]}
            canUndo={Boolean(dataSource.revertRevision)}
            revertError={ctx.revertError}
            doneBtnRef={doneBtnRef}
            reopenBtnRef={reopenBtnRef}
            onStayEditing={() => send({ type: 'STAY_EDITING' })}
            onConfirmLeave={() => {
              send({ type: 'CONFIRM_LEAVE' });
              onClose();
            }}
            onCancelSave={() => send({ type: 'CANCEL_SAVE' })}
            onCloseAttempt={handleCloseAttempt}
            onUndoSave={() => send({ type: 'UNDO_SAVE' })}
            onDone={() => {
              send({ type: 'DISMISS_SAVED' });
              onClose();
            }}
            onReopenAfterUndo={() => send({ type: 'REOPEN_AFTER_UNDO' })}
          />
        </form>
      </aside>
    </dialog>
  );
};
