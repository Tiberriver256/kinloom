import type { EditorCitationMode, EntityPayload, EntityType } from '@kinloom/core';
import { CHANGE_TITLE_MAX_LENGTH, CHANGE_TITLE_MIN_LENGTH, type ChangeKind } from '@kinloom/core/changesets';
import { areEntityPayloadsEqual, areJsonValuesEqual } from '../../../machines/entityEditor/reducers.js';
import { checkPlaceDraftCoordinates } from './editRegistry.js';
import { asString } from './fieldTypes.js';
import { areStringArraysEqual, evaluateVitalDates, suggestPersonEditSummary } from './personFormAssist.js';

type PersonEditSummaryResult = ReturnType<typeof suggestPersonEditSummary>;

export type EntityChangeMode = 'create' | 'edit' | 'delete';

export interface EntityChangeSuggestion {
  readonly changeKind: ChangeKind;
  readonly autoDefaultSummary: string;
}

export interface DeriveEntityChangeSuggestionOptions {
  readonly sourceLabel?: string | undefined;
  readonly entityTitle?: string | undefined;
}

const PERSON_MINOR_KEYS = new Set(['pronunciation', 'sort_key', 'tags', 'internal_tags']);

const PLACE_FIELD_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'name', label: 'name' },
  { key: 'full_name', label: 'full name' },
  { key: 'lat', label: 'coordinates' },
  { key: 'lng', label: 'coordinates' },
  { key: 'summary', label: 'description' },
  { key: 'description', label: 'description' },
  { key: 'pronunciation', label: 'pronunciation' },
];

const EVENT_FIELD_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'title', label: 'title' },
  { key: 'edtf_date', label: 'date' },
  { key: 'date_edtf', label: 'date' },
  { key: 'place_id', label: 'place' },
  { key: 'summary', label: 'details' },
  { key: 'description', label: 'details' },
  { key: 'type', label: 'event type' },
];

const SOURCE_FIELD_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'citation', label: 'citation' },
  { key: 'transcription', label: 'transcription' },
  { key: 'repository', label: 'repository' },
  { key: 'title', label: 'title' },
  { key: 'date_edtf', label: 'date' },
  { key: 'url', label: 'link' },
  { key: 'notes', label: 'notes' },
];

const MEDIA_FIELD_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'caption', label: 'caption' },
  { key: 'title', label: 'title' },
  { key: 'date_edtf', label: 'date' },
  { key: 'description', label: 'description' },
  { key: 'source_id', label: 'source' },
  { key: 'tags', label: 'tags' },
];

const HAS_OWN = Object.prototype.hasOwnProperty;

const PERSON_KEY_TO_LABEL: Readonly<Record<string, string>> = {
  full_name: 'name',
  given_name: 'given name',
  surname: 'surname',
  birth_edtf: 'birth date',
  death_edtf: 'death date',
  alt_names: 'nicknames',
  is_living: 'living status',
  sex: 'sex',
  lineage_group: 'family branch',
  bio: 'biography',
  biography: 'biography',
  notes: 'notes',
  pronunciation: 'pronunciation',
  sort_key: 'sort key',
  tags: 'tags',
  internal_tags: 'tags',
};

const RE_SUMMARY_WHITESPACE = /[\r\n\t]|\s{2,}/;
const RE_CONTROL_WHITESPACE = /[\r\n\t]+/g;
const RE_MULTI_SPACE = /\s+/g;

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if ((a === undefined || a === null || a === '') && (b === undefined || b === null || b === '')) {
    return true;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim() === b.trim();
  }
  return areJsonValuesEqual(a ?? null, b ?? null);
}

function diffMappedKeys(
  baseSnapshot: EntityPayload,
  draft: EntityPayload,
  fieldLabels: readonly { readonly key: string; readonly label: string }[]
): readonly string[] {
  if (baseSnapshot === draft) {
    return [];
  }
  const labels: string[] = [];
  const seenLabels = new Set<string>();
  const seenKeys = new Set<string>();

  for (const field of fieldLabels) {
    seenKeys.add(field.key);
    if (!valuesEqual(baseSnapshot[field.key], draft[field.key]) && !seenLabels.has(field.label)) {
      seenLabels.add(field.label);
      labels.push(field.label);
    }
  }

  const checkExtraKey = (key: string): void => {
    if (seenKeys.has(key) || key === 'id' || key === 'updated_at' || key === 'created_at') {
      return;
    }
    if (!valuesEqual(baseSnapshot[key], draft[key])) {
      const readable = key.replace(/_/g, ' ');
      if (!seenLabels.has(readable)) {
        seenLabels.add(readable);
        labels.push(readable);
      }
    }
  };

  for (const key in baseSnapshot) {
    if (HAS_OWN.call(baseSnapshot, key)) {
      checkExtraKey(key);
    }
  }
  for (const key in draft) {
    if (HAS_OWN.call(draft, key) && !HAS_OWN.call(baseSnapshot, key)) {
      checkExtraKey(key);
    }
  }
  return labels;
}

