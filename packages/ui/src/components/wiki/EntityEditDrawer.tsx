import type { EditorCitationMode, EntityPayload, EntityType } from '@kinloom/core';
import { isEditSummaryValid } from '@kinloom/core';
import { useMachine } from '@xstate/react';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { focusPrimaryDialogInput, useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { entityEditorMachine } from '../../machines/entityEditorMachine.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import overlayStyles from '../../styles/Overlays.module.css';
import { EntityDangerZone, EntityDrawerStatusBanners } from './entityForms/EntityDrawerChrome.js';
import { checkPlaceDraftCoordinates, getEntityEditFormEntry } from './entityForms/editRegistry.js';
import { asString, asStringArray, isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import { PersonLivePreviewCard } from './entityForms/PersonLivePreviewCard.js';
import {
  checkVitalDateChronology,
  hasInvalidVitalDate,
  suggestPersonEditSummary,
} from './entityForms/personFormAssist.js';
import { PronunciationEditorSection, readDraftPronunciation } from './PronunciationEditorSection.js';
import { CitationBadge } from './WikiBadges.js';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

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
  const { dataSource, bundle, baseUrl, reloadArchive, pronunciations, setPronunciations } = useArchiveData();
  const { entityEditForms } = useKinloomPlugins();
  const summaryHintId = useId();
  const summaryErrorId = useId();
  const pronunciationFieldsetRef = useRef<HTMLFieldSetElement | null>(null);
  const pronunciationPrimaryFocusRef = useRef<HTMLElement | null>(null);
  const hasScrolledInitialSectionRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [summaryTouched, setSummaryTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [noOpNotice, setNoOpNotice] = useState<string | null>(null);

  const [snapshot, send, actorRef] = useMachine(entityEditorMachine, {
    input: {
      entityType,
      entityId,
      revisionId,
      snapshot: initialData,
      hasPrimarySource,
      dataSource,
    },
  });

  const initialOpenTargetRef = useRef({
    entityType,
    entityId,
    revisionId,
    initialData,
    hasPrimarySource,
  });

  useEffect(() => {
    const target = initialOpenTargetRef.current;
    send({
      type: 'OPEN_EDIT',
      entityType: target.entityType,
      entityId: target.entityId,
      revisionId: target.revisionId,
      snapshot: target.initialData,
      hasPrimarySource: target.hasPrimarySource,
    });
  }, [send]);

  const callbacksRef = useRef({ reloadArchive, onSaved, onDeleted, onClose });
  useEffect(() => {
    callbacksRef.current = { reloadArchive, onSaved, onDeleted, onClose };
  }, [reloadArchive, onSaved, onDeleted, onClose]);

  useEffect(() => {
    let prevSaved = false;
    let prevErrorBanner = false;
    let prevDeleted = false;
    const subscription = actorRef.subscribe((state) => {
      const nowSaved = state.matches('saved');
      const nowErrorBanner = state.matches('conflict409') || state.matches('networkErrorRetryable');
      const nowDeleted = state.matches('deleted');

      if (nowSaved && !prevSaved) {
        setSummaryTouched(false);
        setSubmitted(false);
        if (bodyRef.current) {
          bodyRef.current.scrollTop = 0;
        }
        callbacksRef.current.reloadArchive();
        callbacksRef.current.onSaved?.(state.context.baseRevisionId, state.context.baseSnapshot);
      } else if (nowErrorBanner && !prevErrorBanner) {
        if (bodyRef.current) {
          bodyRef.current.scrollTop = 0;
        }
      }

      if (nowDeleted && !prevDeleted) {
        callbacksRef.current.reloadArchive();
        send({ type: 'DISMISS_DELETED' });
        callbacksRef.current.onDeleted?.();
        callbacksRef.current.onClose();
      }

      prevSaved = nowSaved;
      prevErrorBanner = nowErrorBanner;
      prevDeleted = nowDeleted;
    });
    return (): void => {
      subscription.unsubscribe();
    };
  }, [actorRef, send]);

  const syncingRevision = snapshot.hasTag('syncing');

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeHandlerRef = useRef<() => void>(onClose);
  const dialogRef = useDialogFocusTrap({
    open: true,
    onClose: () => {
      closeHandlerRef.current();
    },
    initialFocusRef: closeBtnRef,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus pronunciation section once revision sync finishes
  useEffect(() => {
    if (initialSection !== 'pronunciation') {
      return undefined;
    }
    const scrollAndFocus = (): void => {
      const fieldset = pronunciationFieldsetRef.current;
      if (fieldset && !hasScrolledInitialSectionRef.current) {
        hasScrolledInitialSectionRef.current = true;
        if (typeof fieldset.scrollIntoView === 'function') {
          fieldset.scrollIntoView({ block: 'start', behavior: 'auto' });
        }
      }
      const focusTarget = pronunciationPrimaryFocusRef.current;
      if (focusTarget && !focusTarget.hasAttribute('disabled')) {
        focusTarget.focus({ preventScroll: true });
      }
    };
    const timer = window.setTimeout(scrollAndFocus, 20);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [initialSection, syncingRevision]);

  // Focus the primary field immediately on desktop once synced, without stealing user focus
  useEffect(() => {
    if (initialSection === 'pronunciation' || syncingRevision) {
      return;
    }
    focusPrimaryDialogInput(dialogRef.current, closeBtnRef.current);
  }, [initialSection, syncingRevision, dialogRef]);

  const focusFirstInvalidField = useCallback((): void => {
    window.setTimeout(() => {
      const firstInvalid = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (firstInvalid) {
        if (typeof firstInvalid.scrollIntoView === 'function') {
          firstInvalid.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
        firstInvalid.focus();
      }
    }, 0);
  }, [dialogRef]);

  const {
    baseSnapshot,
    draft,
    summary,
    citationMode,
    sourceIds,
    conflict,
    validationErrors,
    networkError,
    deleteSummary,
    deleteError,
  } = snapshot.context;
  const formEntry = getEntityEditFormEntry(entityType, entityEditForms);
  const EntityFields = formEntry.Fields;
  const isSaving = snapshot.matches('saving');
  const isDeleting = snapshot.matches('deleting');
  const deleteConfirmOpen = snapshot.matches('confirmingDelete') || isDeleting;
  const isBusy = snapshot.hasTag('busy');
  const isConflict = snapshot.matches('conflict409');
  const isSaved = snapshot.matches('saved');
  const isConfirmingLeave = snapshot.matches('confirmingLeave');
  const isNetworkError = snapshot.matches('networkErrorRetryable');
  const isPerson = entityType === 'person';
  const isPlace = entityType === 'place';
  const missingPersonName =
    isPerson &&
    !asString(draft['full_name']).trim() &&
    !asString(draft['given_name']).trim() &&
    !asString(draft['surname']).trim();
  const initialCitationMode: EditorCitationMode = hasPrimarySource ? 'cited' : 'familyMemory';
  const citationChanged = citationMode !== initialCitationMode || sourceIds.length > 0;
  const personChanges = isPerson ? suggestPersonEditSummary(baseSnapshot, draft, { citationChanged }) : null;
  const autoDefaultSummary = isPerson ? (personChanges?.suggestedSummary ?? '') : '';
  const summaryValid =
    summary.trim().length > 0 ? isEditSummaryValid(summary) : isEditSummaryValid(autoDefaultSummary);
  const showSummaryError = (summaryTouched || submitted) && !summaryValid;
  const personChronologyError = isPerson
    ? checkVitalDateChronology(
        asString(draft['birth_edtf']),
        asString(draft['death_edtf']),
        Boolean(draft['is_living'])
      )
    : null;
  const personDateInvalid = isPerson
    ? hasInvalidVitalDate(
        asString(draft['birth_edtf']),
        asString(draft['death_edtf']),
        Boolean(draft['is_living'])
      )
    : false;
  const placeCoordinateError = isPlace ? checkPlaceDraftCoordinates(draft) : null;
  const clientValidationErrors: string[] = [];
  if (submitted) {
    if (missingPersonName) {
      clientValidationErrors.push('Enter a name before saving.');
    }
    if (personChronologyError) {
      clientValidationErrors.push(personChronologyError);
    } else if (personDateInvalid) {
      clientValidationErrors.push('Check the date format (e.g. 1850, June 14, 1850, or about 1850).');
    }
    if (placeCoordinateError) {
      clientValidationErrors.push(placeCoordinateError);
    }
    if (!summaryValid) {
      clientValidationErrors.push(
        'Please write a short note about what you changed (at least 3 characters).'
      );
    }
  }
  const combinedValidationErrors =
    clientValidationErrors.length > 0 ? [...clientValidationErrors, ...validationErrors] : validationErrors;

  const saveDisabledHint = syncingRevision
    ? 'Loading latest revision…'
    : !isSaving && !snapshot.context.dirty
      ? (noOpNotice ?? 'Change any field to save.')
      : !isSaving && missingPersonName
        ? 'Enter a name before saving.'
        : !isSaving && placeCoordinateError
          ? placeCoordinateError
          : !isSaving && personChronologyError
            ? 'Check the birth and death date order before saving.'
            : !isSaving && personDateInvalid
              ? 'Finish entering a valid date (e.g. 1850 or June 14, 1850).'
              : !isSaving && !summaryValid
                ? 'Add a short edit note (3+ characters) to save.'
                : !isSaving
                  ? personChanges && personChanges.changedCount > 0
                    ? `✓ ${personChanges.changedCount} ${personChanges.changedCount === 1 ? 'change' : 'changes'} ready to save`
                    : '✓ Ready to save'
                  : null;

  const updateField = (key: string, value: unknown): void => {
    setNoOpNotice(null);
    send({
      type: 'EDIT_FIELD',
      draft: {
        ...draft,
        [key]: value,
      },
    });
  };

  const replaceDraft = (nextDraft: EntityPayload): void => {
    setNoOpNotice(null);
    send({ type: 'EDIT_FIELD', draft: nextDraft });
  };

  const draftPronunciation = readDraftPronunciation(draft?.['pronunciation']);
  const pronunciationEntityType = formEntry.pronunciationEntityType;
  const canEditPronunciation = Boolean(pronunciationEntityType && formEntry.supportsPronunciation?.(draft));
  const pronunciationPreviewLabel =
    formEntry.getPronunciationPreviewLabel?.(draft, title, entityId) ?? title ?? entityId;

  const handleCloseAttempt = (): void => {
    if (snapshot.hasTag('dirty')) {
      send({
        type: 'ENTITY_CHANGED',
        entityType,
        entityId,
        revisionId: snapshot.context.baseRevisionId,
        snapshot: snapshot.context.baseSnapshot,
        hasPrimarySource,
      });
      return;
    }
    if (isSaved) {
      send({ type: 'DISMISS_SAVED' });
    } else {
      send({ type: 'CANCEL_EDIT' });
    }
    onClose();
  };
  useEffect(() => {
    closeHandlerRef.current = handleCloseAttempt;
  });

  const availableSources = bundle?.sources ?? [];

  const handleCitationModeChange = (mode: EditorCitationMode): void => {
    send({
      type: 'SET_CITATION',
      mode,
      sourceIds: mode === 'cited' ? sourceIds : [],
    });
  };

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
        <div className={cx(overlayStyles, 'drawer-top')}>
          <div>
            <h2 className={'drawer-title'}>Edit {title ?? `${entityType}/${entityId}`}</h2>
            <div className={cx(wikiFormStyles, 'wiki-drawer-subtitle')}>
              Saved to family history — you can undo this anytime.
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(wikiFormStyles, 'wiki-btn-ghost')}
            onClick={handleCloseAttempt}
          >
            Close
          </button>
        </div>

        <form
          ref={formRef}
          noValidate
          className={cx(wikiFormStyles, 'wiki-edit-drawer-form')}
          onKeyDown={(e) => {
            if (
              e.target instanceof HTMLTextAreaElement &&
              isTextareaSubmitShortcut(e.nativeEvent) &&
              !isBusy &&
              snapshot.context.dirty
            ) {
              e.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const preparedDraft = formEntry.prepareSubmitDraft?.(draft);
            if (
              preparedDraft &&
              !citationChanged &&
              !placeCoordinateError &&
              JSON.stringify(preparedDraft) === JSON.stringify(baseSnapshot)
            ) {
              send({ type: 'EDIT_FIELD', draft: preparedDraft });
              setSubmitted(false);
              setSummaryTouched(false);
              setNoOpNotice('No changes to save — dates already match the saved record.');
              return;
            }
            setSubmitted(true);
            setSummaryTouched(true);
            if (
              missingPersonName ||
              personDateInvalid ||
              personChronologyError ||
              placeCoordinateError ||
              !summaryValid
            ) {
              focusFirstInvalidField();
              return;
            }
            if (preparedDraft) {
              send({ type: 'EDIT_FIELD', draft: preparedDraft });
            }
            const trimmedSummary = summary.trim();
            if (!trimmedSummary && autoDefaultSummary) {
              send({ type: 'SET_SUMMARY', summary: autoDefaultSummary });
            } else if (trimmedSummary && trimmedSummary !== summary) {
              send({ type: 'SET_SUMMARY', summary: trimmedSummary });
            }
            send({ type: 'SUBMIT' });
          }}
        >
          <div ref={bodyRef} className={cx(wikiFormStyles, 'wiki-edit-drawer-body')}>
            <EntityDrawerStatusBanners
              syncingRevision={syncingRevision}
              isSaving={isSaving}
              isConfirmingLeave={false}
              isSaved={isSaved}
              baseRevisionId={snapshot.context.baseRevisionId}
              isConflict={isConflict}
              conflict={conflict}
              draft={draft}
              isNetworkError={isNetworkError}
              networkError={networkError}
              validationErrors={combinedValidationErrors}
              onStayEditing={() => {
                send({ type: 'STAY_EDITING' });
              }}
              onConfirmLeave={() => {
                send({ type: 'CONFIRM_LEAVE' });
                onClose();
              }}
              onEditAgain={() => {
                send({ type: 'START_EDIT' });
              }}
              onDismissSaved={() => {
                send({ type: 'DISMISS_SAVED' });
                onClose();
              }}
              onAcceptServer={() => {
                send({ type: 'ACCEPT_SERVER' });
                reloadArchive();
                onClose();
              }}
              onRebaseAndRetry={() => {
                send({ type: 'REBASE_AND_RETRY' });
              }}
              onRebaseToEdit={() => {
                send({ type: 'REBASE_TO_EDIT' });
              }}
              onDiscardDraft={() => {
                send({ type: 'DISCARD_DRAFT' });
                onClose();
              }}
              onRetrySave={() => {
                send({ type: 'RETRY_SAVE' });
              }}
              onReturnToEdit={() => {
                send({ type: 'RETURN_TO_EDIT' });
              }}
            />

            {isPerson && (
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
                  draftPronunciation={draftPronunciation}
                  pronunciations={pronunciations}
                  dataSource={dataSource}
                  baseUrl={baseUrl}
                  isBusy={isBusy}
                  fieldsetRef={pronunciationFieldsetRef}
                  primaryFocusRef={pronunciationPrimaryFocusRef}
                  onUpdatePronunciation={(next) => {
                    updateField('pronunciation', next);
                  }}
                  onSetPronunciations={setPronunciations}
                />
              )}

              <fieldset className={cx(wikiFormStyles, 'wiki-citation-fieldset')}>
                <legend className={cx(wikiFormStyles, 'wiki-field-label')}>Source Verification</legend>
                <div className={cx(wikiFormStyles, 'wiki-citation-options')}>
                  <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
                    <input
                      type="radio"
                      name={`citation-mode-${entityId}`}
                      checked={citationMode === 'cited'}
                      onChange={() => {
                        handleCitationModeChange('cited');
                      }}
                      disabled={isBusy}
                    />
                    <CitationBadge hasPrimarySource />
                    <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
                      Backed by an original or derivative archival source
                    </span>
                  </label>

                  <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
                    <input
                      type="radio"
                      name={`citation-mode-${entityId}`}
                      checked={citationMode === 'familyMemory'}
                      onChange={() => {
                        handleCitationModeChange('familyMemory');
                      }}
                      disabled={isBusy}
                    />
                    <CitationBadge hasPrimarySource={false} />
                    <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
                      Oral recollection or family note (labeled as Family memory until you cite an archival
                      source)
                    </span>
                  </label>
                </div>

                {citationMode === 'cited' && availableSources.length > 0 && (
                  <label className={cx(wikiFormStyles, 'wiki-field wiki-citation-source-field')}>
                    <span className={cx(wikiFormStyles, 'wiki-field-label')}>
                      Link archival source (optional)
                    </span>
                    <select
                      className={cx(wikiFormStyles, 'wiki-input')}
                      value={sourceIds[0] ?? ''}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        send({
                          type: 'SET_CITATION',
                          mode: 'cited',
                          sourceIds: nextId ? [nextId] : [],
                        });
                      }}
                      disabled={isBusy}
                    >
                      <option value="">Select archived source…</option>
                      {availableSources.map((src) => (
                        <option key={src.id} value={src.id}>
                          {src.citation}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </fieldset>

              <div className={cx(wikiFormStyles, 'wiki-field')}>
                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>
                    {autoDefaultSummary ? 'What did you change? (optional)' : 'What did you change?'}
                  </span>
                  <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
                    {autoDefaultSummary
                      ? `Auto-filled on save as “${autoDefaultSummary}” if left blank.`
                      : 'For example, corrected birth year from 1880 census or family Bible.'}
                  </span>
                  <input
                    type="text"
                    className={cx(wikiFormStyles, 'wiki-input')}
                    required
                    minLength={3}
                    enterKeyHint="done"
                    aria-invalid={showSummaryError ? 'true' : undefined}
                    aria-describedby={[summaryHintId, showSummaryError ? summaryErrorId : null]
                      .filter(Boolean)
                      .join(' ')}
                    value={summary}
                    onChange={(e) => {
                      send({ type: 'SET_SUMMARY', summary: e.target.value });
                    }}
                    onBlur={() => {
                      setSummaryTouched(true);
                    }}
                    disabled={isBusy}
                  />
                  {showSummaryError && (
                    <span id={summaryErrorId} className={cx(wikiFormStyles, 'wiki-field-error')} role="alert">
                      {personChanges?.suggestedSummary
                        ? 'Please write a short note (at least 3 characters) or pick a suggestion below.'
                        : 'Please write a short note (at least 3 characters).'}
                    </span>
                  )}
                </label>
                {personChanges?.suggestedSummary && (
                  <div
                    className={cx(wikiFormStyles, 'wiki-summary-chips')}
                    role="group"
                    aria-label="Suggested edit note"
                  >
                    {(() => {
                      const applied = summary.trim() === personChanges.suggestedSummary;
                      return (
                        <button
                          type="button"
                          aria-pressed={applied}
                          className={cx(wikiFormStyles, `wiki-summary-chip${applied ? ' is-selected' : ''}`)}
                          disabled={isBusy}
                          onClick={() => {
                            send({ type: 'SET_SUMMARY', summary: personChanges.suggestedSummary });
                          }}
                        >
                          {applied
                            ? `✓ Using “${personChanges.suggestedSummary}”`
                            : `Use: “${personChanges.suggestedSummary}”`}
                        </button>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>

            {dataSource.deleteEntity && (
              <EntityDangerZone
                confirmOpen={deleteConfirmOpen}
                summary={deleteSummary}
                busy={isDeleting}
                error={deleteError}
                onOpenConfirm={() => {
                  send({ type: 'REQUEST_DELETE' });
                }}
                onCancelConfirm={() => {
                  send({ type: 'CANCEL_DELETE' });
                }}
                onSummaryChange={(nextSummary) => {
                  send({ type: 'SET_DELETE_SUMMARY', summary: nextSummary });
                }}
                onConfirmDelete={() => {
                  send({ type: 'CONFIRM_DELETE' });
                }}
              />
            )}
          </div>

          <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
            {isConfirmingLeave ? (
              <>
                <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint is-warning')} role="alert">
                  Unsaved changes — discard your edits?
                </span>
                <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
                  <button
                    type="button"
                    className={cx(wikiFormStyles, 'wiki-btn-ghost')}
                    onClick={() => {
                      send({ type: 'STAY_EDITING' });
                    }}
                  >
                    Keep Editing
                  </button>
                  <button
                    type="button"
                    className={cx(wikiFormStyles, 'wiki-danger-btn')}
                    onClick={() => {
                      send({ type: 'CONFIRM_LEAVE' });
                      onClose();
                    }}
                  >
                    Discard &amp; Close
                  </button>
                </div>
              </>
            ) : (
              <>
                {saveDisabledHint && (
                  <span
                    role="status"
                    aria-live="polite"
                    className={cx(
                      wikiFormStyles,
                      `wiki-drawer-footer-hint${saveDisabledHint.startsWith('✓') ? ' is-ready' : ''}`
                    )}
                  >
                    {saveDisabledHint}
                  </span>
                )}
                <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
                  {isSaving ? (
                    <button
                      type="button"
                      className={cx(wikiFormStyles, 'wiki-btn-ghost')}
                      onClick={() => {
                        send({ type: 'CANCEL_SAVE' });
                      }}
                    >
                      Cancel Save
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={cx(wikiFormStyles, 'wiki-btn-ghost')}
                      onClick={handleCloseAttempt}
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="submit"
                    className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                    disabled={isBusy || !snapshot.context.dirty}
                  >
                    {isSaving ? 'Saving…' : 'Save Changes'}
                  </button>
                </div>
              </>
            )}
          </div>
        </form>
      </aside>
    </dialog>
  );
};
