import type { EntityPayload, EntityType, Person } from '@kinloom/core';
import { buildEntityId, deriveKinshipEdgeId } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import { buildFieldAriaProps } from '../../../lib/formValidation.js';
import { FieldError, RequiredMark } from '../../FormValidationPrimitives.js';
import formStyles from '../WikiForms.module.css';
import type {
  BuildCreatePayloadResult,
  CreatableKind,
  CreateEntityDraft,
  EntityCreateFieldProps,
  EntityCreateFormEntry,
} from './fieldTypes.js';
import {
  buildUniquePersonIdentity,
  parseDecimalCoordinate,
  parseKinshipRelation,
  slugify,
} from './fieldTypes.js';
import { PersonCreateFields } from './PersonCreateFields.js';
import { PlaceCreateFields } from './PlaceCreateFields.js';
import { checkVitalDateChronology, parseNaturalHistoricalDate } from './personFormAssist.js';

export { PersonCreateFields };

export function buildPersonCreatePayload(
  draft: CreateEntityDraft,
  people: readonly Person[],
  hasPrimarySource: boolean
): BuildCreatePayloadResult {
  const fullName = `${draft.givenName.trim()} ${draft.surname.trim()}`.trim();
  if (!fullName) {
    return { ok: false, error: 'Enter at least a given name or surname.' };
  }
  const birthParsed = parseNaturalHistoricalDate(draft.birthEdtf);
  if (birthParsed.status === 'invalid') {
    return { ok: false, error: `Birth date: ${birthParsed.hint ?? 'Enter a valid date.'}` };
  }
  const deathParsed = draft.isLiving
    ? parseNaturalHistoricalDate('')
    : parseNaturalHistoricalDate(draft.deathEdtf);
  if (!draft.isLiving && deathParsed.status === 'invalid') {
    return { ok: false, error: `Death date: ${deathParsed.hint ?? 'Enter a valid date.'}` };
  }
  const chronologyError = checkVitalDateChronology(
    birthParsed.normalized,
    deathParsed.normalized,
    draft.isLiving
  );
  if (chronologyError) {
    return { ok: false, error: chronologyError };
  }
  const { id: entityId, slug } = buildUniquePersonIdentity(fullName, people);
  const payload: EntityPayload = {
    id: entityId,
    slug,
    full_name: fullName,
    given_name: draft.givenName.trim() || fullName,
    surname: draft.surname.trim(),
    alt_names: [],
    sex: draft.sex,
    is_living: draft.isLiving,
    lineage_group: draft.lineageGroup,
    birth_edtf: birthParsed.normalized,
    death_edtf: draft.isLiving ? '' : deathParsed.normalized,
    portrait_url: null,
    has_primary_source: hasPrimarySource,
  };
  return { ok: true, entityId, payload };
}

const EventCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  people,
  places,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const titleErrorId = useId();
  const [titleTouched, setTitleTouched] = useState(false);
  const showTitleError = (titleTouched || showErrors) && !draft.eventTitle.trim();

  return (
    <div className={cx(uiStyles, 'wiki-field-grid')}>
      <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Event title</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          data-autofocus-primary="true"
          enterKeyHint="next"
          aria-invalid={showTitleError ? 'true' : undefined}
          aria-describedby={showTitleError ? titleErrorId : undefined}
          value={draft.eventTitle}
          onChange={(e) => {
            updateDraft('eventTitle', e.target.value);
          }}
          onBlur={() => {
            setTitleTouched(true);
          }}
        />
        {showTitleError && (
          <span id={titleErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            Enter an event title.
          </span>
        )}
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Date</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          placeholder="1880-06"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          value={draft.eventDate}
          onChange={(e) => {
            updateDraft('eventDate', e.target.value);
          }}
        />
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Primary person</span>
        <select
          className={cx(uiStyles, 'wiki-input')}
          value={draft.eventPersonId}
          onChange={(e) => {
            updateDraft('eventPersonId', e.target.value);
          }}
        >
          <option value="">None selected</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
        </select>
      </label>
      <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Place</span>
        <select
          className={cx(uiStyles, 'wiki-input')}
          value={draft.eventPlaceId}
          onChange={(e) => {
            updateDraft('eventPlaceId', e.target.value);
          }}
        >
          <option value="">Unrecorded place</option>
          {places.map((pl) => (
            <option key={pl.id} value={pl.id}>
              {pl.full_name}
            </option>
          ))}
        </select>
      </label>
      <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Summary</span>
        <textarea
          className={cx(uiStyles, 'wiki-textarea')}
          rows={3}
          value={draft.eventSummary}
          onChange={(e) => {
            updateDraft('eventSummary', e.target.value);
          }}
        />
      </label>
    </div>
  );
};

