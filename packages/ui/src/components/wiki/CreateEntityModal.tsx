import type { EntityPayload, EntityType } from '@kinloom/core';
import { deriveKinshipEdgeId, isEditSummaryValid } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { handleTablistKeyDown } from '../../hooks/keyboardNav.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import {
  buildPersonCreatePayload,
  ENTITY_CREATE_FORM_REGISTRY,
  LinkExistingRelativeFields,
  PersonCreateFields,
  resolveCreateFormRegistry,
} from './entityForms/createRegistry.js';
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
  parseDecimalCoordinate,
  RELATIVE_RELATION_SPECS,
} from './entityForms/fieldTypes.js';
import { PersonLivePreviewCard } from './entityForms/PersonLivePreviewCard.js';
import {
  buildPersonCreateSummarySuggestions,
  checkVitalDateChronology,
  hasInvalidVitalDate,
} from './entityForms/personFormAssist.js';
import { CitationBadge } from './WikiBadges.js';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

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

export const CreateEntityModal: React.FC<CreateEntityModalProps> = ({
  open,
  defaultKind = 'person',
  defaultPersonId,
  relativeContext,
  onClose,
  onCreated,
}) => {
  const { dataSource, bundle, reloadArchive } = useArchiveData();
  const { entityCreateForms } = useKinloomPlugins();
  const createRegistry = useMemo(() => resolveCreateFormRegistry(entityCreateForms), [entityCreateForms]);
  const anchorId = relativeContext?.anchorPersonId ?? null;
  const anchorRelation = relativeContext?.relation ?? null;
  const citationGroupName = useId();
  const summaryHintId = useId();
  const summaryErrorId = useId();

  const resolveSupportedKind = useCallback(
    (requested: EntityType): EntityType => {
      if (createRegistry.entries[requested]) {
        return requested;
      }
      return createRegistry.order[0] ?? 'person';
    },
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

  const defaultLineageGroup = anchorRelation
    ? RELATIVE_RELATION_SPECS[anchorRelation].defaultLineageGroup
    : 'extended';

  const isDirty = Boolean(
    draft.givenName.trim() ||
      draft.surname.trim() ||
      draft.birthEdtf.trim() ||
      draft.deathEdtf.trim() ||
      draft.isLiving ||
      draft.sex !== 'U' ||
      draft.lineageGroup !== defaultLineageGroup ||
      hasPrimarySource ||
      draft.eventTitle.trim() ||
      draft.eventDate.trim() ||
      draft.eventSummary.trim() ||
      draft.placeName.trim() ||
      draft.placeFullName.trim() ||
      draft.placeLat !== '39.8283' ||
      draft.placeLng !== '-98.5795' ||
      draft.toPersonId ||
      draft.existingPersonId ||
      summary.trim()
  );

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeHandlerRef = useRef<() => void>(onClose);
  const dialogRef = useDialogFocusTrap({
    open,
    onClose: () => {
      closeHandlerRef.current();
    },
    initialFocusRef: closeBtnRef,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-initialize form defaults when anchor entity changes
  useEffect(() => {
    if (!open) {
      pendingCreatedPersonRef.current = null;
      return;
    }
    setKind(resolveSupportedKind(defaultKind));
    setRelativeTab('create_new');
    setSummary('');
    setHasPrimarySource(false);
    setConfirmingDiscard(false);
    setSummaryTouched(false);
    setSubmitted(false);
    setPendingRetryLink(false);
    pendingCreatedPersonRef.current = null;
    setError(null);
    setDraft(createInitialEntityDraft(defaultPersonId, anchorRelation));
    const isCoarsePointer =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (isCoarsePointer) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const firstInput = dialogRef.current?.querySelector<HTMLElement>('[data-autofocus-primary="true"]');
      firstInput?.focus();
    }, 50);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, defaultKind, defaultPersonId, anchorId, anchorRelation, resolveSupportedKind, dialogRef]);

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
  closeHandlerRef.current = handleCloseAttempt;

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

  const people = useMemo(() => bundle?.people ?? [], [bundle]);
  const places = useMemo(() => bundle?.places ?? [], [bundle]);

  const alreadyLinkedIds = useMemo(() => {
    if (!relativeContext || !bundle?.kinship) {
      return new Set<string>();
    }
    const linked = new Set<string>();
    for (const edge of bundle.kinship) {
      if (
        relativeContext.relation === 'parent' &&
        edge.relation === 'parent' &&
        edge.to === relativeContext.anchorPersonId
      ) {
        linked.add(edge.from);
      } else if (
        relativeContext.relation === 'child' &&
        edge.relation === 'parent' &&
        edge.from === relativeContext.anchorPersonId
      ) {
        linked.add(edge.to);
      } else if (relativeContext.relation === 'spouse' && edge.relation === 'spouse') {
        if (edge.from === relativeContext.anchorPersonId) linked.add(edge.to);
        if (edge.to === relativeContext.anchorPersonId) linked.add(edge.from);
      }
    }
    return linked;
  }, [bundle, relativeContext]);

  const filteredExistingCandidates = useMemo(() => {
    if (!relativeContext) {
      return [];
    }
    const q = draft.existingQuery.trim().toLowerCase();
    return people
      .filter((p) => p.id !== relativeContext.anchorPersonId && !alreadyLinkedIds.has(p.id))
      .filter((p) => {
        if (!q) {
          return true;
        }
        const matchFull = p.full_name.toLowerCase().includes(q);
        const matchAlt = (p.alt_names || []).some((alt) => alt.toLowerCase().includes(q));
        return matchFull || matchAlt;
      })
      .toSorted((a, b) => a.full_name.localeCompare(b.full_name));
  }, [people, relativeContext, alreadyLinkedIds, draft.existingQuery]);

  if (!open) {
    return null;
  }

  const relativeSpec = relativeContext ? RELATIVE_RELATION_SPECS[relativeContext.relation] : null;
  const resolvedKind = resolveSupportedKind(kind);
  const activeCreateEntry = createRegistry.entries[resolvedKind] ?? ENTITY_CREATE_FORM_REGISTRY.person;
  const ActiveFields = activeCreateEntry.Fields;
  const isPersonMode = Boolean(relativeContext) || resolvedKind === 'person';
  const isLinkingExisting = Boolean(relativeContext && relativeTab === 'link_existing');
  const isCreatingPerson = isPersonMode && !isLinkingExisting;
  const personFullName = `${draft.givenName.trim()} ${draft.surname.trim()}`.trim();
  const selectedExistingCandidate = isLinkingExisting
    ? people.find((p) => p.id === draft.existingPersonId)
    : undefined;
  const summarySuggestions = isPersonMode
    ? buildPersonCreateSummarySuggestions(
        isLinkingExisting ? (selectedExistingCandidate?.full_name ?? '') : personFullName,
        relativeContext,
        isLinkingExisting ? 'link' : 'create'
      )
    : [];
  const autoDefaultSummary = isPersonMode ? (summarySuggestions[0] ?? '') : '';
  const effectiveSummary = summary.trim() ? summary.trim() : autoDefaultSummary;
  const summaryValid =
    summary.trim().length > 0 ? isEditSummaryValid(summary) : isEditSummaryValid(autoDefaultSummary);
  const showSummaryError = (summaryTouched || submitted) && !summaryValid;
  const personChronologyError = isCreatingPerson
    ? checkVitalDateChronology(draft.birthEdtf, draft.deathEdtf, draft.isLiving)
    : null;
  const personDateInvalid = isCreatingPerson
    ? hasInvalidVitalDate(draft.birthEdtf, draft.deathEdtf, draft.isLiving)
    : false;
  const placeLatCheck =
    !isPersonMode && resolvedKind === 'place' ? parseDecimalCoordinate(draft.placeLat, 'lat') : null;
  const placeLngCheck =
    !isPersonMode && resolvedKind === 'place' ? parseDecimalCoordinate(draft.placeLng, 'lng') : null;
  const placeCoordinateError =
    placeLatCheck && !placeLatCheck.ok
      ? placeLatCheck.error
      : placeLngCheck && !placeLngCheck.ok
        ? placeLngCheck.error
        : null;
  const placeCoordInvalid = Boolean(placeCoordinateError);
  const missingNonPersonTarget = !isPersonMode
    ? resolvedKind === 'event'
      ? !draft.eventTitle.trim()
      : resolvedKind === 'place'
        ? !draft.placeName.trim()
        : resolvedKind === 'kinship_edge'
          ? !draft.fromPersonId || !draft.toPersonId || draft.fromPersonId === draft.toPersonId
          : false
    : false;

  const readinessHint = submitting
    ? 'Saving to archive…'
    : pendingRetryLink
      ? 'Person saved — click Retry Link to finish connecting.'
      : isCreatingPerson && !personFullName
        ? 'Enter a given name or surname to continue.'
        : isLinkingExisting && !draft.existingPersonId
          ? 'Choose an existing person to link.'
          : missingNonPersonTarget
            ? resolvedKind === 'event'
              ? 'Enter an event title to continue.'
              : resolvedKind === 'place'
                ? 'Enter a place name to continue.'
                : 'Choose two distinct people to link.'
            : placeCoordInvalid
              ? 'Enter valid decimal coordinates (−90 to 90 lat, −180 to 180 lng).'
              : personChronologyError
                ? 'Check the birth and death date order before saving.'
                : personDateInvalid
                  ? 'Finish entering a valid date (e.g. 1845 or June 14, 1845).'
                  : !summaryValid
                    ? 'Pick a quick note or write 3+ characters to save.'
                    : '✓ Ready to save';

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSubmitted(true);
    setSummaryTouched(true);

    if (!dataSource.createEntity) {
      setError('This archive is in read-only mode.');
      return;
    }

    if (isCreatingPerson && !personFullName) {
      setError('Enter at least a given name or surname.');
      focusFirstInvalidField();
      return;
    }
    if (
      isLinkingExisting &&
      (!draft.existingPersonId || draft.existingPersonId === relativeContext?.anchorPersonId)
    ) {
      setError('Choose an existing person to link.');
      focusFirstInvalidField();
      return;
    }
    if (personChronologyError) {
      setError(personChronologyError);
      focusFirstInvalidField();
      return;
    }
    if (personDateInvalid) {
      setError('Please check the date format (e.g. 1845, June 14, 1845, or about 1842).');
      focusFirstInvalidField();
      return;
    }
    if (placeCoordinateError && draft.placeName.trim()) {
      setError(placeCoordinateError);
      focusFirstInvalidField();
      return;
    }

    const built =
      relativeContext && relativeSpec
        ? null
        : activeCreateEntry.validateAndBuild(draft, { people, hasPrimarySource });
    if (built && !built.ok) {
      setError(built.error);
      focusFirstInvalidField();
      return;
    }

    if (!summaryValid || !isEditSummaryValid(effectiveSummary)) {
      setError('Please add a short note about this addition (at least 3 characters).');
      focusFirstInvalidField();
      return;
    }

    const trimmedSummary = effectiveSummary.trim();

    if (relativeContext && relativeSpec) {
      if (relativeTab === 'link_existing') {
        const edge = relativeSpec.buildEdge(relativeContext.anchorPersonId, draft.existingPersonId);
        const edgeId = deriveKinshipEdgeId(edge);
        setSubmitting(true);
        setError(null);
        try {
          const edgeRes = await dataSource.createEntity('kinship_edge', {
            entity_id: edgeId,
            data: edge,
            summary: trimmedSummary,
            has_primary_source: hasPrimarySource,
          });
          reloadArchive();
          onCreated?.('kinship_edge', edgeRes.entity);
          onClose();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setSubmitting(false);
        }
        return;
      }

      setSubmitting(true);
      setError(null);
      try {
        let createdPerson = pendingCreatedPersonRef.current;
        if (!createdPerson) {
          const personResult = buildPersonCreatePayload(draft, people, hasPrimarySource);
          if (!personResult.ok) {
            setError(personResult.error);
            setSubmitting(false);
            focusFirstInvalidField();
            return;
          }
          const personRes = await dataSource.createEntity('person', {
            entity_id: personResult.entityId,
            data: personResult.payload,
            summary: trimmedSummary,
            has_primary_source: hasPrimarySource,
          });
          createdPerson = { entityId: personResult.entityId, entity: personRes.entity };
          pendingCreatedPersonRef.current = createdPerson;
        }
        const edge = relativeSpec.buildEdge(relativeContext.anchorPersonId, createdPerson.entityId);
        const edgeId = deriveKinshipEdgeId(edge);
        await dataSource.createEntity('kinship_edge', {
          entity_id: edgeId,
          data: edge,
          summary: trimmedSummary,
          has_primary_source: hasPrimarySource,
        });
        pendingCreatedPersonRef.current = null;
        setPendingRetryLink(false);
        reloadArchive();
        onCreated?.('person', createdPerson.entity);
        onClose();
      } catch (err) {
        if (pendingCreatedPersonRef.current) {
          setPendingRetryLink(true);
          reloadArchive();
          setError(
            `Person record saved, but linking failed: ${err instanceof Error ? err.message : String(err)}`
          );
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!built?.ok) {
      return;
    }

    setSubmitting(true);
    setError(null);
    const targetKind = activeCreateEntry.kind;
    try {
      const res = await dataSource.createEntity(targetKind, {
        entity_id: built.entityId,
        data: built.payload,
        summary: trimmedSummary,
        has_primary_source: hasPrimarySource,
      });
      reloadArchive();
      onCreated?.(targetKind, res.entity);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const modalTitle =
    relativeContext && relativeSpec
      ? `${relativeSpec.headingPrefix} ${relativeContext.anchorPersonName}`
      : 'Add to the Family Archive';

  const submitLabel = submitting
    ? 'Saving…'
    : pendingRetryLink
      ? 'Retry Link'
      : relativeContext
        ? relativeTab === 'link_existing'
          ? 'Link Relative'
          : 'Save & Link Relative'
        : 'Save to Archive';

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop')}
      aria-label={modalTitle}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close create record modal"
        onClick={handleCloseAttempt}
      />
      <div className={cx(wikiFormStyles, 'wiki-modal-card')}>
        <div className={cx(wikiFormStyles, 'wiki-modal-header')}>
          <div>
            <h2>{modalTitle}</h2>
            <p className={cx(wikiFormStyles, 'wiki-drawer-subtitle')}>
              You can update details or undo this addition at any time.
            </p>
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
            {relativeContext ? (
              <div
                className={cx(controlStyles, 'filter-bar')}
                role="tablist"
                aria-label="How to add relative"
                onKeyDown={(event) => {
                  handleTablistKeyDown(
                    event,
                    ['create_new', 'link_existing'] as const,
                    relativeTab,
                    (next) => {
                      setRelativeTab(next);
                      setSubmitted(false);
                      setPendingRetryLink(false);
                      pendingCreatedPersonRef.current = null;
                      setError(null);
                    }
                  );
                }}
              >
                {(
                  [
                    ['create_new', 'Create new person'],
                    ['link_existing', 'Link existing person'],
                  ] as const
                ).map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    role="tab"
                    tabIndex={relativeTab === tabId ? 0 : -1}
                    aria-selected={relativeTab === tabId}
                    className={cx(controlStyles, `pill-btn ${relativeTab === tabId ? 'active' : ''}`)}
                    onClick={() => {
                      setRelativeTab(tabId);
                      setSubmitted(false);
                      setPendingRetryLink(false);
                      pendingCreatedPersonRef.current = null;
                      setError(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : (
              <div
                className={cx(controlStyles, 'filter-bar')}
                role="tablist"
                aria-label="Record type to create"
                onKeyDown={(event) => {
                  handleTablistKeyDown(event, createRegistry.order, resolvedKind, (next) => {
                    setKind(next);
                    setSubmitted(false);
                    setError(null);
                  });
                }}
              >
                {createRegistry.order.map((id) => {
                  const entry = createRegistry.entries[id];
                  if (!entry) {
                    return null;
                  }
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      tabIndex={resolvedKind === id ? 0 : -1}
                      aria-selected={resolvedKind === id}
                      className={cx(controlStyles, `pill-btn ${resolvedKind === id ? 'active' : ''}`)}
                      onClick={() => {
                        setKind(id);
                        setSubmitted(false);
                        setError(null);
                      }}
                    >
                      {entry.tabLabel}
                    </button>
                  );
                })}
              </div>
            )}

            {isPersonMode && (
              <PersonLivePreviewCard
                fullName={isLinkingExisting ? (selectedExistingCandidate?.full_name ?? '') : personFullName}
                birthEdtf={
                  isLinkingExisting ? (selectedExistingCandidate?.birth_edtf ?? '') : draft.birthEdtf
                }
                deathEdtf={
                  isLinkingExisting ? (selectedExistingCandidate?.death_edtf ?? '') : draft.deathEdtf
                }
                isLiving={isLinkingExisting ? Boolean(selectedExistingCandidate?.is_living) : draft.isLiving}
                hasPrimarySource={hasPrimarySource}
                relativeContext={relativeContext}
                existingRelativeName={isLinkingExisting ? selectedExistingCandidate?.full_name : undefined}
                isLinkMode={isLinkingExisting}
              />
            )}

            {error && (
              <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
                {error}
              </div>
            )}

            <div className={cx(wikiFormStyles, 'wiki-edit-form')}>
              {relativeContext && relativeSpec ? (
                relativeTab === 'create_new' ? (
                  <PersonCreateFields
                    draft={draft}
                    updateDraft={updateDraft}
                    people={people}
                    places={places}
                    showErrors={submitted}
                  />
                ) : (
                  <LinkExistingRelativeFields
                    linkHint={relativeSpec.linkHint(relativeContext.anchorPersonName)}
                    existingQuery={draft.existingQuery}
                    existingPersonId={draft.existingPersonId}
                    selectedPerson={selectedExistingCandidate}
                    candidates={filteredExistingCandidates}
                    showErrors={submitted}
                    onQueryChange={(value) => {
                      updateDraft('existingQuery', value);
                    }}
                    onPersonIdChange={(value) => {
                      updateDraft('existingPersonId', value);
                    }}
                  />
                )
              ) : (
                <ActiveFields
                  draft={draft}
                  updateDraft={updateDraft}
                  people={people}
                  places={places}
                  showErrors={submitted}
                />
              )}

              <fieldset className={cx(wikiFormStyles, 'wiki-citation-fieldset')}>
                <legend className={cx(wikiFormStyles, 'wiki-field-label')}>Source Verification</legend>
                <div className={cx(wikiFormStyles, 'wiki-citation-options')}>
                  <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
                    <input
                      type="radio"
                      name={citationGroupName}
                      checked={hasPrimarySource}
                      disabled={submitting}
                      onChange={() => {
                        setHasPrimarySource(true);
                        setConfirmingDiscard(false);
                      }}
                    />
                    <CitationBadge hasPrimarySource />
                    <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
                      Backed by an original or derivative archival source
                    </span>
                  </label>
                  <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
                    <input
                      type="radio"
                      name={citationGroupName}
                      checked={!hasPrimarySource}
                      disabled={submitting}
                      onChange={() => {
                        setHasPrimarySource(false);
                        setConfirmingDiscard(false);
                      }}
                    />
                    <CitationBadge hasPrimarySource={false} />
                    <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
                      Oral recollection or family note (labeled as Family memory until you cite an archival
                      source)
                    </span>
                  </label>
                </div>
              </fieldset>

              <div className={cx(wikiFormStyles, 'wiki-field')}>
                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>
                    {autoDefaultSummary ? 'Note about this addition (optional)' : 'Note about this addition'}
                  </span>
                  <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
                    {autoDefaultSummary
                      ? `Auto-filled on save as “${autoDefaultSummary}” if left blank.`
                      : 'For example, from a family photo album or 1880 census.'}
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
                      setSummary(e.target.value);
                      setConfirmingDiscard(false);
                      setError(null);
                    }}
                    onBlur={() => {
                      setSummaryTouched(true);
                    }}
                  />
                  {showSummaryError && (
                    <span id={summaryErrorId} className={cx(wikiFormStyles, 'wiki-field-error')} role="alert">
                      Please write a short note (at least 3 characters) or pick a suggestion below.
                    </span>
                  )}
                </label>
                {summarySuggestions.length > 0 && (
                  <div
                    className={cx(wikiFormStyles, 'wiki-summary-chips')}
                    role="group"
                    aria-label="Quick note suggestions"
                  >
                    {summarySuggestions.map((chip) => {
                      const selected = summary.trim() === chip;
                      return (
                        <button
                          key={chip}
                          type="button"
                          aria-pressed={selected}
                          className={cx(wikiFormStyles, `wiki-summary-chip${selected ? ' is-selected' : ''}`)}
                          onClick={() => {
                            setSummary(chip);
                            setConfirmingDiscard(false);
                            setError(null);
                          }}
                        >
                          {selected ? `✓ ${chip}` : chip}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
            {confirmingDiscard ? (
              <>
                <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint is-warning')} role="alert">
                  Unsaved entry — discard what you typed?
                </span>
                <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
                  <button
                    type="button"
                    className={cx(wikiFormStyles, 'wiki-btn-ghost')}
                    onClick={() => {
                      setConfirmingDiscard(false);
                    }}
                  >
                    Keep Editing
                  </button>
                  <button
                    type="button"
                    className={cx(wikiFormStyles, 'wiki-danger-btn')}
                    onClick={() => {
                      setConfirmingDiscard(false);
                      onClose();
                    }}
                  >
                    Discard &amp; Close
                  </button>
                </div>
              </>
            ) : (
              <>
                <span
                  role="status"
                  aria-live="polite"
                  className={cx(
                    wikiFormStyles,
                    `wiki-drawer-footer-hint${readinessHint.startsWith('✓') ? ' is-ready' : ''}`
                  )}
                >
                  {readinessHint}
                </span>
                <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
                  <button
                    type="button"
                    className={cx(wikiFormStyles, 'wiki-btn-ghost')}
                    onClick={handleCloseAttempt}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                    disabled={submitting}
                  >
                    {submitLabel}
                  </button>
                </div>
              </>
            )}
          </div>
        </form>
      </div>
    </dialog>
  );
};
