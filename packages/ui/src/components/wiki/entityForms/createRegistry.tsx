import type { EntityPayload, EntityType, Person } from '@kinloom/core';
import { buildEntityId, deriveKinshipEdgeId } from '@kinloom/core';
import type React from 'react';
import { useId, useRef, useState } from 'react';
import { cx } from '../../../lib/cx.js';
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
  PERSON_LINEAGE_OPTIONS,
  PERSON_SEX_OPTIONS,
  parseDecimalCoordinate,
  parseKinshipRelation,
  parsePersonLineageGroup,
  parsePersonSex,
  slugify,
} from './fieldTypes.js';
import { checkVitalDateChronology, parseNaturalHistoricalDate } from './personFormAssist.js';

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

export const PersonCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const livingGroupName = useId();
  const nameHintId = useId();
  const birthHintId = useId();
  const birthFeedbackId = useId();
  const deathHintId = useId();
  const deathFeedbackId = useId();
  const chronologyId = useId();
  const [birthTouched, setBirthTouched] = useState(false);
  const [deathTouched, setDeathTouched] = useState(false);
  const stashedDeathRef = useRef('');

  const birthParsed = parseNaturalHistoricalDate(draft.birthEdtf);
  const deathParsed = parseNaturalHistoricalDate(draft.deathEdtf);
  const chronologyWarning = checkVitalDateChronology(draft.birthEdtf, draft.deathEdtf, draft.isLiving);
  const hasAnyName = Boolean(draft.givenName.trim() || draft.surname.trim());
  const showNameError = showErrors && !hasAnyName;
  const showBirthInvalid = (birthTouched || showErrors) && birthParsed.status === 'invalid';
  const showDeathInvalid = (deathTouched || showErrors) && deathParsed.status === 'invalid';
  const showBirthFeedback =
    birthParsed.status === 'valid' || birthParsed.status === 'suggestion' || showBirthInvalid;
  const showDeathFeedback =
    deathParsed.status === 'valid' || deathParsed.status === 'suggestion' || showDeathInvalid;

  const handleToggleLiving = (living: boolean): void => {
    if (living) {
      if (draft.deathEdtf.trim()) {
        stashedDeathRef.current = draft.deathEdtf;
        updateDraft('deathEdtf', '');
      }
      updateDraft('isLiving', true);
      return;
    }
    if (!draft.deathEdtf.trim() && stashedDeathRef.current) {
      updateDraft('deathEdtf', stashedDeathRef.current);
    }
    updateDraft('isLiving', false);
  };

  return (
    <div className={cx(uiStyles, 'wiki-person-sections')}>
      <div className={cx(uiStyles, 'wiki-field-grid')}>
        <label className={cx(uiStyles, 'wiki-field')}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Given name</span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            placeholder="Martha"
            autoComplete="given-name"
            autoCapitalize="words"
            enterKeyHint="next"
            data-autofocus-primary="true"
            aria-invalid={showNameError ? 'true' : undefined}
            aria-describedby={nameHintId}
            value={draft.givenName}
            onChange={(e) => {
              updateDraft('givenName', e.target.value);
            }}
          />
        </label>
        <label className={cx(uiStyles, 'wiki-field')}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Surname</span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            placeholder="Stout"
            autoComplete="family-name"
            autoCapitalize="words"
            enterKeyHint="next"
            aria-invalid={showNameError ? 'true' : undefined}
            aria-describedby={nameHintId}
            value={draft.surname}
            onChange={(e) => {
              updateDraft('surname', e.target.value);
            }}
          />
        </label>
        <span
          id={nameHintId}
          className={cx(
            uiStyles,
            showNameError ? 'wiki-field-error wiki-field-full' : 'wiki-field-helper wiki-field-full'
          )}
          role={showNameError ? 'alert' : undefined}
        >
          Enter at least a given name or surname. Use a birth surname when known, or leave blank if
          undiscovered.
        </span>

        <fieldset className={cx(uiStyles, 'wiki-citation-fieldset wiki-field-full')}>
          <legend className={cx(uiStyles, 'wiki-field-label')}>Living status</legend>
          <div className={cx(uiStyles, 'wiki-status-segment')}>
            <label className={cx(uiStyles, `wiki-status-seg-btn${!draft.isLiving ? ' is-active' : ''}`)}>
              <input
                type="radio"
                name={livingGroupName}
                className="sr-only"
                checked={!draft.isLiving}
                onChange={() => {
                  handleToggleLiving(false);
                }}
              />
              Deceased ancestor
            </label>
            <label
              className={cx(uiStyles, `wiki-status-seg-btn${draft.isLiving ? ' is-active is-living' : ''}`)}
            >
              <input
                type="radio"
                name={livingGroupName}
                className="sr-only"
                checked={draft.isLiving}
                onChange={() => {
                  handleToggleLiving(true);
                }}
              />
              Living person
            </label>
          </div>
          <div role="status" aria-live="polite">
            {draft.isLiving && (
              <div className={cx(uiStyles, 'wiki-privacy-shield')} data-testid="living-privacy-shield">
                <strong>Privacy Shield active:</strong> Portraits, street addresses, and exact birth dates
                stay hidden from public views — only invited family editors can see them. You can leave the
                birth date blank if you prefer.
              </div>
            )}
          </div>
        </fieldset>

        <label className={cx(uiStyles, `wiki-field${draft.isLiving ? ' wiki-field-full' : ''}`)}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Birth date (optional)</span>
          <span id={birthHintId} className={cx(uiStyles, 'wiki-field-helper')}>
            {draft.isLiving
              ? 'Year or month (hidden from public views).'
              : 'Year, full date, or “about 1842”.'}
          </span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            placeholder={draft.isLiving ? '1984' : '1845'}
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            aria-invalid={showBirthInvalid || chronologyWarning ? 'true' : undefined}
            aria-describedby={
              [
                birthHintId,
                showBirthFeedback ? birthFeedbackId : null,
                chronologyWarning ? chronologyId : null,
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
            value={draft.birthEdtf}
            onChange={(e) => {
              updateDraft('birthEdtf', e.target.value);
            }}
            onBlur={() => {
              setBirthTouched(true);
            }}
          />
          {!chronologyWarning && (birthParsed.status === 'valid' || birthParsed.status === 'suggestion') && (
            <span id={birthFeedbackId} className={cx(uiStyles, 'wiki-date-feedback is-valid')}>
              ✓ {birthParsed.humanLabel}
            </span>
          )}
          {showBirthInvalid && (
            <span id={birthFeedbackId} className={cx(uiStyles, 'wiki-date-feedback is-invalid')} role="alert">
              {birthParsed.hint}
            </span>
          )}
        </label>

        {!draft.isLiving && (
          <label className={cx(uiStyles, 'wiki-field')}>
            <span className={cx(uiStyles, 'wiki-field-label')}>Death date (optional)</span>
            <span id={deathHintId} className={cx(uiStyles, 'wiki-field-helper')}>
              Leave blank if unknown.
            </span>
            <input
              type="text"
              className={cx(uiStyles, 'wiki-input')}
              placeholder="1915"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              aria-invalid={showDeathInvalid || chronologyWarning ? 'true' : undefined}
              aria-describedby={
                [
                  deathHintId,
                  showDeathFeedback ? deathFeedbackId : null,
                  chronologyWarning ? chronologyId : null,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              value={draft.deathEdtf}
              onChange={(e) => {
                updateDraft('deathEdtf', e.target.value);
              }}
              onBlur={() => {
                setDeathTouched(true);
              }}
            />
            {!chronologyWarning &&
              (deathParsed.status === 'valid' || deathParsed.status === 'suggestion') && (
                <span id={deathFeedbackId} className={cx(uiStyles, 'wiki-date-feedback is-valid')}>
                  ✓ {deathParsed.humanLabel}
                </span>
              )}
            {showDeathInvalid && (
              <span
                id={deathFeedbackId}
                className={cx(uiStyles, 'wiki-date-feedback is-invalid')}
                role="alert"
              >
                {deathParsed.hint}
              </span>
            )}
          </label>
        )}

        {chronologyWarning && (
          <div
            id={chronologyId}
            className={cx(uiStyles, 'wiki-chronology-warning wiki-field-full')}
            role="alert"
          >
            {chronologyWarning}
          </div>
        )}
      </div>

      <details className={cx(uiStyles, 'wiki-optional-details')}>
        <summary className={cx(uiStyles, 'wiki-optional-summary')}>
          More details (optional — sex, family branch)
        </summary>
        <div className={cx(uiStyles, 'wiki-field-grid wiki-optional-grid')}>
          <label className={cx(uiStyles, 'wiki-field')}>
            <span className={cx(uiStyles, 'wiki-field-label')}>Sex (optional)</span>
            <select
              className={cx(uiStyles, 'wiki-input')}
              value={draft.sex}
              onChange={(e) => {
                updateDraft('sex', parsePersonSex(e.target.value));
              }}
            >
              {PERSON_SEX_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className={cx(uiStyles, 'wiki-field-helper')}>Helps match historical records.</span>
          </label>
          <label className={cx(uiStyles, 'wiki-field')}>
            <span className={cx(uiStyles, 'wiki-field-label')}>Family branch (optional)</span>
            <select
              className={cx(uiStyles, 'wiki-input')}
              value={draft.lineageGroup}
              onChange={(e) => {
                updateDraft('lineageGroup', parsePersonLineageGroup(e.target.value));
              }}
            >
              {PERSON_LINEAGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className={cx(uiStyles, 'wiki-field-helper')}>Groups branches of the family tree.</span>
          </label>
        </div>
      </details>
    </div>
  );
};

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

const PlaceCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const nameErrorId = useId();
  const latErrorId = useId();
  const lngErrorId = useId();
  const [nameTouched, setNameTouched] = useState(false);
  const [latTouched, setLatTouched] = useState(false);
  const [lngTouched, setLngTouched] = useState(false);

  const latParsed = parseDecimalCoordinate(draft.placeLat, 'lat');
  const lngParsed = parseDecimalCoordinate(draft.placeLng, 'lng');
  const showNameError = (nameTouched || showErrors) && !draft.placeName.trim();
  const showLatError = (latTouched || showErrors) && !latParsed.ok;
  const showLngError = (lngTouched || showErrors) && !lngParsed.ok;

  return (
    <div className={cx(uiStyles, 'wiki-field-grid')}>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Short name</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          data-autofocus-primary="true"
          enterKeyHint="next"
          aria-invalid={showNameError ? 'true' : undefined}
          aria-describedby={showNameError ? nameErrorId : undefined}
          value={draft.placeName}
          onChange={(e) => {
            updateDraft('placeName', e.target.value);
          }}
          onBlur={() => {
            setNameTouched(true);
          }}
        />
        {showNameError && (
          <span id={nameErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            Enter a place name.
          </span>
        )}
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Full hierarchical name</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          placeholder="Town, County, State, Country"
          enterKeyHint="next"
          value={draft.placeFullName}
          onChange={(e) => {
            updateDraft('placeFullName', e.target.value);
          }}
        />
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Latitude</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="e.g. 39.8283"
          className={cx(uiStyles, 'wiki-input')}
          aria-invalid={showLatError ? 'true' : undefined}
          aria-describedby={showLatError ? latErrorId : undefined}
          value={draft.placeLat}
          onChange={(e) => {
            updateDraft('placeLat', e.target.value);
          }}
          onBlur={() => {
            setLatTouched(true);
          }}
        />
        {showLatError && !latParsed.ok && (
          <span id={latErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            {latParsed.error}
          </span>
        )}
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Longitude</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="e.g. -98.5795"
          className={cx(uiStyles, 'wiki-input')}
          aria-invalid={showLngError ? 'true' : undefined}
          aria-describedby={showLngError ? lngErrorId : undefined}
          value={draft.placeLng}
          onChange={(e) => {
            updateDraft('placeLng', e.target.value);
          }}
          onBlur={() => {
            setLngTouched(true);
          }}
        />
        {showLngError && !lngParsed.ok && (
          <span id={lngErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            {lngParsed.error}
          </span>
        )}
      </label>
    </div>
  );
};

const KinshipCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  people,
  uiStyles = formStyles,
}) => (
  <div className={cx(uiStyles, 'wiki-field-grid')}>
    <label className={cx(uiStyles, 'wiki-field')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>From person</span>
      <select
        className={cx(uiStyles, 'wiki-input')}
        value={draft.fromPersonId}
        onChange={(e) => {
          updateDraft('fromPersonId', e.target.value);
        }}
      >
        <option value="">Choose person…</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.full_name}
          </option>
        ))}
      </select>
    </label>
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
    <label className={cx(uiStyles, 'wiki-field wiki-field-full')}>
      <span className={cx(uiStyles, 'wiki-field-label')}>To person</span>
      <select
        className={cx(uiStyles, 'wiki-input')}
        value={draft.toPersonId}
        onChange={(e) => {
          updateDraft('toPersonId', e.target.value);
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
    </label>
  </div>
);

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
