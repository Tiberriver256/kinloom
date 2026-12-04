import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import formStyles from '../WikiForms.module.css';
import type { EntityEditFieldProps } from './fieldTypes.js';
import {
  asString,
  asStringArray,
  PERSON_LINEAGE_OPTIONS,
  PERSON_SEX_OPTIONS,
  parsePersonLineageGroup,
  parsePersonSex,
} from './fieldTypes.js';
import {
  checkVitalDateChronology,
  computeSyncedFullName,
  type ParsedHistoricalDate,
  parseNaturalHistoricalDate,
} from './personFormAssist.js';

interface PersonEditVitalDateFieldProps {
  readonly label: string;
  readonly helperText: string;
  readonly placeholder: string;
  readonly value: string;
  readonly fullWidth: boolean;
  readonly parsed: ParsedHistoricalDate;
  readonly showInvalid: boolean;
  readonly chronologyWarning: string | null;
  readonly chronologyId: string;
  readonly isBusy: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
}

const PersonEditVitalDateField: React.FC<PersonEditVitalDateFieldProps> = ({
  label,
  helperText,
  placeholder,
  value,
  fullWidth,
  parsed,
  showInvalid,
  chronologyWarning,
  chronologyId,
  isBusy,
  uiStyles,
  onChange,
  onBlur,
}) => {
  const hintId = useId();
  const feedbackId = useId();
  const isValidOrSuggested = parsed.status === 'valid' || parsed.status === 'suggestion';
  const showFeedback = isValidOrSuggested || showInvalid;
  const describedBy =
    [hintId, showFeedback ? feedbackId : null, chronologyWarning ? chronologyId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <label className={cx(uiStyles, `wiki-field${fullWidth ? ' wiki-field-full' : ''}`)}>
      <span className={cx(uiStyles, 'wiki-field-label')}>{label}</span>
      <span id={hintId} className={cx(uiStyles, 'wiki-field-helper')}>
        {helperText}
      </span>
      <input
        type="text"
        className={cx(uiStyles, 'wiki-input')}
        placeholder={placeholder}
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
        aria-invalid={showInvalid || chronologyWarning ? 'true' : undefined}
        aria-describedby={describedBy}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        onBlur={onBlur}
        disabled={isBusy}
      />
      {!chronologyWarning && isValidOrSuggested && (
        <span id={feedbackId} className={cx(uiStyles, 'wiki-date-feedback is-valid')}>
          ✓ {parsed.humanLabel}
        </span>
      )}
      {showInvalid && (
        <span id={feedbackId} className={cx(uiStyles, 'wiki-date-feedback is-invalid')} role="alert">
          {parsed.hint}
        </span>
      )}
    </label>
  );
};

interface PersonEditNameSectionProps {
  readonly givenName: string;
  readonly surname: string;
  readonly fullName: string;
  readonly showNameError: boolean;
  readonly isBusy: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onGivenChange: (value: string) => void;
  readonly onSurnameChange: (value: string) => void;
  readonly onFullNameChange: (value: string) => void;
}

