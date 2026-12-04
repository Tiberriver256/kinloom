import { type EntityPayload, EntityPayloadSchema, type EntityType } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import { cleanPronunciation } from '../pronunciation/pronunciationDraft.js';
import formStyles from '../WikiForms.module.css';
import type { EntityEditFieldProps, EntityEditFormEntry } from './fieldTypes.js';
import {
  asString,
  asStringArray,
  PERSON_LINEAGE_OPTIONS,
  PERSON_SEX_OPTIONS,
  parseDecimalCoordinate,
  parsePersonLineageGroup,
  parsePersonSex,
} from './fieldTypes.js';
import {
  checkVitalDateChronology,
  computeSyncedFullName,
  parseNaturalHistoricalDate,
} from './personFormAssist.js';

const PersonEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  showErrors = false,
  uiStyles = formStyles,
  updateField,
  replaceDraft,
}) => {
  const fullNameId = useId();
  const nameErrorId = useId();
  const livingGroupName = useId();
  const birthHintId = useId();
  const birthFeedbackId = useId();
  const deathHintId = useId();
  const deathFeedbackId = useId();
  const altNamesHintId = useId();
  const chronologyId = useId();
  const [birthTouched, setBirthTouched] = useState(false);
  const [deathTouched, setDeathTouched] = useState(false);
  const [stashedDeath, setStashedDeath] = useState('');

  const givenName = asString(draft['given_name']);
  const surname = asString(draft['surname']);
  const fullName = asString(draft['full_name']);
  const birthEdtf = asString(draft['birth_edtf']);
  const deathEdtf = asString(draft['death_edtf']);
  const altNames = asStringArray(draft['alt_names']);
  const isLiving = Boolean(draft['is_living']);
  const sex = parsePersonSex(asString(draft['sex']));
  const lineageGroup = parsePersonLineageGroup(asString(draft['lineage_group']));

  const altNamesSerialized = altNames.join(', ');
  const [altNamesText, setAltNamesText] = useState(altNamesSerialized);
  const lastCommittedAltRef = useRef(altNamesSerialized);

  useEffect(() => {
    if (altNamesSerialized !== lastCommittedAltRef.current) {
      setAltNamesText(altNamesSerialized);
      lastCommittedAltRef.current = altNamesSerialized;
    }
  }, [altNamesSerialized]);

  const birthParsed = parseNaturalHistoricalDate(birthEdtf);
  const deathParsed = parseNaturalHistoricalDate(deathEdtf);
  const chronologyWarning = checkVitalDateChronology(birthEdtf, deathEdtf, isLiving);
  const hasAnyName = Boolean(fullName.trim() || givenName.trim() || surname.trim());
  const showNameError = showErrors && !hasAnyName;
  const showBirthInvalid = (birthTouched || showErrors) && birthParsed.status === 'invalid';
  const showDeathInvalid = (deathTouched || showErrors) && deathParsed.status === 'invalid';
  const showBirthFeedback =
    birthParsed.status === 'valid' || birthParsed.status === 'suggestion' || showBirthInvalid;
  const showDeathFeedback =
    deathParsed.status === 'valid' || deathParsed.status === 'suggestion' || showDeathInvalid;

  const combinedName = `${givenName.trim()} ${surname.trim()}`.trim();
  const isCustomFullName = Boolean(combinedName && fullName.trim() && fullName.trim() !== combinedName);

  const handleGivenChange = (nextGiven: string): void => {
    const syncedFull = computeSyncedFullName(givenName, surname, fullName, nextGiven, surname);
    replaceDraft({
      ...draft,
      given_name: nextGiven,
      ...(syncedFull !== null ? { full_name: syncedFull } : {}),
    });
  };

  const handleSurnameChange = (nextSurname: string): void => {
    const syncedFull = computeSyncedFullName(givenName, surname, fullName, givenName, nextSurname);
    replaceDraft({
      ...draft,
      surname: nextSurname,
      ...(syncedFull !== null ? { full_name: syncedFull } : {}),
    });
  };

  const handleToggleLiving = (nextLiving: boolean): void => {
    if (nextLiving) {
      if (deathEdtf.trim()) {
        setStashedDeath(deathEdtf);
      }
      replaceDraft({
        ...draft,
        is_living: true,
        death_edtf: '',
      });
      return;
    }
    replaceDraft({
      ...draft,
      is_living: false,
      death_edtf: deathEdtf.trim() ? deathEdtf : stashedDeath,
    });
  };

  const handleAltNamesChange = (raw: string): void => {
    setAltNamesText(raw);
    const list = Array.from(
      new Set(
        raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
    lastCommittedAltRef.current = list.join(', ');
    updateField('alt_names', list);
  };

  const handleRemoveAltName = (index: number): void => {
    const next = altNames.filter((_, i) => i !== index);
    const serialized = next.join(', ');
    lastCommittedAltRef.current = serialized;
    setAltNamesText(serialized);
    updateField('alt_names', next);
  };

  return (
    <div className={cx(uiStyles, 'wiki-person-sections')}>
      <div className={cx(uiStyles, 'wiki-field-grid')}>
        <label className={cx(uiStyles, 'wiki-field')}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Given name</span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            autoComplete="given-name"
            autoCapitalize="words"
            enterKeyHint="next"
            data-autofocus-primary="true"
            aria-invalid={showNameError ? 'true' : undefined}
            aria-describedby={showNameError ? nameErrorId : undefined}
            value={givenName}
            onChange={(e) => {
              handleGivenChange(e.target.value);
            }}
            disabled={isBusy}
          />
        </label>
        <label className={cx(uiStyles, 'wiki-field')}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Surname</span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            autoComplete="family-name"
            autoCapitalize="words"
            enterKeyHint="next"
            aria-invalid={showNameError ? 'true' : undefined}
            aria-describedby={showNameError ? nameErrorId : undefined}
            value={surname}
            onChange={(e) => {
              handleSurnameChange(e.target.value);
            }}
            disabled={isBusy}
          />
        </label>
        <div className={cx(uiStyles, 'wiki-field wiki-field-full')}>
          <div className={cx(uiStyles, 'wiki-field-label-row')}>
            <label htmlFor={fullNameId} className={cx(uiStyles, 'wiki-field-label')}>
              Full name (display)
            </label>
            {isCustomFullName ? (
              <button
                type="button"
                className={cx(uiStyles, 'wiki-sync-reset-btn')}
                disabled={isBusy}
                onClick={() => {
                  updateField('full_name', combinedName);
                }}
              >
                Custom · Reset to {combinedName}
              </button>
            ) : (
              <span className={cx(uiStyles, 'wiki-sync-pill')}>Auto-synced</span>
            )}
          </div>
          <input
            id={fullNameId}
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            autoCapitalize="words"
            enterKeyHint="next"
            aria-invalid={showNameError ? 'true' : undefined}
            aria-describedby={showNameError ? nameErrorId : undefined}
            value={fullName}
            onChange={(e) => {
              updateField('full_name', e.target.value);
            }}
            disabled={isBusy}
          />
          {showNameError && (
            <span id={nameErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
              Enter a name before saving.
            </span>
          )}
        </div>

        <fieldset className={cx(uiStyles, 'wiki-citation-fieldset wiki-field-full')}>
          <legend className={cx(uiStyles, 'wiki-field-label')}>Living status</legend>
          <div className={cx(uiStyles, 'wiki-status-segment')}>
            <label className={cx(uiStyles, `wiki-status-seg-btn${!isLiving ? ' is-active' : ''}`)}>
              <input
                type="radio"
                name={livingGroupName}
                className="sr-only"
                checked={!isLiving}
                disabled={isBusy}
                onChange={() => {
                  handleToggleLiving(false);
                }}
              />
              Deceased ancestor
            </label>
            <label className={cx(uiStyles, `wiki-status-seg-btn${isLiving ? ' is-active is-living' : ''}`)}>
              <input
                type="radio"
                name={livingGroupName}
                className="sr-only"
                checked={isLiving}
                disabled={isBusy}
                onChange={() => {
                  handleToggleLiving(true);
                }}
              />
              Living person
            </label>
          </div>
          <div role="status" aria-live="polite">
            {isLiving && (
              <div className={cx(uiStyles, 'wiki-privacy-shield')} data-testid="living-privacy-shield">
                <strong>Privacy Shield active:</strong> Portraits, street addresses, and exact birth dates
                stay hidden from public views — only invited family editors can see them.
                {Boolean(stashedDeath) && <> Saving as living will clear the recorded death date.</>}
              </div>
            )}
          </div>
        </fieldset>

        <label className={cx(uiStyles, `wiki-field${isLiving ? ' wiki-field-full' : ''}`)}>
          <span className={cx(uiStyles, 'wiki-field-label')}>Birth date (optional)</span>
          <span id={birthHintId} className={cx(uiStyles, 'wiki-field-helper')}>
            {isLiving ? 'Year or month (hidden from public views).' : 'Year, full date, or “about 1850”.'}
          </span>
          <input
            type="text"
            className={cx(uiStyles, 'wiki-input')}
            placeholder={isLiving ? '1984' : '1850'}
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
            value={birthEdtf}
            onChange={(e) => {
              updateField('birth_edtf', e.target.value);
            }}
            onBlur={() => {
              setBirthTouched(true);
            }}
            disabled={isBusy}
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

        {!isLiving && (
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
              value={deathEdtf}
              onChange={(e) => {
                updateField('death_edtf', e.target.value);
              }}
              onBlur={() => {
                setDeathTouched(true);
              }}
              disabled={isBusy}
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

        <div className={cx(uiStyles, 'wiki-field wiki-field-full')}>
          <label className={cx(uiStyles, 'wiki-field')}>
            <span className={cx(uiStyles, 'wiki-field-label')}>Nicknames or maiden names (optional)</span>
            <span id={altNamesHintId} className={cx(uiStyles, 'wiki-field-helper')}>
              Separate multiple names with commas. Enter a birth surname if known, or leave blank rather than
              writing “Unknown” or “UNK”.
            </span>
            <input
              type="text"
              className={cx(uiStyles, 'wiki-input')}
              placeholder="Abe, Honest Abe"
              autoCapitalize="words"
              enterKeyHint="next"
              aria-describedby={altNamesHintId}
              value={altNamesText}
              onChange={(e) => {
                handleAltNamesChange(e.target.value);
              }}
              onBlur={() => {
                setAltNamesText(altNames.join(', '));
              }}
              disabled={isBusy}
            />
          </label>
          {altNames.length > 0 && (
            <div className={cx(uiStyles, 'wiki-alt-name-chips')} role="group" aria-label="Alternate names">
              {altNames.map((name, idx) => (
                <span key={name} className={cx(uiStyles, 'wiki-alt-name-chip')}>
                  <span>{name}</span>
                  <button
                    type="button"
                    className={cx(uiStyles, 'wiki-alt-name-chip-remove')}
                    aria-label={`Remove ${name}`}
                    disabled={isBusy}
                    onClick={() => {
                      handleRemoveAltName(idx);
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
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
              value={sex}
              disabled={isBusy}
              onChange={(e) => {
                updateField('sex', parsePersonSex(e.target.value));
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
              value={lineageGroup}
              disabled={isBusy}
              onChange={(e) => {
                updateField('lineage_group', parsePersonLineageGroup(e.target.value));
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

const PlaceEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  showErrors = false,
  uiStyles = formStyles,
  updateField,
}) => {
  const latErrorId = useId();
  const lngErrorId = useId();
  const [latTouched, setLatTouched] = useState(false);
  const [lngTouched, setLngTouched] = useState(false);

  const externalLatStr = asString(draft['lat'] ?? 0);
  const externalLngStr = asString(draft['lng'] ?? 0);
  const [latText, setLatText] = useState(externalLatStr);
  const [lngText, setLngText] = useState(externalLngStr);
  const lastCommittedLatRef = useRef<unknown>(draft['lat']);
  const lastCommittedLngRef = useRef<unknown>(draft['lng']);

  useEffect(() => {
    if (draft['lat'] !== lastCommittedLatRef.current) {
      lastCommittedLatRef.current = draft['lat'];
      setLatText(asString(draft['lat'] ?? 0));
    }
  }, [draft]);

  useEffect(() => {
    if (draft['lng'] !== lastCommittedLngRef.current) {
      lastCommittedLngRef.current = draft['lng'];
      setLngText(asString(draft['lng'] ?? 0));
    }
  }, [draft]);

  const latParsed = parseDecimalCoordinate(latText, 'lat');
  const lngParsed = parseDecimalCoordinate(lngText, 'lng');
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
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Latitude</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          placeholder="e.g. 42.87"
          className={cx(uiStyles, 'wiki-input')}
          aria-invalid={showLatError ? 'true' : undefined}
          aria-describedby={showLatError ? latErrorId : undefined}
          value={latText}
          onChange={(e) => {
            const raw = e.target.value;
            setLatText(raw);
            const parsed = parseDecimalCoordinate(raw, 'lat');
            const nextVal = parsed.ok ? parsed.value : raw;
            lastCommittedLatRef.current = nextVal;
            updateField('lat', nextVal);
          }}
          onBlur={() => {
            setLatTouched(true);
            if (latParsed.ok) {
              setLatText(String(latParsed.value));
            }
          }}
          disabled={isBusy}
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
          placeholder="e.g. -85.86"
          className={cx(uiStyles, 'wiki-input')}
          aria-invalid={showLngError ? 'true' : undefined}
          aria-describedby={showLngError ? lngErrorId : undefined}
          value={lngText}
          onChange={(e) => {
            const raw = e.target.value;
            setLngText(raw);
            const parsed = parseDecimalCoordinate(raw, 'lng');
            const nextVal = parsed.ok ? parsed.value : raw;
            lastCommittedLngRef.current = nextVal;
            updateField('lng', nextVal);
          }}
          onBlur={() => {
            setLngTouched(true);
            if (lngParsed.ok) {
              setLngText(String(lngParsed.value));
            }
          }}
          disabled={isBusy}
        />
        {showLngError && !lngParsed.ok && (
          <span id={lngErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            {lngParsed.error}
          </span>
        )}
      </label>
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
};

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
