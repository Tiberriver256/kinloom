import type { EditorCitationMode, EntityPayload, EntityType } from '@kinloom/core';
import { CHANGE_KIND_LABELS } from '@kinloom/core/changesets';
import { useMachine } from '@xstate/react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { patchEntityDraftField } from '../../machines/entityEditor/reducers.js';
import { entityEditorMachine } from '../../machines/entityEditorMachine.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import overlayStyles from '../../styles/Overlays.module.css';
import { EntityEditDrawerBody } from './entityForms/EntityEditDrawerBody.js';
import { EntityEditDrawerFooter, EntityEditDrawerHeader } from './entityForms/EntityEditDrawerSections.js';
import { getEntityEditFormEntry } from './entityForms/editRegistry.js';
import { deriveEditDrawerState, isPreparedEditNoOp } from './entityForms/entityEditDrawerHelpers.js';
import { asString, isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import { useEntityEditContinuation } from './entityForms/useEntityEditContinuation.js';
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
  const authorId = session?.email ?? session?.displayName ?? 'local-author';

  const [snapshot, send, actorRef] = useMachine(entityEditorMachine, {
    input: { entityType, entityId, revisionId, snapshot: initialData, hasPrimarySource, dataSource },
  });

  const initialOpenTargetRef = useRef({
    entityType,
    entityId,
    revisionId,
    snapshot: initialData,
    hasPrimarySource,
  });
  useEffect(() => {
    send({ type: 'OPEN_EDIT', ...initialOpenTargetRef.current });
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
  const selectedSourceLabel = useMemo(
    () => (selectedSourceId ? availableSources.find((s) => s.id === selectedSourceId)?.citation : undefined),
    [availableSources, selectedSourceId]
  );

  const derived = useMemo(
    () =>
      deriveEditDrawerState({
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
      }),
    [
      entityType,
      ctx.baseSnapshot,
      ctx.draft,
      ctx.summary,
      ctx.citationMode,
      ctx.sourceIds,
      selectedSourceLabel,
      title,
      hasPrimarySource,
      ctx.validationErrors,
      summaryTouched,
      submitted,
      syncingRevision,
      isSaving,
      ctx.dirty,
      noOpNotice,
    ]
  );

  const {
    activeContinuation,
    continuationMode,
    setContinuationMode,
    effectiveChangeKind,
    setSelectedChangeKind,
    lastSavedChangeKind,
    primaryPersonId,
    handleSavedCallback,
    resolveSubmitFallbackSummary,
  } = useEntityEditContinuation({
    authorId,
    entityType,
    entityId,
    initialData,
    draft: ctx.draft,
    suggestedChangeKind: derived.suggestedChangeKind,
    selectedSourceId,
    summary: ctx.summary,
    autoDefaultSummary: derived.autoDefaultSummary,
    onSaved,
  });

  const callbacksRef = useRef({ reloadArchive, onSaved: handleSavedCallback, onDeleted, onClose });
  useEffect(() => {
    callbacksRef.current = { reloadArchive, onSaved: handleSavedCallback, onDeleted, onClose };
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
    send({ type: 'EDIT_FIELD', draft: patchEntityDraftField(ctx.draft, key, value) });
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
  const handleCitationModeChange = (mode: EditorCitationMode): void =>
    send({ type: 'SET_CITATION', mode, sourceIds: mode === 'cited' ? ctx.sourceIds : [] });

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
      invalidFocusTimer.schedule(() => focusFirstInvalidControl(dialogRef.current), 0);
      return;
    }
    commitPreparedDrawerSubmit(preparedDraft, ctx.summary, resolveSubmitFallbackSummary(), send);
  };

  const entityDisplayName = resolveEntityDisplayName(ctx.draft, title, entityType, entityId);

  return (
    <EntityEditDrawerShell
      dialogRef={dialogRef}
      formRef={formRef}
      closeBtnRef={closeBtnRef}
      ariaLabel={`Edit ${title ?? `${entityType} ${entityId}`}`}
      headerTitle={title ?? `${entityType}/${entityId}`}
      isBusy={isBusy}
      dirty={ctx.dirty}
      onCloseAttempt={handleCloseAttempt}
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
    </EntityEditDrawerShell>
  );
};

const EntityEditDrawerShell: React.FC<{
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly formRef: React.RefObject<HTMLFormElement | null>;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly ariaLabel: string;
  readonly headerTitle: string;
  readonly isBusy: boolean;
  readonly dirty: boolean;
  readonly onCloseAttempt: () => void;
  readonly onSubmit: (e: React.FormEvent) => void;
  readonly children: React.ReactNode;
}> = ({
  dialogRef,
  formRef,
  closeBtnRef,
  ariaLabel,
  headerTitle,
  isBusy,
  dirty,
  onCloseAttempt,
  onSubmit,
  children,
}) => (
  <dialog
    ref={dialogRef}
    open
    aria-modal="true"
    className={cx(overlayStyles, 'drawer-backdrop wiki-edit-drawer-backdrop')}
    aria-label={ariaLabel}
  >
    <button
      type="button"
      tabIndex={-1}
      className={cx(overlayStyles, 'lightbox-backdrop-close')}
      aria-label="Close edit drawer"
      onClick={onCloseAttempt}
    />
    <aside
      className={joinClasses(cx(overlayStyles, 'drawer-panel'), cx(wikiFormStyles, 'wiki-edit-drawer-panel'))}
    >
      <EntityEditDrawerHeader title={headerTitle} closeBtnRef={closeBtnRef} onCloseAttempt={onCloseAttempt} />
      <form
        ref={formRef}
        noValidate
        className={cx(wikiFormStyles, 'wiki-edit-drawer-form')}
        onKeyDown={(e) => {
          if (
            e.target instanceof HTMLTextAreaElement &&
            isTextareaSubmitShortcut(e.nativeEvent) &&
            !isBusy &&
            dirty
          ) {
            e.preventDefault();
            formRef.current?.requestSubmit();
          }
        }}
        onSubmit={onSubmit}
      >
        {children}
      </form>
    </aside>
  </dialog>
);

function resolveEntityDisplayName(
  draft: EntityPayload,
  title: string | undefined,
  entityType: EntityType,
  entityId: string
): string {
  return (
    asString(draft['full_name']).trim() ||
    asString(draft['name']).trim() ||
    asString(draft['title']).trim() ||
    title ||
    `${entityType}/${entityId}`
  );
}

function commitPreparedDrawerSubmit(
  preparedDraft: EntityPayload | null | undefined,
  currentSummary: string,
  fallbackSummary: string,
  send: (
    event:
      | { type: 'EDIT_FIELD'; draft: EntityPayload }
      | { type: 'SET_SUMMARY'; summary: string }
      | { type: 'SUBMIT' }
  ) => void
): void {
  if (preparedDraft) {
    send({ type: 'EDIT_FIELD', draft: preparedDraft });
  }
  const nextSummary = currentSummary.trim() || fallbackSummary;
  if (nextSummary && nextSummary !== currentSummary) {
    send({ type: 'SET_SUMMARY', summary: nextSummary });
  }
  send({ type: 'SUBMIT' });
}
