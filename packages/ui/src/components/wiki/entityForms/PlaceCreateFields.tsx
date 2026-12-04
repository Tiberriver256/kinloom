import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../../lib/cx.js';
import formStyles from '../WikiForms.module.css';
import { type EntityCreateFieldProps, parseDecimalCoordinate } from './fieldTypes.js';

interface DecimalCoordinateFieldProps {
  readonly label: string;
  readonly placeholder: string;
  readonly axis: 'lat' | 'lng';
  readonly value: string;
  readonly showErrors: boolean;
  readonly uiStyles: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
}

const DecimalCoordinateField: React.FC<DecimalCoordinateFieldProps> = ({
  label,
  placeholder,
  axis,
  value,
  showErrors,
  uiStyles,
  onChange,
}) => {
  const errorId = useId();
  const [touched, setTouched] = useState(false);
  const parsed = parseDecimalCoordinate(value, axis);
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
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        onBlur={() => {
          setTouched(true);
        }}
      />
      {errorMessage && (
        <span id={errorId} className={cx(uiStyles, 'wiki-field-error')} role="alert">
          {errorMessage}
        </span>
      )}
    </label>
  );
};

export const PlaceCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const nameErrorId = useId();
  const [nameTouched, setNameTouched] = useState(false);
  const showNameError = (nameTouched || showErrors) && !draft.placeName.trim();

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
      <DecimalCoordinateField
        label="Latitude"
        placeholder="e.g. 39.8283"
        axis="lat"
        value={draft.placeLat}
        showErrors={showErrors}
        uiStyles={uiStyles}
        onChange={(val) => updateDraft('placeLat', val)}
      />
      <DecimalCoordinateField
        label="Longitude"
        placeholder="e.g. -98.5795"
        axis="lng"
        value={draft.placeLng}
        showErrors={showErrors}
        uiStyles={uiStyles}
        onChange={(val) => updateDraft('placeLng', val)}
      />
    </div>
  );
};