function formatFieldList(labels: readonly string[]): string {
  if (labels.length === 0) {
    return 'details';
  }
  if (labels.length === 1) {
    return labels[0] ?? 'details';
  }
  if (labels.length === 2) {
    return `${labels[0]} and ${labels[1]}`;
  }
  return `${labels[0]}, ${labels[1]}, and more`;
}

function clampChangeSummary(raw: string, fallback: string): string {
  const cleaned = RE_SUMMARY_WHITESPACE.test(raw)
    ? raw.replace(RE_CONTROL_WHITESPACE, ' ').replace(RE_MULTI_SPACE, ' ').trim()
    : raw.trim();
  const candidate = cleaned.length >= CHANGE_TITLE_MIN_LENGTH ? cleaned : fallback.trim();
  if (candidate.length <= CHANGE_TITLE_MAX_LENGTH) {
    return candidate;
  }
  return `${candidate.slice(0, CHANGE_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

function pickEntityName(
  entityType: EntityType,
  draft: EntityPayload,
  baseSnapshot: EntityPayload,
  fallbackTitle?: string
): string {
  const get = (key: string): string => asString(draft[key]).trim() || asString(baseSnapshot[key]).trim();
  if (entityType === 'person') {
    const full = get('full_name');
    if (full) return full;
    const combined = `${get('given_name')} ${get('surname')}`.trim();
    return combined || fallbackTitle?.trim() || 'family member';
  }
  if (entityType === 'place') {
    return get('name') || get('full_name') || fallbackTitle?.trim() || 'place';
  }
  if (entityType === 'source') {
    return get('title') || get('citation') || fallbackTitle?.trim() || 'archival source';
  }
  if (entityType === 'media') {
    return get('title') || get('caption') || fallbackTitle?.trim() || 'photograph';
  }
  return get('title') || get('name') || fallbackTitle?.trim() || entityType;
}

function isOnlyPersonMinorChange(
  baseSnapshot: EntityPayload,
  draft: EntityPayload
): {
  readonly isMinorOnly: boolean;
  readonly changedMinorLabels: readonly string[];
  readonly changedSubstantiveLabels: readonly string[];
} {
  if (baseSnapshot === draft) {
    return {
      isMinorOnly: false,
      changedMinorLabels: [],
      changedSubstantiveLabels: [],
    };
  }
  const changedMinorLabels: string[] = [];
  const changedSubstantiveLabels: string[] = [];
  const seenMinorLabels = new Set<string>();
  const seenSubstantiveLabels = new Set<string>();

  const checkKey = (key: string): void => {
    if (key === 'id' || key === 'updated_at' || key === 'created_at') {
      return;
    }
    const before = baseSnapshot[key];
    const after = draft[key];
    if (before === after) {
      return;
    }
    const same =
      key === 'alt_names'
        ? areStringArraysEqual(before, after)
        : key === 'is_living'
          ? Boolean(before) === Boolean(after)
          : valuesEqual(before, after);
    if (same) {
      return;
    }
    const label = PERSON_KEY_TO_LABEL[key] ?? key.replace(/_/g, ' ');
    if (PERSON_MINOR_KEYS.has(key)) {
      if (!seenMinorLabels.has(label)) {
        seenMinorLabels.add(label);
        changedMinorLabels.push(label);
      }
    } else if (!seenSubstantiveLabels.has(label)) {
      seenSubstantiveLabels.add(label);
      changedSubstantiveLabels.push(label);
    }
  };

  for (const key in baseSnapshot) {
    if (HAS_OWN.call(baseSnapshot, key)) {
      checkKey(key);
    }
  }
  for (const key in draft) {
    if (HAS_OWN.call(draft, key) && !HAS_OWN.call(baseSnapshot, key)) {
      checkKey(key);
    }
  }

  const dedupedSubstantive = changedSubstantiveLabels.includes('name')
    ? changedSubstantiveLabels.filter((l) => l !== 'given name' && l !== 'surname')
    : changedSubstantiveLabels;

  return {
    isMinorOnly: changedMinorLabels.length > 0 && dedupedSubstantive.length === 0,
    changedMinorLabels,
    changedSubstantiveLabels: dedupedSubstantive,
  };
}

export function isValidChangeSummary(summary: string): boolean {
  const trimmed = summary.trim();
  return trimmed.length >= CHANGE_TITLE_MIN_LENGTH && trimmed.length <= CHANGE_TITLE_MAX_LENGTH;
}

/**
 * Pure helper deriving the suggested archival `changeKind` and `5..120` char
 * `autoDefaultSummary` across all 6 entity types (`person`, `place`, `event`,
 * `source`, `narrative`, `media`) and all 3 modes (`create`, `edit`, `delete`).
 */
export function deriveEntityChangeSuggestion(
  entityType: EntityType,
  mode: EntityChangeMode,
  baseSnapshot: EntityPayload,
  draft: EntityPayload,
  citationChanged: boolean,
  options?: DeriveEntityChangeSuggestionOptions
): EntityChangeSuggestion {
  const entityName = pickEntityName(entityType, draft, baseSnapshot, options?.entityTitle);
  const sourceSuffix = options?.sourceLabel?.trim() ? ` from ${options.sourceLabel.trim()}` : '';

  if (mode === 'delete') {
    const noun = entityType === 'event' ? `${entityName} event` : entityName;
    return {
      changeKind: 'chore',
      autoDefaultSummary: clampChangeSummary(`Removed ${noun}`, 'Removed duplicate record'),
    };
  }

  if (entityType === 'narrative') {
    const verb = mode === 'create' ? 'Added' : 'Updated';
    return {
      changeKind: 'story',
      autoDefaultSummary: clampChangeSummary(`${verb} story: ${entityName}`, `${verb} family story`),
    };
  }

  if (entityType === 'person') {
    if (mode === 'create') {
      return {
        changeKind: 'addition',
        autoDefaultSummary: clampChangeSummary(
          `Added ${entityName} to the family tree`,
          'Added new person to the family tree'
        ),
      };
    }

    const diff = isOnlyPersonMinorChange(baseSnapshot, draft);
    if (diff.isMinorOnly && !citationChanged) {
      return {
        changeKind: 'chore',
        autoDefaultSummary: clampChangeSummary(
          `Updated ${formatFieldList(diff.changedMinorLabels)} for ${entityName}`,
          `Tidied details for ${entityName}`
        ),
      };
    }

    const changedList = [...diff.changedSubstantiveLabels, ...diff.changedMinorLabels];
    if (citationChanged) {
      const targetDesc =
        changedList.length > 0
          ? `Updated ${entityName}'s ${formatFieldList(changedList)}${sourceSuffix}`
          : `Added archival source for ${entityName}${sourceSuffix}`;
      return {
        changeKind: 'research',
        autoDefaultSummary: clampChangeSummary(targetDesc, `Updated ${entityName} with archival source`),
      };
    }

    const fixDesc =
      changedList.length > 0
        ? `Updated ${entityName}'s ${formatFieldList(changedList)}`
        : `Updated ${entityName}`;
    return {
      changeKind: 'fix',
      autoDefaultSummary: clampChangeSummary(fixDesc, `Updated ${entityName}`),
    };
  }

  if (entityType === 'place') {
    if (mode === 'create') {
      return {
        changeKind: 'addition',
        autoDefaultSummary: clampChangeSummary(
          `Added place: ${entityName}`,
          'Added new place to the archive'
        ),
      };
    }
    const changedLabels = diffMappedKeys(baseSnapshot, draft, PLACE_FIELD_LABELS);
    if (changedLabels.length === 1 && changedLabels[0] === 'pronunciation' && !citationChanged) {
      return {
        changeKind: 'chore',
        autoDefaultSummary: clampChangeSummary(
          `Updated pronunciation for ${entityName}`,
          `Updated pronunciation for ${entityName}`
        ),
      };
    }
    const changeKind: ChangeKind = citationChanged ? 'research' : 'fix';
    const desc =
      changedLabels.length > 0
        ? `Updated ${formatFieldList(changedLabels)} for ${entityName}${sourceSuffix}`
        : `Updated ${entityName}`;
    return {
      changeKind,
      autoDefaultSummary: clampChangeSummary(desc, `Updated ${entityName}`),
    };
  }

  if (entityType === 'event') {
    if (mode === 'create') {
      return {
        changeKind: 'research',
        autoDefaultSummary: clampChangeSummary(`Added ${entityName} event`, 'Added new historical event'),
      };
    }
    const changedLabels = diffMappedKeys(baseSnapshot, draft, EVENT_FIELD_LABELS);
    const changeKind: ChangeKind = citationChanged ? 'research' : 'fix';
    const desc =
      changedLabels.length > 0
        ? `Updated ${formatFieldList(changedLabels)} for ${entityName}${sourceSuffix}`
        : `Updated ${entityName}`;
    return {
      changeKind,
      autoDefaultSummary: clampChangeSummary(desc, `Updated ${entityName}`),
    };
  }

  if (entityType === 'source') {
    if (mode === 'create') {
      return {
        changeKind: 'research',
        autoDefaultSummary: clampChangeSummary(`Added source: ${entityName}`, 'Added new archival source'),
      };
    }
    const changedLabels = diffMappedKeys(baseSnapshot, draft, SOURCE_FIELD_LABELS);
    const changeKind: ChangeKind = citationChanged ? 'research' : 'fix';
    const desc =
      changedLabels.length > 0
        ? `Updated ${formatFieldList(changedLabels)} for ${entityName}`
        : `Updated source: ${entityName}`;
    return {
      changeKind,
      autoDefaultSummary: clampChangeSummary(desc, `Updated archival source`),
    };
  }

  // media
  if (mode === 'create') {
    return {
      changeKind: 'addition',
      autoDefaultSummary: clampChangeSummary(`Added photo: ${entityName}`, 'Added new photo to the archive'),
    };
  }
  const changedLabels = diffMappedKeys(baseSnapshot, draft, MEDIA_FIELD_LABELS);
  const changeKind: ChangeKind = citationChanged ? 'research' : 'fix';
  const desc =
    changedLabels.length > 0
      ? `Updated ${formatFieldList(changedLabels)} on ${entityName}`
      : `Updated ${entityName}`;
  return {
    changeKind,
    autoDefaultSummary: clampChangeSummary(desc, `Updated photograph details`),
  };
}