function resolveKinshipFieldErrors(
  draft: CreateEntityDraft,
  showFromError: boolean,
  showToError: boolean
): { readonly fromError: string | null; readonly toError: string | null } {
  const fromError = showFromError && !draft.fromPersonId ? 'Choose the first person for this link.' : null;
  let toError: string | null = null;
  if (showToError) {
    if (!draft.toPersonId) {
      toError = 'Choose the second person for this link.';
    } else if (draft.fromPersonId === draft.toPersonId) {
      toError = 'Choose two distinct people for the kinship link.';
    }
  }
  return { fromError, toError };
}

const KinshipCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  people,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const fromSelectId = useId();
  const toSelectId = useId();
  const fromErrorId = useId();
  const toErrorId = useId();
  const [fromTouched, setFromTouched] = useState(false);
  const [toTouched, setToTouched] = useState(false);
  const { fromError, toError } = resolveKinshipFieldErrors(
    draft,
    fromTouched || showErrors,
    toTouched || showErrors
  );

  return (
    <div className={cx(uiStyles, 'wiki-field-grid')}>
      <div className={cx(uiStyles, 'wiki-field')}>
        <label htmlFor={fromSelectId} className={cx(uiStyles, 'wiki-field-label')}>
          From person <RequiredMark />
        </label>
        <select
          id={fromSelectId}
          required
          className={cx(uiStyles, 'wiki-input')}
          value={draft.fromPersonId}
          {...buildFieldAriaProps({ errorId: fromErrorId, hasError: Boolean(fromError) })}
          onChange={(e) => {
            updateDraft('fromPersonId', e.target.value);
          }}
          onBlur={() => {
            setFromTouched(true);
          }}
        >
          <option value="">Choose person…</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
        </select>
        <FieldError
          as="span"
          id={fromErrorId}
          message={fromError}
          className={cx(uiStyles, 'wiki-field-error')}
        />
      </div>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Relationship</span>
        <select
          className={cx(uiStyles, 'wiki-input')}
          value={draft.relation}
          onChange={(e) => {
            updateDraft('relation', parseKinshipRelation(e.target.value));
          }}
        >
          <option value="parent">is parent of</option>
          <option value="spouse">is spouse of</option>
          <option value="child">is child of</option>
        </select>
      </label>
      <div className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <label htmlFor={toSelectId} className={cx(uiStyles, 'wiki-field-label')}>
          To person <RequiredMark />
        </label>
        <select
          id={toSelectId}
          required
          className={cx(uiStyles, 'wiki-input')}
          value={draft.toPersonId}
          {...buildFieldAriaProps({ errorId: toErrorId, hasError: Boolean(toError) })}
          onChange={(e) => {
            updateDraft('toPersonId', e.target.value);
          }}
          onBlur={() => {
            setToTouched(true);
          }}
        >
          <option value="">Choose person…</option>
          {people
            .filter((p) => p.id !== draft.fromPersonId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
        </select>
        <FieldError as="span" id={toErrorId} message={toError} className={cx(uiStyles, 'wiki-field-error')} />
      </div>
    </div>
  );
};

export const LinkExistingRelativeFields: React.FC<{
  readonly linkHint: string;
  readonly existingQuery: string;
  readonly existingPersonId: string;
  readonly selectedPerson?: Person | undefined;
  readonly candidates: readonly Person[];
  readonly showErrors?: boolean | undefined;
  readonly uiStyles?: Readonly<Record<string, string>>;
  readonly onQueryChange: (value: string) => void;
  readonly onPersonIdChange: (value: string) => void;
}> = ({
  linkHint,
  existingQuery,
  existingPersonId,
  selectedPerson,
  candidates,
  showErrors = false,
  uiStyles = formStyles,
  onQueryChange,
  onPersonIdChange,
}) => {
  const existingErrorId = useId();
  const options =
    selectedPerson && !candidates.some((p) => p.id === selectedPerson.id)
      ? [selectedPerson, ...candidates]
      : candidates;
  const showSelectError = showErrors && !existingPersonId;

  return (
    <div className={cx(uiStyles, 'wiki-field-grid')}>
      <p className={cx(uiStyles, 'wiki-relative-hint wiki-field-full')}>{linkHint}</p>
      <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Filter people by name (optional)</span>
        <input
          type="search"
          className={cx(uiStyles, 'wiki-input')}
          placeholder="Type a name…"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          data-autofocus-primary="true"
          value={existingQuery}
          onChange={(e) => {
            onQueryChange(e.target.value);
          }}
        />
        {existingQuery.trim().length > 0 && (
          <span className={cx(uiStyles, 'wiki-field-helper')} role="status">
            {candidates.length === 0
              ? `No people match “${existingQuery.trim()}”. Clear the filter or switch to Create new person.`
              : `${candidates.length} matching ${candidates.length === 1 ? 'person' : 'people'}`}
          </span>
        )}
      </label>
      <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Existing person</span>
        <select
          className={cx(uiStyles, 'wiki-input')}
          aria-invalid={showSelectError ? 'true' : undefined}
          aria-describedby={showSelectError ? existingErrorId : undefined}
          value={existingPersonId}
          onChange={(e) => {
            onPersonIdChange(e.target.value);
          }}
        >
          <option value="">Choose person…</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name} ({p.birth_year || '?'}–{p.death_year || (p.is_living ? 'Living' : '?')})
            </option>
          ))}
        </select>
        {showSelectError && (
          <span id={existingErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            Choose an existing person to link.
          </span>
        )}
      </label>
    </div>
  );
};

