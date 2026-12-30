import type React from 'react';
import { useId, useRef, useState } from 'react';
import { useOptionalArchiveData } from '../../../context/ArchiveDataContext.js';
import { cx } from '../../../lib/cx.js';
import formStyles from '../WikiForms.module.css';
import type { EntityCreateFieldProps } from './fieldTypes.js';
import { checkVitalDateChronology, parseNaturalHistoricalDate } from './personFormAssist.js';
import {
  PersonLivingStatusFieldset,
  PersonOptionalDetails,
  PersonVitalDateField,
} from './personFormSharedFields.js';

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
  const givenNameId = useId();
  const surnameId = useId();
  const nameHintId = useId();
  const ariaInvalid = showNameError ? 'true' : undefined;

  return (
    <>
      <div className={cx(uiStyles, 'wiki-field')}>
        <label htmlFor={givenNameId} className={cx(uiStyles, 'wiki-field-label')}>
          Given name
        </label>
        <input
          id={givenNameId}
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
      </div>
      <div className={cx(uiStyles, 'wiki-field')}>
        <label htmlFor={surnameId} className={cx(uiStyles, 'wiki-field-label')}>
          Surname
        </label>
        <input
          id={surnameId}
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
      </div>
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

export const PersonCreateFields: React.FC<EntityCreateFieldProps> = ({
  draft,
  updateDraft,
  showErrors = false,
  uiStyles = formStyles,
}) => {
  const archive = useOptionalArchiveData();
  const showsLivingBirthDate = Boolean(archive?.siteConfig.privacy?.privateModeShowsBirthDate);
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
          privacyNoticeSuffix="You can leave the birth date blank if you prefer."
          uiStyles={uiStyles}
          onToggleLiving={handleToggleLiving}
        />

        <PersonVitalDateField
          label="Birth date (optional)"
          helperText={
            draft.isLiving
              ? showsLivingBirthDate
                ? 'Birth year or full date (hidden from public views and book exports).'
                : 'Birth year only (month and day are removed on save for living people).'
              : 'Year, full date, or “about 1842”.'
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
          <PersonVitalDateField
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

      <PersonOptionalDetails
        sex={draft.sex}
        lineageGroup={draft.lineageGroup}
        uiStyles={uiStyles}
        onChangeSex={(val) => updateDraft('sex', val)}
        onChangeLineageGroup={(val) => updateDraft('lineageGroup', val)}
      />
    </div>
  );
};