const PersonEditNameSection: React.FC<PersonEditNameSectionProps> = ({
  givenName,
  surname,
  fullName,
  showNameError,
  isBusy,
  uiStyles,
  onGivenChange,
  onSurnameChange,
  onFullNameChange,
}) => {
  const fullNameId = useId();
  const nameErrorId = useId();
  const combinedName = `${givenName.trim()} ${surname.trim()}`.trim();
  const isCustomFullName = Boolean(combinedName && fullName.trim() && fullName.trim() !== combinedName);
  const ariaInvalid = showNameError ? 'true' : undefined;
  const ariaDescribedBy = showNameError ? nameErrorId : undefined;

  return (
    <>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Given name</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          autoComplete="given-name"
          autoCapitalize="words"
          enterKeyHint="next"
          data-autofocus-primary="true"
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          value={givenName}
          onChange={(e) => {
            onGivenChange(e.target.value);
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
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          value={surname}
          onChange={(e) => {
            onSurnameChange(e.target.value);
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
                onFullNameChange(combinedName);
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
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          value={fullName}
          onChange={(e) => {
            onFullNameChange(e.target.value);
          }}
          disabled={isBusy}
        />
        {showNameError && (
          <span id={nameErrorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
            Enter a name before saving.
          </span>
        )}
      </div>
    </>
  );
};

interface PersonEditLivingSectionProps {
  readonly isLiving: boolean;
  readonly hasStashedDeath: boolean;
  readonly isBusy: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onToggleLiving: (nextLiving: boolean) => void;
}

const PersonEditLivingSection: React.FC<PersonEditLivingSectionProps> = ({
  isLiving,
  hasStashedDeath,
  isBusy,
  uiStyles,
  onToggleLiving,
}) => {
  const livingGroupName = useId();
  return (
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
              onToggleLiving(false);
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
              onToggleLiving(true);
            }}
          />
          Living person
        </label>
      </div>
      <div role="status" aria-live="polite">
        {isLiving && (
          <div className={cx(uiStyles, 'wiki-privacy-shield')} data-testid="living-privacy-shield">
            <strong>Privacy Shield active:</strong> Portraits, street addresses, and exact birth dates stay
            hidden from public views — only invited family editors can see them.
            {hasStashedDeath && <> Saving as living will clear the recorded death date.</>}
          </div>
        )}
      </div>
    </fieldset>
  );
};

interface PersonEditAltNamesSectionProps {
  readonly altNames: readonly string[];
  readonly isBusy: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChangeAltNames: (next: string[]) => void;
}

const PersonEditAltNamesSection: React.FC<PersonEditAltNamesSectionProps> = ({
  altNames,
  isBusy,
  uiStyles,
  onChangeAltNames,
}) => {
  const altNamesHintId = useId();
  const altNamesSerialized = altNames.join(', ');
  const [localEdit, setLocalEdit] = useState<{ baseSerialized: string; text: string } | null>(null);
  const altNamesText =
    localEdit !== null && localEdit.baseSerialized === altNamesSerialized
      ? localEdit.text
      : altNamesSerialized;

  const handleAltNamesChange = (raw: string): void => {
    const list = Array.from(
      new Set(
        raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
    setLocalEdit({ baseSerialized: list.join(', '), text: raw });
    onChangeAltNames(list);
  };

  const handleRemoveAltName = (index: number): void => {
    const next = altNames.filter((_, i) => i !== index);
    const serialized = next.join(', ');
    setLocalEdit({ baseSerialized: serialized, text: serialized });
    onChangeAltNames(next);
  };

  return (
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
            setLocalEdit({ baseSerialized: altNamesSerialized, text: altNamesSerialized });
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
  );
};

interface PersonEditOptionalDetailsProps {
  readonly sex: string;
  readonly lineageGroup: string;
  readonly isBusy: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly updateField: (key: string, value: unknown) => void;
}

const PersonEditOptionalDetails: React.FC<PersonEditOptionalDetailsProps> = ({
  sex,
  lineageGroup,
  isBusy,
  uiStyles,
  updateField,
}) => (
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
);

export const PersonEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  showErrors = false,
  uiStyles = formStyles,
  updateField,
  replaceDraft,
}) => {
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

  const birthParsed = parseNaturalHistoricalDate(birthEdtf);
  const deathParsed = parseNaturalHistoricalDate(deathEdtf);
  const chronologyWarning = checkVitalDateChronology(birthEdtf, deathEdtf, isLiving);
  const showNameError = showErrors && !fullName.trim() && !givenName.trim() && !surname.trim();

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
      replaceDraft({ ...draft, is_living: true, death_edtf: '' });
      return;
    }
    replaceDraft({
      ...draft,
      is_living: false,
      death_edtf: deathEdtf.trim() ? deathEdtf : stashedDeath,
    });
  };

  return (
    <div className={cx(uiStyles, 'wiki-person-sections')}>
      <div className={cx(uiStyles, 'wiki-field-grid')}>
        <PersonEditNameSection
          givenName={givenName}
          surname={surname}
          fullName={fullName}
          showNameError={showNameError}
          isBusy={isBusy}
          uiStyles={uiStyles}
          onGivenChange={handleGivenChange}
          onSurnameChange={handleSurnameChange}
          onFullNameChange={(val) => updateField('full_name', val)}
        />

        <PersonEditLivingSection
          isLiving={isLiving}
          hasStashedDeath={Boolean(stashedDeath)}
          isBusy={isBusy}
          uiStyles={uiStyles}
          onToggleLiving={handleToggleLiving}
        />

        <PersonEditVitalDateField
          label="Birth date (optional)"
          helperText={
            isLiving ? 'Year or month (hidden from public views).' : 'Year, full date, or “about 1850”.'
          }
          placeholder={isLiving ? '1984' : '1850'}
          value={birthEdtf}
          fullWidth={isLiving}
          parsed={birthParsed}
          showInvalid={(birthTouched || showErrors) && birthParsed.status === 'invalid'}
          chronologyWarning={chronologyWarning}
          chronologyId={chronologyId}
          isBusy={isBusy}
          uiStyles={uiStyles}
          onChange={(val) => updateField('birth_edtf', val)}
          onBlur={() => setBirthTouched(true)}
        />

        {!isLiving && (
          <PersonEditVitalDateField
            label="Death date (optional)"
            helperText="Leave blank if unknown."
            placeholder="1915"
            value={deathEdtf}
            fullWidth={false}
            parsed={deathParsed}
            showInvalid={(deathTouched || showErrors) && deathParsed.status === 'invalid'}
            chronologyWarning={chronologyWarning}
            chronologyId={chronologyId}
            isBusy={isBusy}
            uiStyles={uiStyles}
            onChange={(val) => updateField('death_edtf', val)}
            onBlur={() => setDeathTouched(true)}
          />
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

        <PersonEditAltNamesSection
          altNames={altNames}
          isBusy={isBusy}
          uiStyles={uiStyles}
          onChangeAltNames={(next) => updateField('alt_names', next)}
        />
      </div>

      <PersonEditOptionalDetails
        sex={sex}
        lineageGroup={lineageGroup}
        isBusy={isBusy}
        uiStyles={uiStyles}
        updateField={updateField}
      />
    </div>
  );
};