export const CREATABLE_KIND_ORDER: readonly CreatableKind[] = ['person', 'event', 'place', 'kinship_edge'];

export const ENTITY_CREATE_FORM_REGISTRY: Readonly<Record<CreatableKind, EntityCreateFormEntry>> = {
  person: {
    kind: 'person',
    tabLabel: 'Person',
    Fields: PersonCreateFields,
    validateAndBuild: (draft, ctx) => buildPersonCreatePayload(draft, ctx.people, ctx.hasPrimarySource),
  },
  event: {
    kind: 'event',
    tabLabel: 'Event',
    Fields: EventCreateFields,
    validateAndBuild: (draft, ctx) => {
      if (!draft.eventTitle.trim()) {
        return { ok: false, error: 'Enter an event title.' };
      }
      const slug = slugify(draft.eventTitle);
      const entityId = buildEntityId(
        'event',
        `${draft.eventDate.trim().slice(0, 4) || 'undated'}_${slug.replaceAll('-', '_')}`
      );
      const payload: EntityPayload = {
        id: entityId,
        title: draft.eventTitle.trim(),
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: draft.eventDate.trim(),
        place_id: draft.eventPlaceId || null,
        summary: draft.eventSummary.trim(),
        participants: draft.eventPersonId ? [{ person_id: draft.eventPersonId, role: 'principal' }] : [],
        sources: [],
        has_primary_source: ctx.hasPrimarySource,
      };
      return { ok: true, entityId, payload };
    },
  },
  place: {
    kind: 'place',
    tabLabel: 'Place',
    Fields: PlaceCreateFields,
    validateAndBuild: (draft, ctx) => {
      if (!draft.placeName.trim()) {
        return { ok: false, error: 'Enter a place name.' };
      }
      const latParsed = parseDecimalCoordinate(draft.placeLat, 'lat');
      const lngParsed = parseDecimalCoordinate(draft.placeLng, 'lng');
      const slug = slugify(draft.placeFullName.trim() || draft.placeName.trim());
      const entityId = buildEntityId('place', slug.replaceAll('-', '_'));
      const payload: EntityPayload = {
        id: entityId,
        slug,
        name: draft.placeName.trim(),
        full_name: draft.placeFullName.trim() || draft.placeName.trim(),
        place_type: 'town',
        parent_id: null,
        lat: latParsed.ok ? latParsed.value : 0,
        lng: lngParsed.ok ? lngParsed.value : 0,
        has_primary_source: ctx.hasPrimarySource,
      };
      return { ok: true, entityId, payload };
    },
  },
  kinship_edge: {
    kind: 'kinship_edge',
    tabLabel: 'Family Link',
    Fields: KinshipCreateFields,
    validateAndBuild: (draft) => {
      if (!draft.fromPersonId || !draft.toPersonId || draft.fromPersonId === draft.toPersonId) {
        return { ok: false, error: 'Choose two distinct people for the kinship link.' };
      }
      const edge = { from: draft.fromPersonId, to: draft.toPersonId, relation: draft.relation };
      return { ok: true, entityId: deriveKinshipEdgeId(edge), payload: edge };
    },
  },
};

export function resolveCreateFormRegistry(
  overrides?: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>
): {
  readonly order: readonly EntityType[];
  readonly entries: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>;
} {
  if (!overrides || Object.keys(overrides).length === 0) {
    return { order: CREATABLE_KIND_ORDER, entries: ENTITY_CREATE_FORM_REGISTRY };
  }
  const merged: Partial<Record<EntityType, EntityCreateFormEntry>> = {
    ...ENTITY_CREATE_FORM_REGISTRY,
    ...overrides,
  };
  const order: EntityType[] = [...CREATABLE_KIND_ORDER];
  const seen = new Set<EntityType>(order);
  for (const key of Object.keys(overrides) as EntityType[]) {
    if (overrides[key] && !seen.has(key)) {
      seen.add(key);
      order.push(key);
    }
  }
  return { order, entries: merged };
}
