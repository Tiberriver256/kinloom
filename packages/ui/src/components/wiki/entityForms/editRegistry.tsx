import { type EntityPayload, EntityPayloadSchema, type EntityType } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import { cleanPronunciation } from '../pronunciation/pronunciationDraft.js';
import formStyles from '../WikiForms.module.css';
import type { EntityEditFieldProps, EntityEditFormEntry } from './fieldTypes.js';
import { asString, parseDecimalCoordinate } from './fieldTypes.js';
import { PersonEditFields } from './PersonEditFields.js';
import { parseNaturalHistoricalDate } from './personFormAssist.js';

interface PlaceCoordinateEditFieldProps {
  readonly label: string;
  readonly placeholder: string;
  readonly axis: 'lat' | 'lng';
  readonly externalValue: unknown;
  readonly isBusy: boolean;
  readonly showErrors: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onCommitValue: (value: number | string) => void;
}

const PlaceCoordinateEditField: React.FC<PlaceCoordinateEditFieldProps> = ({
  label,
  placeholder,
  axis,
  externalValue,
  isBusy,
  showErrors,
  uiStyles,
  onCommitValue,
}) => {
  const errorId = useId();
  const [touched, setTouched] = useState(false);
  const [localEdit, setLocalEdit] = useState<{ baseValue: unknown; text: string } | null>(null);

  const text =
    localEdit !== null && localEdit.baseValue === externalValue
      ? localEdit.text
      : asString(externalValue ?? 0);

  const parsed = parseDecimalCoordinate(text, axis);
  const errorMessage = (touched || showErrors) && !parsed.ok ? parsed.error : null;

  return (
    <label className={cx(uiStyles, 'wiki-field')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
        placeholder={placeholder}
        className={cx(uiStyles, 'wiki-input')}
        aria-invalid={errorMessage ? 'true' : undefined}
        aria-describedby={errorMessage ? errorId : undefined}
        value={text}
        onChange={(e) => {
          const raw = e.target.value;
          const nextParsed = parseDecimalCoordinate(raw, axis);
          const nextVal = nextParsed.ok ? nextParsed.value : raw;
          setLocalEdit({ baseValue: nextVal, text: raw });
          onCommitValue(nextVal);
        }}
        onBlur={() => {
          setTouched(true);
          if (parsed.ok) {
            setLocalEdit({ baseValue: parsed.value, text: String(parsed.value) });
          }
        }}
        disabled={isBusy}
      />
      {errorMessage && (
        <span id={errorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
          {errorMessage}
        </span>
      )}
    </label>
  );
};

const PlaceEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  showErrors = false,
  uiStyles = formStyles,
  updateField,
}) => (
  <div className={cx(uiStyles, 'wiki-field-grid')}>
    <label className={cx(uiStyles, 'wiki-field')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Short name</span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        data-autofocus-primary="true"
        enterKeyHint="next"
        value={asString(draft['name'])}
        onChange={(e) => {
          updateField('name', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
    <label className={cx(uiStyles, 'wiki-field')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Full hierarchical name</span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        enterKeyHint="next"
        value={asString(draft['full_name'])}
        onChange={(e) => {
          updateField('full_name', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
    <PlaceCoordinateEditField
      label="Latitude"
      placeholder="e.g. 42.87"
      axis="lat"
      externalValue={draft['lat']}
      isBusy={isBusy}
      showErrors={showErrors}
      uiStyles={uiStyles}
      onCommitValue={(val) => updateField('lat', val)}
    />
    <PlaceCoordinateEditField
      label="Longitude"
      placeholder="e.g. -85.86"
      axis="lng"
      externalValue={draft['lng']}
      isBusy={isBusy}
      showErrors={showErrors}
      uiStyles={uiStyles}
      onCommitValue={(val) => updateField('lng', val)}
    />
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Historical profile</span>
      <textarea
        className={cx(uiStyles, 'wiki-textarea')}
        rows={5}
        value={asString(draft['summary'])}
        onChange={(e) => {
          updateField('summary', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
  </div>
);

const EventEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  uiStyles = formStyles,
  updateField,
}) => (
  <div className={cx(uiStyles, 'wiki-field-grid')}>
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Event title</span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        data-autofocus-primary="true"
        enterKeyHint="next"
        value={asString(draft['title'])}
        onChange={(e) => {
          updateField('title', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
    <label className={cx(uiStyles, 'wiki-field')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Date</span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
        value={asString(draft['edtf_date'])}
        onChange={(e) => {
          updateField('edtf_date', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Narrative summary</span>
      <textarea
        className={cx(uiStyles, 'wiki-textarea')}
        rows={5}
        value={asString(draft['summary'])}
        onChange={(e) => {
          updateField('summary', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
  </div>
);

const NarrativeEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  uiStyles = formStyles,
  updateField,
}) => (
  <div className={cx(uiStyles, 'wiki-field-grid')}>
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Narrative title</span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        data-autofocus-primary="true"
        enterKeyHint="next"
        value={asString(draft['title'])}
        onChange={(e) => {
          updateField('title', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Story text</span>
      <textarea
        className={cx(uiStyles, 'wiki-textarea')}
        rows={8}
        value={asString(draft['body_md'])}
        onChange={(e) => {
          updateField('body_md', e.target.value);
        }}
        disabled={isBusy}
      />
    </label>
  </div>
);

const JsonFallbackEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  uiStyles = formStyles,
  replaceDraft,
}) => {
  const errorId = useId();
  const [localEdit, setLocalEdit] = useState<{
    baseDraft: EntityPayload;
    rawText: string;
    jsonError: string | null;
  } | null>(null);

  const isLocalActive = localEdit !== null && localEdit.baseDraft === draft;
  const rawText = isLocalActive ? localEdit.rawText : JSON.stringify(draft, null, 2);
  const jsonError = isLocalActive ? localEdit.jsonError : null;

  return (
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>Record details</span>
      <textarea
        className={cx(uiStyles, 'wiki-textarea wiki-mono')}
        rows={8}
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={rawText}
        aria-invalid={jsonError ? 'true' : 'false'}
        aria-describedby={jsonError ? errorId : undefined}
        onChange={(e) => {
          const nextText = e.target.value;
          let parsed: unknown;
          try {
            parsed = JSON.parse(nextText);
          } catch {
            setLocalEdit({
              baseDraft: draft,
              rawText: nextText,
              jsonError: 'Enter valid JSON syntax for this record.',
            });
            return;
          }
          const validated = EntityPayloadSchema.safeParse(parsed);
          if (!validated.success) {
            setLocalEdit({
              baseDraft: draft,
              rawText: nextText,
              jsonError: 'Record details must be a JSON object, not an array or primitive value.',
            });
            return;
          }
          setLocalEdit({
            baseDraft: validated.data,
            rawText: nextText,
            jsonError: null,
          });
          replaceDraft(validated.data);
        }}
        disabled={isBusy}
      />
      {jsonError && (
        <p id={errorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
          {jsonError}
        </p>
      )}
    </label>
  );
};

function preparePronunciationDraft(draft: EntityPayload, forceNull: boolean): EntityPayload | null {
  const cleanedPronunciation = forceNull ? null : cleanPronunciation(draft['pronunciation'], true);
  if (JSON.stringify(cleanedPronunciation) === JSON.stringify(draft['pronunciation'] ?? null)) {
    return null;
  }
  return {
    ...draft,
    pronunciation: cleanedPronunciation,
  };
}

function trimStringFields(draft: EntityPayload, keys: readonly string[]): EntityPayload | null {
  let changed = false;
  const next: Record<string, unknown> = { ...draft };
  for (const key of keys) {
    const val = draft[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed !== val) {
        next[key] = trimmed;
        changed = true;
      }
    }
  }
  return changed ? next : null;
}

function preparePersonSubmitDraft(draft: EntityPayload): EntityPayload | null {
  const isLiving = Boolean(draft['is_living']);
  const birthRaw = asString(draft['birth_edtf']);
  const deathRaw = asString(draft['death_edtf']);
  const birthParsed = parseNaturalHistoricalDate(birthRaw);
  const deathParsed = isLiving ? parseNaturalHistoricalDate('') : parseNaturalHistoricalDate(deathRaw);
  const nextBirth =
    birthParsed.status === 'valid' || birthParsed.status === 'suggestion'
      ? birthParsed.normalized
      : birthRaw.trim();
  const nextDeath = isLiving
    ? ''
    : deathParsed.status === 'valid' || deathParsed.status === 'suggestion'
      ? deathParsed.normalized
      : deathRaw.trim();

  const pronPrepared = preparePronunciationDraft(draft, isLiving);
  const withPron = pronPrepared ?? draft;
  const trimmedNames = trimStringFields(withPron, ['given_name', 'surname', 'full_name']);
  const base = trimmedNames ?? withPron;

  if (nextBirth === birthRaw && nextDeath === deathRaw && pronPrepared === null && trimmedNames === null) {
    return null;
  }
  return {
    ...base,
    ...(nextBirth !== birthRaw ? { birth_edtf: nextBirth } : {}),
    ...(nextDeath !== deathRaw ? { death_edtf: nextDeath } : {}),
  };
}

function preparePlaceSubmitDraft(draft: EntityPayload): EntityPayload | null {
  const pronPrepared = preparePronunciationDraft(draft, false);
  const withPron = pronPrepared ?? draft;
  const trimmed = trimStringFields(withPron, ['name', 'full_name', 'summary']);
  const base = trimmed ?? withPron;
  let coordChanged = false;
  const next: Record<string, unknown> = { ...base };
  for (const axis of ['lat', 'lng'] as const) {
    if (typeof base[axis] === 'string') {
      const parsed = parseDecimalCoordinate(base[axis], axis);
      if (parsed.ok) {
        next[axis] = parsed.value;
        coordChanged = true;
      }
    }
  }
  if (pronPrepared === null && trimmed === null && !coordChanged) {
    return null;
  }
  return next;
}

export function checkPlaceDraftCoordinates(draft: EntityPayload): string | null {
  const latRaw = asString(draft['lat'] ?? 0);
  const latParsed = parseDecimalCoordinate(latRaw, 'lat');
  if (!latParsed.ok) {
    return latParsed.error;
  }
  const lngRaw = asString(draft['lng'] ?? 0);
  const lngParsed = parseDecimalCoordinate(lngRaw, 'lng');
  if (!lngParsed.ok) {
    return lngParsed.error;
  }
  return null;
}

export const FALLBACK_EDIT_FORM_ENTRY: EntityEditFormEntry = {
  Fields: JsonFallbackEditFields,
};

export const ENTITY_EDIT_FORM_REGISTRY: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>> = {
  person: {
    Fields: PersonEditFields,
    pronunciationEntityType: 'person',
    supportsPronunciation: (draft) => !draft?.['is_living'] && asString(draft?.['full_name']) !== 'Living',
    getPronunciationPreviewLabel: (draft, title, entityId) =>
      asString(draft['full_name']) || title || entityId,
    prepareSubmitDraft: preparePersonSubmitDraft,
  },
  place: {
    Fields: PlaceEditFields,
    pronunciationEntityType: 'place',
    supportsPronunciation: () => true,
    getPronunciationPreviewLabel: (draft, title, entityId) =>
      asString(draft['name']) || asString(draft['full_name']) || title || entityId,
    prepareSubmitDraft: preparePlaceSubmitDraft,
  },
  event: {
    Fields: EventEditFields,
    prepareSubmitDraft: (draft) => trimStringFields(draft, ['title', 'edtf_date', 'summary']),
  },
  narrative: {
    Fields: NarrativeEditFields,
    prepareSubmitDraft: (draft) => trimStringFields(draft, ['title', 'body_md']),
  },
};

export function getEntityEditFormEntry(
  entityType: EntityType,
  overrides?: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>>
): EntityEditFormEntry {
  return overrides?.[entityType] ?? ENTITY_EDIT_FORM_REGISTRY[entityType] ?? FALLBACK_EDIT_FORM_ENTRY;
}
