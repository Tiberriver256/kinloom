import type { ArchiveDataSource, EntityPayload, EntityType, KinshipEdge, Person } from '@kinloom/core';
import { deriveKinshipEdgeId, isEditSummaryValid } from '@kinloom/core';
import { buildPersonCreatePayload } from './createRegistry.js';
import type {
  BuildCreatePayloadResult,
  CreateEntityDraft,
  EntityCreateFormEntry,
  PersonLineageGroup,
  RelativeCreateContext,
  RelativeModalTab,
} from './fieldTypes.js';
import { parseDecimalCoordinate, RELATIVE_RELATION_SPECS } from './fieldTypes.js';
import {
  buildPersonCreateSummarySuggestions,
  checkVitalDateChronology,
  hasInvalidVitalDate,
} from './personFormAssist.js';

export function isCreateDraftDirty(
  draft: CreateEntityDraft,
  defaultLineageGroup: PersonLineageGroup,
  hasPrimarySource: boolean,
  summary: string
): boolean {
  return Boolean(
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
}

export function computeAlreadyLinkedIds(
  kinship: readonly KinshipEdge[] | undefined,
  relativeContext: RelativeCreateContext | undefined
): Set<string> {
  if (!relativeContext || !kinship) {
    return new Set<string>();
  }
  const linked = new Set<string>();
  for (const edge of kinship) {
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
}

export function filterExistingRelativeCandidates(
  people: readonly Person[],
  relativeContext: RelativeCreateContext | undefined,
  alreadyLinkedIds: ReadonlySet<string>,
  query: string
): Person[] {
  if (!relativeContext) {
    return [];
  }
  const q = query.trim().toLowerCase();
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
}

export interface DerivedCreateModalState {
  readonly isPersonMode: boolean;
  readonly isLinkingExisting: boolean;
  readonly isCreatingPerson: boolean;
  readonly personFullName: string;
  readonly selectedExistingCandidate: Person | undefined;
  readonly summarySuggestions: readonly string[];
  readonly autoDefaultSummary: string;
  readonly effectiveSummary: string;
  readonly summaryValid: boolean;
  readonly showSummaryError: boolean;
  readonly personChronologyError: string | null;
  readonly personDateInvalid: boolean;
  readonly placeCoordinateError: string | null;
  readonly readinessHint: string;
  readonly modalTitle: string;
  readonly submitLabel: string;
}

function resolveReadinessHint(params: {
  submitting: boolean;
  pendingRetryLink: boolean;
  isCreatingPerson: boolean;
  personFullName: string;
  isLinkingExisting: boolean;
  existingPersonId: string;
  missingNonPersonTarget: boolean;
  resolvedKind: EntityType;
  placeCoordInvalid: boolean;
  personChronologyError: string | null;
  personDateInvalid: boolean;
  summaryValid: boolean;
}): string {
  if (params.submitting) return 'Saving to archive…';
  if (params.pendingRetryLink) return 'Person saved — select Retry Link to finish connecting.';
  if (params.isCreatingPerson && !params.personFullName) {
    return 'Enter a given name or surname to continue.';
  }
  if (params.isLinkingExisting && !params.existingPersonId) {
    return 'Choose an existing person to link.';
  }
  if (params.missingNonPersonTarget) {
    if (params.resolvedKind === 'event') return 'Enter an event title to continue.';
    if (params.resolvedKind === 'place') return 'Enter a place name to continue.';
    return 'Choose two distinct people to link.';
  }
  if (params.placeCoordInvalid) {
    return 'Enter valid decimal coordinates (−90 to 90 lat, −180 to 180 lng).';
  }
  if (params.personChronologyError) {
    return 'Check the birth and death date order before saving.';
  }
  if (params.personDateInvalid) {
    return 'Finish entering a valid date (e.g. 1845 or June 14, 1845).';
  }
  if (!params.summaryValid) {
    return 'Pick a suggested note or write 3+ characters to save.';
  }
  return '✓ Ready to save';
}

function resolveSubmitLabel(
  submitting: boolean,
  pendingRetryLink: boolean,
  hasRelativeContext: boolean,
  relativeTab: RelativeModalTab
): string {
  if (submitting) return 'Saving…';
  if (pendingRetryLink) return 'Retry Link';
  if (!hasRelativeContext) return 'Save to Archive';
  return relativeTab === 'link_existing' ? 'Link Relative' : 'Save & Link Relative';
}

export function deriveCreateModalState(params: {
  draft: CreateEntityDraft;
  people: readonly Person[];
  resolvedKind: EntityType;
  relativeContext: RelativeCreateContext | undefined;
  relativeTab: RelativeModalTab;
  summary: string;
  summaryTouched: boolean;
  submitted: boolean;
  submitting: boolean;
  pendingRetryLink: boolean;
}): DerivedCreateModalState {
  const relativeSpec = params.relativeContext
    ? RELATIVE_RELATION_SPECS[params.relativeContext.relation]
    : null;
  const isPersonMode = Boolean(params.relativeContext) || params.resolvedKind === 'person';
  const isLinkingExisting = Boolean(params.relativeContext && params.relativeTab === 'link_existing');
  const isCreatingPerson = isPersonMode && !isLinkingExisting;
  const personFullName = `${params.draft.givenName.trim()} ${params.draft.surname.trim()}`.trim();
  const selectedExistingCandidate = isLinkingExisting
    ? params.people.find((p) => p.id === params.draft.existingPersonId)
    : undefined;
  const summarySuggestions = isPersonMode
    ? buildPersonCreateSummarySuggestions(
        isLinkingExisting ? (selectedExistingCandidate?.full_name ?? '') : personFullName,
        params.relativeContext,
        isLinkingExisting ? 'link' : 'create'
      )
    : [];
  const autoDefaultSummary = isPersonMode ? (summarySuggestions[0] ?? '') : '';
  const effectiveSummary = params.summary.trim() ? params.summary.trim() : autoDefaultSummary;
  const summaryValid =
    params.summary.trim().length > 0
      ? isEditSummaryValid(params.summary)
      : isEditSummaryValid(autoDefaultSummary);
  const showSummaryError = (params.summaryTouched || params.submitted) && !summaryValid;

  const personChronologyError = isCreatingPerson
    ? checkVitalDateChronology(params.draft.birthEdtf, params.draft.deathEdtf, params.draft.isLiving)
    : null;
  const personDateInvalid = isCreatingPerson
    ? hasInvalidVitalDate(params.draft.birthEdtf, params.draft.deathEdtf, params.draft.isLiving)
    : false;

  const placeLatCheck =
    !isPersonMode && params.resolvedKind === 'place'
      ? parseDecimalCoordinate(params.draft.placeLat, 'lat')
      : null;
  const placeLngCheck =
    !isPersonMode && params.resolvedKind === 'place'
      ? parseDecimalCoordinate(params.draft.placeLng, 'lng')
      : null;
  const placeCoordinateError =
    placeLatCheck && !placeLatCheck.ok
      ? placeLatCheck.error
      : placeLngCheck && !placeLngCheck.ok
        ? placeLngCheck.error
        : null;

  const missingNonPersonTarget =
    !isPersonMode &&
    ((params.resolvedKind === 'event' && !params.draft.eventTitle.trim()) ||
      (params.resolvedKind === 'place' && !params.draft.placeName.trim()) ||
      (params.resolvedKind === 'kinship_edge' &&
        (!params.draft.fromPersonId ||
          !params.draft.toPersonId ||
          params.draft.fromPersonId === params.draft.toPersonId)));

  const readinessHint = resolveReadinessHint({
    submitting: params.submitting,
    pendingRetryLink: params.pendingRetryLink,
    isCreatingPerson,
    personFullName,
    isLinkingExisting,
    existingPersonId: params.draft.existingPersonId,
    missingNonPersonTarget,
    resolvedKind: params.resolvedKind,
    placeCoordInvalid: Boolean(placeCoordinateError),
    personChronologyError,
    personDateInvalid,
    summaryValid,
  });

  const modalTitle =
    params.relativeContext && relativeSpec
      ? `${relativeSpec.headingPrefix} ${params.relativeContext.anchorPersonName}`
      : 'Add to the Family Archive';

  const submitLabel = resolveSubmitLabel(
    params.submitting,
    params.pendingRetryLink,
    Boolean(params.relativeContext),
    params.relativeTab
  );

  return {
    isPersonMode,
    isLinkingExisting,
    isCreatingPerson,
    personFullName,
    selectedExistingCandidate,
    summarySuggestions,
    autoDefaultSummary,
    effectiveSummary,
    summaryValid,
    showSummaryError,
    personChronologyError,
    personDateInvalid,
    placeCoordinateError,
    readinessHint,
    modalTitle,
    submitLabel,
  };
}

export type CreateValidationResult =
  | { readonly ok: false; readonly error: string; readonly focusInvalid: boolean }
  | { readonly ok: true; readonly trimmedSummary: string; readonly built: BuildCreatePayloadResult | null };

export function validateCreateSubmission(params: {
  dataSource: ArchiveDataSource;
  derived: DerivedCreateModalState;
  draft: CreateEntityDraft;
  relativeContext: RelativeCreateContext | undefined;
  activeCreateEntry: EntityCreateFormEntry;
  people: readonly Person[];
  hasPrimarySource: boolean;
}): CreateValidationResult {
  if (!params.dataSource.createEntity) {
    return { ok: false, error: 'This archive is in read-only mode.', focusInvalid: false };
  }
  if (params.derived.isCreatingPerson && !params.derived.personFullName) {
    return { ok: false, error: 'Enter at least a given name or surname.', focusInvalid: true };
  }
  if (
    params.derived.isLinkingExisting &&
    (!params.draft.existingPersonId ||
      params.draft.existingPersonId === params.relativeContext?.anchorPersonId)
  ) {
    return { ok: false, error: 'Choose an existing person to link.', focusInvalid: true };
  }
  if (params.derived.personChronologyError) {
    return { ok: false, error: params.derived.personChronologyError, focusInvalid: true };
  }
  if (params.derived.personDateInvalid) {
    return {
      ok: false,
      error: 'Please check the date format (e.g. 1845, June 14, 1845, or about 1842).',
      focusInvalid: true,
    };
  }
  if (params.derived.placeCoordinateError && params.draft.placeName.trim()) {
    return { ok: false, error: params.derived.placeCoordinateError, focusInvalid: true };
  }
  const built = params.relativeContext
    ? null
    : params.activeCreateEntry.validateAndBuild(params.draft, {
        people: params.people,
        hasPrimarySource: params.hasPrimarySource,
      });
  if (built && !built.ok) {
    return { ok: false, error: built.error, focusInvalid: true };
  }
  if (!params.derived.summaryValid || !isEditSummaryValid(params.derived.effectiveSummary)) {
    return {
      ok: false,
      error: 'Please add a short note about this addition (at least 3 characters).',
      focusInvalid: true,
    };
  }
  return { ok: true, trimmedSummary: params.derived.effectiveSummary.trim(), built };
}

export type SubmitCreateOutcome =
  | { readonly status: 'created'; readonly entityType: EntityType; readonly entity: EntityPayload }
  | {
      readonly status: 'error';
      readonly error: string;
      readonly focusInvalid?: boolean;
      readonly retryLink?: boolean;
      readonly createdPerson?: { entityId: string; entity: EntityPayload };
    };

export async function executeCreateEntitySubmission(params: {
  dataSource: ArchiveDataSource;
  draft: CreateEntityDraft;
  people: readonly Person[];
  hasPrimarySource: boolean;
  trimmedSummary: string;
  relativeContext: RelativeCreateContext | undefined;
  relativeTab: RelativeModalTab;
  activeCreateEntry: EntityCreateFormEntry;
  built: BuildCreatePayloadResult | null;
  pendingCreatedPerson: { entityId: string; entity: EntityPayload } | null;
}): Promise<SubmitCreateOutcome> {
  const createEntity = params.dataSource.createEntity?.bind(params.dataSource);
  if (!createEntity) {
    return { status: 'error', error: 'This archive is in read-only mode.' };
  }
  const relativeSpec = params.relativeContext
    ? RELATIVE_RELATION_SPECS[params.relativeContext.relation]
    : null;

  if (params.relativeContext && relativeSpec) {
    if (params.relativeTab === 'link_existing') {
      const edge = relativeSpec.buildEdge(
        params.relativeContext.anchorPersonId,
        params.draft.existingPersonId
      );
      const edgeId = deriveKinshipEdgeId(edge);
      try {
        const edgeRes = await createEntity('kinship_edge', {
          entity_id: edgeId,
          data: edge,
          summary: params.trimmedSummary,
          has_primary_source: params.hasPrimarySource,
        });
        return { status: 'created', entityType: 'kinship_edge', entity: edgeRes.entity };
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) };
      }
    }

    let createdPerson = params.pendingCreatedPerson;
    try {
      if (!createdPerson) {
        const personResult = buildPersonCreatePayload(params.draft, params.people, params.hasPrimarySource);
        if (!personResult.ok) {
          return { status: 'error', error: personResult.error, focusInvalid: true };
        }
        const personRes = await createEntity('person', {
          entity_id: personResult.entityId,
          data: personResult.payload,
          summary: params.trimmedSummary,
          has_primary_source: params.hasPrimarySource,
        });
        createdPerson = { entityId: personResult.entityId, entity: personRes.entity };
      }
      const edge = relativeSpec.buildEdge(params.relativeContext.anchorPersonId, createdPerson.entityId);
      const edgeId = deriveKinshipEdgeId(edge);
      await createEntity('kinship_edge', {
        entity_id: edgeId,
        data: edge,
        summary: params.trimmedSummary,
        has_primary_source: params.hasPrimarySource,
      });
      return { status: 'created', entityType: 'person', entity: createdPerson.entity };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (createdPerson) {
        return {
          status: 'error',
          error: `Person record saved, but linking failed: ${msg}`,
          retryLink: true,
          createdPerson,
        };
      }
      return { status: 'error', error: msg };
    }
  }

  if (!params.built?.ok) {
    return { status: 'error', error: 'Invalid record payload.' };
  }
  const targetKind = params.activeCreateEntry.kind;
  try {
    const res = await createEntity(targetKind, {
      entity_id: params.built.entityId,
      data: params.built.payload,
      summary: params.trimmedSummary,
      has_primary_source: params.hasPrimarySource,
    });
    return { status: 'created', entityType: targetKind, entity: res.entity };
  } catch (err) {
    return { status: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}
