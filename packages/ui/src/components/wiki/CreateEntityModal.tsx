import type { EntityPayload, EntityType } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { focusPrimaryDialogInput, useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx } from '../../lib/cx.js';
import { focusFirstInvalidControl } from '../../lib/formValidation.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import overlayStyles from '../../styles/Overlays.module.css';
import {
  CreateEntityCitationFieldset,
  CreateEntityModalFooter,
  CreateEntityPrimaryFields,
  CreateEntitySummaryField,
  CreateEntityTabBar,
} from './entityForms/CreateEntityModalSections.js';
import {
  computeAlreadyLinkedIds,
  deriveCreateModalState,
  executeCreateEntitySubmission,
  filterExistingRelativeCandidates,
  isCreateDraftDirty,
  validateCreateSubmission,
} from './entityForms/createEntityHelpers.js';
import { ENTITY_CREATE_FORM_REGISTRY, resolveCreateFormRegistry } from './entityForms/createRegistry.js';
import type {
  CreatableKind,
  CreateEntityDraft,
  PersonLineageGroup,
  PersonSex,
  RelativeCreateContext,
  RelativeModalTab,
  RelativeRelation,
} from './entityForms/fieldTypes.js';
import {
  buildUniquePersonIdentity,
  createInitialEntityDraft,
  isTextareaSubmitShortcut,
  RELATIVE_RELATION_SPECS,
} from './entityForms/fieldTypes.js';
import wikiFormStyles from './WikiForms.module.css';

export type { CreatableKind, PersonLineageGroup, PersonSex, RelativeCreateContext, RelativeRelation };
export { buildUniquePersonIdentity };

export interface CreateEntityModalProps {
  open: boolean;
  defaultKind?: EntityType;
  defaultPersonId?: string;
  relativeContext?: RelativeCreateContext;
  onClose: () => void;
  onCreated?: (entityType: EntityType, entity: EntityPayload) => void;
}

function buildCreateModalSubtitle(resolvedKind: EntityType, isPublicMode: boolean): string {
  const audience = isPublicMode ? 'public visitors and family members' : 'archive members and invite guests';
  if (resolvedKind === 'kinship_edge') {
    return `Adds a live family link immediately for all ${audience}. You can revert it anytime in Revision History.`;
  }
  return `Publishes live for all ${audience} when saved. You can update details or revert it anytime in Revision History.`;
}

const CreateEntityModalHeader: React.FC<{
  readonly modalTitle: string;
  readonly resolvedKind: EntityType;
  readonly isPublicMode: boolean;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly onCloseAttempt: () => void;
}> = ({ modalTitle, resolvedKind, isPublicMode, closeBtnRef, onCloseAttempt }) => (
  <div className={cx(wikiFormStyles, 'wiki-modal-header')}>
    <div>
      <h2>{modalTitle}</h2>
      <p className={cx(wikiFormStyles, 'wiki-drawer-subtitle')}>
        {buildCreateModalSubtitle(resolvedKind, isPublicMode)}
      </p>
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

export const CreateEntityModal: React.FC<CreateEntityModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  const resetKey = `${props.defaultKind ?? 'person'}:${props.defaultPersonId ?? ''}:${props.relativeContext?.anchorPersonId ?? ''}:${props.relativeContext?.relation ?? ''}`;
  return <CreateEntityModalContent key={resetKey} {...props} />;
};