export interface DerivedEditDrawerState {
  readonly isPerson: boolean;
  readonly missingPersonName: boolean;
  readonly citationChanged: boolean;
  readonly personChanges: PersonEditSummaryResult | null;
  readonly suggestedChangeKind: ChangeKind;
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
    return `Add a short summary (${CHANGE_TITLE_MIN_LENGTH}–${CHANGE_TITLE_MAX_LENGTH} characters) to save.`;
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
  sourceLabel?: string | undefined;
  entityTitle?: string | undefined;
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
  const suggestion = deriveEntityChangeSuggestion(
    params.entityType,
    'edit',
    params.baseSnapshot,
    params.draft,
    citationChanged,
    {
      sourceLabel: params.sourceLabel,
      entityTitle: params.entityTitle,
    }
  );
  const autoDefaultSummary = suggestion.autoDefaultSummary;
  const suggestedChangeKind = suggestion.changeKind;
  const summaryValid =
    params.summary.trim().length > 0
      ? isValidChangeSummary(params.summary)
      : isValidChangeSummary(autoDefaultSummary);
  const showSummaryError = (params.summaryTouched || params.submitted) && !summaryValid;

  const vitalEval = isPerson
    ? evaluateVitalDates(
        asString(params.draft['birth_edtf']),
        asString(params.draft['death_edtf']),
        Boolean(params.draft['is_living'])
      )
    : null;
  const personChronologyError = vitalEval?.chronologyError ?? null;
  const personDateInvalid = vitalEval?.hasInvalidDate ?? false;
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
        `Please write a short summary (${CHANGE_TITLE_MIN_LENGTH}–${CHANGE_TITLE_MAX_LENGTH} characters).`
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
    suggestedChangeKind,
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
      areEntityPayloadsEqual(preparedDraft, baseSnapshot)
  );
}
