import type React from 'react';
import { useId } from 'react';
import { cx } from '../../../lib/cx.js';
import type { PersonLineageGroup, PersonSex } from './fieldTypes.js';
import {
  PERSON_LINEAGE_OPTIONS,
  PERSON_SEX_OPTIONS,
  parsePersonLineageGroup,
  parsePersonSex,
} from './fieldTypes.js';
import type { ParsedHistoricalDate } from './personFormAssist.js';

export interface PersonVitalDateFieldProps {
  readonly label: string;
  readonly helperText: string;
  readonly placeholder: string;
  readonly value: string;
  readonly fullWidth: boolean;
  readonly parsed: ParsedHistoricalDate;
  readonly showInvalid: boolean;
  readonly chronologyWarning: string | null;
  readonly chronologyId: string;
  readonly disabled?: boolean | undefined;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
}

export const PersonVitalDateField: React.FC<PersonVitalDateFieldProps> = ({
  label,
  helperText,
  placeholder,
  value,
  fullWidth,
  parsed,
  showInvalid,
  chronologyWarning,
  chronologyId,
  disabled = false,
  uiStyles,
  onChange,
  onBlur,
}) => {
  const inputId = useId();
  const hintId = useId();
  const feedbackId = useId();
  const isValidOrSuggested = parsed.status === 'valid' || parsed.status === 'suggestion';
  const showValidFeedback = !chronologyWarning && isValidOrSuggested;
  const showFeedback = showValidFeedback || showInvalid;
  const describedBy =
    [hintId, showFeedback ? feedbackId : null, chronologyWarning ? chronologyId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div className={cx(uiStyles, `wiki-field${fullWidth ? ' wiki-field-full' : ''}`)}>
      <label htmlFor={inputId} className={cx(uiStyles, 'wiki-field-label')}>
        {label}
      </label>
      <span id={hintId} className={cx(uiStyles, 'wiki-field-helper')}>
        {helperText}
      </span>
      <input
        id={inputId}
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
        disabled={disabled}
      />
      {showValidFeedback && (
        <span id={feedbackId} className={cx(uiStyles, 'wiki-date-feedback is-valid')}>
          ✓ {parsed.humanLabel}
        </span>
      )}
      {showInvalid && (
        <span id={feedbackId} className={cx(uiStyles, 'wiki-date-feedback is-invalid')} role="alert">
          {parsed.hint}
        </span>
      )}
    </div>
  );
};

export interface PersonLivingStatusFieldsetProps {
  readonly isLiving: boolean;
  readonly disabled?: boolean | undefined;
  readonly privacyNoticeSuffix?: string | undefined;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onToggleLiving: (living: boolean) => void;
}

export const PersonLivingStatusFieldset: React.FC<PersonLivingStatusFieldsetProps> = ({
  isLiving,
  disabled = false,
  privacyNoticeSuffix,
  uiStyles,
  onToggleLiving,
}) => {
  const livingGroupName = useId();
  const deceasedId = useId();
  const livingId = useId();
  return (
    <fieldset className={cx(uiStyles, 'wiki-citation-fieldset wiki-field-full')}>
      <legend className={cx(uiStyles, 'wiki-field-label')}>Living status</legend>
      <div className={cx(uiStyles, 'wiki-status-segment')}>
        <label
          htmlFor={deceasedId}
          className={cx(uiStyles, `wiki-status-seg-btn${!isLiving ? ' is-active' : ''}`)}
        >
          <input
            id={deceasedId}
            type="radio"
            name={livingGroupName}
            className="sr-only"
            checked={!isLiving}
            disabled={disabled}
            onChange={() => {
              onToggleLiving(false);
            }}
          />
          Deceased ancestor
        </label>
        <label
          htmlFor={livingId}
          className={cx(uiStyles, `wiki-status-seg-btn${isLiving ? ' is-active is-living' : ''}`)}
        >
          <input
            id={livingId}
            type="radio"
            name={livingGroupName}
            className="sr-only"
            checked={isLiving}
            disabled={disabled}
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
            {privacyNoticeSuffix && <> {privacyNoticeSuffix}</>}
          </div>
        )}
      </div>
    </fieldset>
  );
};

export interface PersonOptionalDetailsProps {
  readonly sex: PersonSex;
  readonly lineageGroup: PersonLineageGroup;
  readonly disabled?: boolean | undefined;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChangeSex: (sex: PersonSex) => void;
  readonly onChangeLineageGroup: (lineageGroup: PersonLineageGroup) => void;
}

export const PersonOptionalDetails: React.FC<PersonOptionalDetailsProps> = ({
  sex,
  lineageGroup,
  disabled = false,
  uiStyles,
  onChangeSex,
  onChangeLineageGroup,
}) => {
  const sexId = useId();
  const sexHintId = useId();
  const lineageId = useId();
  const lineageHintId = useId();

  return (
    <details className={cx(uiStyles, 'wiki-optional-details')}>
      <summary className={cx(uiStyles, 'wiki-optional-summary')}>
        More details (optional — sex, family branch)
      </summary>
      <div className={cx(uiStyles, 'wiki-field-grid wiki-optional-grid')}>
        <div className={cx(uiStyles, 'wiki-field')}>
          <label htmlFor={sexId} className={cx(uiStyles, 'wiki-field-label')}>
            Sex (optional)
          </label>
          <select
            id={sexId}
            className={cx(uiStyles, 'wiki-input')}
            aria-describedby={sexHintId}
            value={sex}
            disabled={disabled}
            onChange={(e) => {
              onChangeSex(parsePersonSex(e.target.value));
            }}
          >
            {PERSON_SEX_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <span id={sexHintId} className={cx(uiStyles, 'wiki-field-helper')}>
            Helps match historical records.
          </span>
        </div>
        <div className={cx(uiStyles, 'wiki-field')}>
          <label htmlFor={lineageId} className={cx(uiStyles, 'wiki-field-label')}>
            Family branch (optional)
          </label>
          <select
            id={lineageId}
            className={cx(uiStyles, 'wiki-input')}
            aria-describedby={lineageHintId}
            value={lineageGroup}
            disabled={disabled}
            onChange={(e) => {
              onChangeLineageGroup(parsePersonLineageGroup(e.target.value));
            }}
          >
            {PERSON_LINEAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <span id={lineageHintId} className={cx(uiStyles, 'wiki-field-helper')}>
            Groups branches of the family tree.
          </span>
        </div>
      </div>
    </details>
  );
};