const CreateEntityModalContent: React.FC<CreateEntityModalProps> = ({
  defaultKind = 'person',
  defaultPersonId,
  relativeContext,
  onClose,
  onCreated,
}) => {
  const { dataSource, bundle, reloadArchive } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const { entityCreateForms } = useKinloomPlugins();
  const createRegistry = useMemo(() => resolveCreateFormRegistry(entityCreateForms), [entityCreateForms]);
  const anchorRelation = relativeContext?.relation ?? null;
  const resolveSupportedKind = useCallback(
    (requested: EntityType): EntityType =>
      createRegistry.entries[requested] ? requested : (createRegistry.order[0] ?? 'person'),
    [createRegistry]
  );

  const [kind, setKind] = useState<EntityType>(() => resolveSupportedKind(defaultKind));
  const [relativeTab, setRelativeTab] = useState<RelativeModalTab>('create_new');
  const [summary, setSummary] = useState('');
  const [hasPrimarySource, setHasPrimarySource] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [summaryTouched, setSummaryTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [pendingRetryLink, setPendingRetryLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<CreateEntityDraft>(() =>
    createInitialEntityDraft(defaultPersonId, anchorRelation)
  );
  const pendingCreatedPersonRef = useRef<{ entityId: string; entity: EntityPayload } | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeHandlerRef = useRef<() => void>(onClose);
  const invalidFocusTimer = useManagedTimeout();

  const defaultLineageGroup = anchorRelation
    ? RELATIVE_RELATION_SPECS[anchorRelation].defaultLineageGroup
    : 'extended';
  const isDirty = isCreateDraftDirty(draft, defaultLineageGroup, hasPrimarySource, summary);

  const dialogRef = useDialogFocusTrap({
    open: true,
    onClose: () => closeHandlerRef.current(),
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    focusPrimaryDialogInput(dialogRef.current, closeBtnRef.current);
  }, [dialogRef]);

  const updateDraft = useCallback(
    <K extends keyof CreateEntityDraft>(key: K, value: CreateEntityDraft[K]): void => {
      setDraft((prev) => ({ ...prev, [key]: value }));
      setConfirmingDiscard(false);
      setError(null);
    },
    []
  );

  const handleCloseAttempt = useCallback((): void => {
    if (isDirty && !submitting) {
      setConfirmingDiscard(true);
      return;
    }
    setConfirmingDiscard(false);
    onClose();
  }, [isDirty, submitting, onClose]);

  useEffect(() => {
    closeHandlerRef.current = handleCloseAttempt;
  }, [handleCloseAttempt]);

  const people = useMemo(() => bundle?.people ?? [], [bundle]);
  const places = useMemo(() => bundle?.places ?? [], [bundle]);
  const alreadyLinkedIds = useMemo(
    () => computeAlreadyLinkedIds(bundle?.kinship, relativeContext),
    [bundle, relativeContext]
  );
  const filteredExistingCandidates = useMemo(
    () => filterExistingRelativeCandidates(people, relativeContext, alreadyLinkedIds, draft.existingQuery),
    [people, relativeContext, alreadyLinkedIds, draft.existingQuery]
  );

  const resolvedKind = resolveSupportedKind(kind);
  const activeCreateEntry = createRegistry.entries[resolvedKind] ?? ENTITY_CREATE_FORM_REGISTRY.person;
  const derived = deriveCreateModalState({
    draft,
    people,
    resolvedKind,
    relativeContext,
    relativeTab,
    summary,
    summaryTouched,
    submitted,
    submitting,
    pendingRetryLink,
  });

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSubmitted(true);
    setSummaryTouched(true);

    const validation = validateCreateSubmission({
      dataSource,
      derived,
      draft,
      relativeContext,
      activeCreateEntry,
      people,
      hasPrimarySource,
    });
    if (!validation.ok) {
      setError(validation.error);
      if (validation.focusInvalid) {
        invalidFocusTimer.schedule(() => {
          focusFirstInvalidControl(dialogRef.current);
        }, 0);
      }
      return;
    }

    setSubmitting(true);
    setError(null);
    let outcome: Awaited<ReturnType<typeof executeCreateEntitySubmission>>;
    try {
      outcome = await executeCreateEntitySubmission({
        dataSource,
        draft,
        people,
        hasPrimarySource,
        trimmedSummary: validation.trimmedSummary,
        relativeContext,
        relativeTab,
        activeCreateEntry,
        built: validation.built,
        pendingCreatedPerson: pendingCreatedPersonRef.current,
      });
    } finally {
      setSubmitting(false);
    }

    if (outcome.status === 'created') {
      pendingCreatedPersonRef.current = null;
      setPendingRetryLink(false);
      onboarding?.recordSignal('entity_saved');
      reloadArchive();
      onCreated?.(outcome.entityType, outcome.entity);
      onClose();
      return;
    }
    if (outcome.createdPerson) {
      pendingCreatedPersonRef.current = outcome.createdPerson;
      setPendingRetryLink(Boolean(outcome.retryLink));
      reloadArchive();
    }
    setError(outcome.error);
    if (outcome.focusInvalid) {
      invalidFocusTimer.schedule(() => {
        focusFirstInvalidControl(dialogRef.current);
      }, 0);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop')}
      aria-label={derived.modalTitle}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close create record modal"
        onClick={handleCloseAttempt}
      />
      <div className={cx(wikiFormStyles, 'wiki-modal-card')}>
        <CreateEntityModalHeader
          modalTitle={derived.modalTitle}
          resolvedKind={resolvedKind}
          isPublicMode={bundle?.meta.build_mode === 'public'}
          closeBtnRef={closeBtnRef}
          onCloseAttempt={handleCloseAttempt}
        />

        <form
          ref={formRef}
          noValidate
          className={cx(wikiFormStyles, 'wiki-edit-drawer-form')}
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          onKeyDown={(e) => {
            if (
              e.target instanceof HTMLTextAreaElement &&
              isTextareaSubmitShortcut(e.nativeEvent) &&
              !submitting
            ) {
              e.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
        >
          <div className={cx(wikiFormStyles, 'wiki-modal-body')}>
            <CreateEntityTabBar
              isRelativeMode={Boolean(relativeContext)}
              relativeTab={relativeTab}
              resolvedKind={resolvedKind}
              registryOrder={createRegistry.order}
              registryEntries={createRegistry.entries}
              onSelectRelativeTab={(next) => {
                setRelativeTab(next);
                setSubmitted(false);
                setPendingRetryLink(false);
                pendingCreatedPersonRef.current = null;
                setError(null);
              }}
              onSelectKind={(next) => {
                setKind(next);
                setSubmitted(false);
                setError(null);
              }}
            />

            <div className={cx(wikiFormStyles, 'wiki-edit-form')}>
              <CreateEntityPrimaryFields
                isPersonMode={derived.isPersonMode}
                isLinkingExisting={derived.isLinkingExisting}
                personFullName={derived.personFullName}
                selectedExistingCandidate={derived.selectedExistingCandidate}
                draft={draft}
                hasPrimarySource={hasPrimarySource}
                relativeContext={relativeContext}
                relativeTab={relativeTab}
                activeCreateEntry={activeCreateEntry}
                people={people}
                places={places}
                filteredExistingCandidates={filteredExistingCandidates}
                submitted={submitted}
                error={error}
                updateDraft={updateDraft}
              />

              <CreateEntityCitationFieldset
                hasPrimarySource={hasPrimarySource}
                submitting={submitting}
                onChangeHasPrimarySource={(value) => {
                  setHasPrimarySource(value);
                  setConfirmingDiscard(false);
                }}
              />

              <CreateEntitySummaryField
                summary={summary}
                autoDefaultSummary={derived.autoDefaultSummary}
                summarySuggestions={derived.summarySuggestions}
                showSummaryError={derived.showSummaryError}
                onChangeSummary={(nextSummary) => {
                  setSummary(nextSummary);
                  setConfirmingDiscard(false);
                  setError(null);
                }}
                onBlurSummary={() => setSummaryTouched(true)}
              />
            </div>
          </div>

          <CreateEntityModalFooter
            confirmingDiscard={confirmingDiscard}
            hasPendingCreatedPerson={pendingRetryLink}
            readinessHint={derived.readinessHint}
            submitting={submitting}
            submitLabel={derived.submitLabel}
            onKeepEditing={() => setConfirmingDiscard(false)}
            onDiscardAndClose={() => {
              setConfirmingDiscard(false);
              onClose();
            }}
            onCancel={handleCloseAttempt}
          />
        </form>
      </div>
    </dialog>
  );
};
