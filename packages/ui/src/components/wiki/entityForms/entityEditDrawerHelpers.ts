import type { EditorCitationMode, EntityPayload, EntityType } from '@kinloom/core';
import { isEditSummaryValid } from '@kinloom/core';
import { checkPlaceDraftCoordinates } from './editRegistry.js';
import { asString } from './fieldTypes.js';
import {
  checkVitalDateChronology,
  hasInvalidVitalDate,
  suggestPersonEditSummary,
} from './personFormAssist.js';

type PersonEditSummaryResult = ReturnType<typeof suggestPersonEditSummary>;

export interface DerivedEditDrawerState {
  readonly isPerson: boolean;
  readonly missingPersonName: boolean;
  readonly citationChanged: boolean;
  readonly personChanges: PersonEditSummaryResult | null;
  readonly autoDefaultSummary: string;
  readonly summaryValid: boolean;
  readonly showSummaryError: boolean;
  readonly personChronologyError: string | null;
  readonly personDateInvalid: boolean;
  readonly placeCoordinateError: string | null;
  readonly combinedValidationErrors: readonly string[];
  readonly saveDisabledHint: string | null;
  readonly hasValidationBlocker: boolean;
}

function buildSaveDisabledHint(params: {
  syncingRevision: boolean;
  isSaving: boolean;
  dirty: boolean;
  noOpNotice: string | null;
  missingPersonName: boolean;
  placeCoordinateError: string | null;
  personChronologyError: string | null;
  personDateInvalid: boolean;
  summaryValid: boolean;
  personChanges: PersonEditSummaryResult | null;
}): string | null {
  if (params.syncingRevision) {
    return 'Loading latest revision…';
  }
  if (params.isSaving) {
    return null;
  }
  if (!params.dirty) {
    return params.noOpNotice ?? 'Change any field to save.';
  }
  if (params.missingPersonName) {
    return 'Enter a name before saving.';
  }
  if (params.placeCoordinateError) {
    return params.placeCoordinateError;
  }
  if (params.personChronologyError) {
    return 'Check the birth and death date order before saving.';
  }
  if (params.personDateInvalid) {
    return 'Finish entering a valid date (e.g. 1850 or June 14, 1850).';
  }
  if (!params.summaryValid) {
    return 'Add a short edit note (3+ characters) to save.';
  }
  if (params.personChanges && params.personChanges.changedCount > 0) {
    const noun = params.personChanges.changedCount === 1 ? 'change' : 'changes';
    return `✓ ${params.personChanges.changedCount} ${noun} ready to save`;
  }
  return '✓ Ready to save';
}

export function deriveEditDrawerState(params: {
  entityType: EntityType;
  baseSnapshot: EntityPayload;
  draft: EntityPayload;
  summary: string;
  citationMode: EditorCitationMode;
  sourceIds: readonly string[];
  hasPrimarySource: boolean;
  validationErrors: readonly string[];
  summaryTouched: boolean;
  submitted: boolean;
  syncingRevision: boolean;
  isSaving: boolean;
  dirty: boolean;
  noOpNotice: string | null;
}): DerivedEditDrawerState {
  const isPerson = params.entityType === 'person';
  const isPlace = params.entityType === 'place';
  const missingPersonName =
    isPerson &&
    !asString(params.draft['full_name']).trim() &&
    !asString(params.draft['given_name']).trim() &&
    !asString(params.draft['surname']).trim();
  const initialCitationMode: EditorCitationMode = params.hasPrimarySource ? 'cited' : 'familyMemory';
  const citationChanged = params.citationMode !== initialCitationMode || params.sourceIds.length > 0;
  const personChanges = isPerson
    ? suggestPersonEditSummary(params.baseSnapshot, params.draft, { citationChanged })
    : null;
  const autoDefaultSummary = isPerson ? (personChanges?.suggestedSummary ?? '') : '';
  const summaryValid =
    params.summary.trim().length > 0
      ? isEditSummaryValid(params.summary)
      : isEditSummaryValid(autoDefaultSummary);
  const showSummaryError = (params.summaryTouched || params.submitted) && !summaryValid;

  const personChronologyError = isPerson
    ? checkVitalDateChronology(
        asString(params.draft['birth_edtf']),
        asString(params.draft['death_edtf']),
        Boolean(params.draft['is_living'])
      )
    : null;
  const personDateInvalid = isPerson
    ? hasInvalidVitalDate(
        asString(params.draft['birth_edtf']),
        asString(params.draft['death_edtf']),
        Boolean(params.draft['is_living'])
      )
    : false;
  const placeCoordinateError = isPlace ? checkPlaceDraftCoordinates(params.draft) : null;

  const clientValidationErrors: string[] = [];
  if (params.submitted) {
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
    clientValidationErrors.length > 0
      ? [...clientValidationErrors, ...params.validationErrors]
      : params.validationErrors;

  const saveDisabledHint = buildSaveDisabledHint({
    syncingRevision: params.syncingRevision,
    isSaving: params.isSaving,
    dirty: params.dirty,
    noOpNotice: params.noOpNotice,
    missingPersonName,
    placeCoordinateError,
    personChronologyError,
    personDateInvalid,
    summaryValid,
    personChanges,
  });

  const hasValidationBlocker = Boolean(
    missingPersonName || personDateInvalid || personChronologyError || placeCoordinateError || !summaryValid
  );

  return {
    isPerson,
    missingPersonName,
    citationChanged,
    personChanges,
    autoDefaultSummary,
    summaryValid,
    showSummaryError,
    personChronologyError,
    personDateInvalid,
    placeCoordinateError,
    combinedValidationErrors,
    saveDisabledHint,
    hasValidationBlocker,
  };
}

export function isPreparedEditNoOp(
  preparedDraft: EntityPayload | null | undefined,
  baseSnapshot: EntityPayload,
  citationChanged: boolean,
  placeCoordinateError: string | null
): preparedDraft is EntityPayload {
  return Boolean(
    preparedDraft &&
      !citationChanged &&
      !placeCoordinateError &&
      JSON.stringify(preparedDraft) === JSON.stringify(baseSnapshot)
  );
}
