import type React from 'react';
import { useId, useRef, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import formStyles from '../WikiForms.module.css';
import type { EntityCreateFieldProps } from './fieldTypes.js';
import {
  PERSON_LINEAGE_OPTIONS,
  PERSON_SEX_OPTIONS,
  parsePersonLineageGroup,
  parsePersonSex,
} from './fieldTypes.js';
import {
  checkVitalDateChronology,
  type ParsedHistoricalDate,
  parseNaturalHistoricalDate,
} from './personFormAssist.js';

interface VitalDateFieldProps {
  readonly label: string;
  readonly helperText: string;
  readonly placeholder: string;
  readonly value: string;
  readonly fullWidth: boolean;
  readonly parsed: ParsedHistoricalDate;
  readonly showInvalid: boolean;
  readonly chronologyWarning: string | null;
  readonly chronologyId: string;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
}

const VitalDateField: React.FC<VitalDateFieldProps> = ({
  label,
  helperText,
  placeholder,
  value,
  fullWidth,
  parsed,
  showInvalid,
  chronologyWarning,
  chronologyId,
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

interface PersonNameFieldsProps {
  readonly givenName: string;
  readonly surname: string;
  readonly showNameError: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChangeGivenName: (value: string) => void;
  readonly onChangeSurname: (value: string) => void;
}

const PersonNameFields: React.FC<PersonNameFieldsProps> = ({
  givenName,
  surname,
  showNameError,
  uiStyles,
  onChangeGivenName,
  onChangeSurname,
}) => {
  const nameHintId = useId();
  const ariaInvalid = showNameError ? 'true' : undefined;

  return (
    <>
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
          aria-invalid={ariaInvalid}
          aria-describedby={nameHintId}
          value={givenName}
          onChange={(e) => {
            onChangeGivenName(e.target.value);
          }}
        />
      </label>
      <label className={cx(uiStyles, 'wiki-field')}>
        <span className={cx(uiStyles, 'wiki-field-label')}>Surname</span>
        <input
          type="text"
          className={cx(uiStyles, 'wiki-input')}
          placeholder="Morgan"
          autoComplete="family-name"
          autoCapitalize="words"
          enterKeyHint="next"
          aria-invalid={ariaInvalid}
          aria-describedby={nameHintId}
          value={surname}
          onChange={(e) => {
            onChangeSurname(e.target.value);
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
    </>
  );
};

interface PersonLivingStatusFieldsetProps {
  readonly isLiving: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onToggleLiving: (living: boolean) => void;
}

const PersonLivingStatusFieldset: React.FC<PersonLivingStatusFieldsetProps> = ({
  isLiving,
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
            hidden from public views — only invited family editors can see them. You can leave the birth date
            blank if you prefer.
          </div>
        )}
      </div>
    </fieldset>
  );
};

const PersonOptionalDetails: React.FC<Pick<EntityCreateFieldProps, 'draft' | 'updateDraft' | 'uiStyles'>> = ({
  draft,
  updateDraft,
  uiStyles = formStyles,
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
);

export const PersonCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const chronologyId = useId();
  const [birthTouched, setBirthTouched] = useState(false);
  const [deathTouched, setDeathTouched] = useState(false);
  const stashedDeathRef = useRef('');

  const birthParsed = parseNaturalHistoricalDate(draft.birthEdtf);
  const deathParsed = parseNaturalHistoricalDate(draft.deathEdtf);
  const chronologyWarning = checkVitalDateChronology(draft.birthEdtf, draft.deathEdtf, draft.isLiving);
  const showNameError = showErrors && !draft.givenName.trim() && !draft.surname.trim();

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
        <PersonNameFields
          givenName={draft.givenName}
          surname={draft.surname}
          showNameError={showNameError}
          uiStyles={uiStyles}
          onChangeGivenName={(val) => updateDraft('givenName', val)}
          onChangeSurname={(val) => updateDraft('surname', val)}
        />

        <PersonLivingStatusFieldset
          isLiving={draft.isLiving}
          uiStyles={uiStyles}
          onToggleLiving={handleToggleLiving}
        />

        <VitalDateField
          label="Birth date (optional)"
          helperText={
            draft.isLiving ? 'Year or month (hidden from public views).' : 'Year, full date, or “about 1842”.'
          }
          placeholder={draft.isLiving ? '1984' : '1845'}
          value={draft.birthEdtf}
          fullWidth={draft.isLiving}
          parsed={birthParsed}
          showInvalid={(birthTouched || showErrors) && birthParsed.status === 'invalid'}
          chronologyWarning={chronologyWarning}
          chronologyId={chronologyId}
          uiStyles={uiStyles}
          onChange={(val) => updateDraft('birthEdtf', val)}
          onBlur={() => setBirthTouched(true)}
        />

        {!draft.isLiving && (
          <VitalDateField
            label="Death date (optional)"
            helperText="Leave blank if unknown."
            placeholder="1915"
            value={draft.deathEdtf}
            fullWidth={false}
            parsed={deathParsed}
            showInvalid={(deathTouched || showErrors) && deathParsed.status === 'invalid'}
            chronologyWarning={chronologyWarning}
            chronologyId={chronologyId}
            uiStyles={uiStyles}
            onChange={(val) => updateDraft('deathEdtf', val)}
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
      </div>

      <PersonOptionalDetails draft={draft} updateDraft={updateDraft} uiStyles={uiStyles} />
    </div>
  );
};
