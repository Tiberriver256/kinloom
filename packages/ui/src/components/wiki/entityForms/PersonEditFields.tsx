import type React from 'react';
import { useId, useState } from 'react';
import { useOptionalArchiveData } from '../../../context/ArchiveDataContext.js';
import { cx } from '../../../lib/cx.js';
import formStyles from '../WikiForms.module.css';
import type { EntityEditFieldProps } from './fieldTypes.js';
import { asString, asStringArray, parsePersonLineageGroup, parsePersonSex } from './fieldTypes.js';
import {
  checkVitalDateChronology,
  computeSyncedFullName,
  parseNaturalHistoricalDate,
} from './personFormAssist.js';
import {
  PersonLivingStatusFieldset,
  PersonOptionalDetails,
  PersonVitalDateField,
} from './personFormSharedFields.js';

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
  const givenNameId = useId();
  const surnameId = useId();
  const fullNameId = useId();
  const nameErrorId = useId();
  const combinedName = `${givenName.trim()} ${surname.trim()}`.trim();
  const isCustomFullName = Boolean(combinedName && fullName.trim() && fullName.trim() !== combinedName);
  const ariaInvalid = showNameError ? 'true' : undefined;
  const ariaDescribedBy = showNameError ? nameErrorId : undefined;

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
      </div>
      <div className={cx(uiStyles, 'wiki-field')}>
        <label htmlFor={surnameId} className={cx(uiStyles, 'wiki-field-label')}>
          Surname
        </label>
        <input
          id={surnameId}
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
        <span className={cx(uiStyles, 'wiki-field-helper')}>
          Enter a birth surname if known, or leave blank rather than writing “Unknown” or “UNK”.
        </span>
      </div>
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
  const altNamesId = useId();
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
      <div className={cx(uiStyles, 'wiki-field')}>
        <label htmlFor={altNamesId} className={cx(uiStyles, 'wiki-field-label')}>
          Nicknames or maiden names (optional)
        </label>
        <span id={altNamesHintId} className={cx(uiStyles, 'wiki-field-helper')}>
          Separate multiple names with commas.
        </span>
        <input
          id={altNamesId}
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
      </div>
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

export const PersonEditFields: React.FC<EntityEditFieldProps> = ({
  draft,
  isBusy,
  showErrors = false,
  uiStyles = formStyles,
  updateField,
  replaceDraft,
}) => {
  const archive = useOptionalArchiveData();
  const showsLivingBirthDate = Boolean(archive?.siteConfig.privacy?.privateModeShowsBirthDate);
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

        <PersonLivingStatusFieldset
          isLiving={isLiving}
          disabled={isBusy}
          privacyNoticeSuffix={
            stashedDeath ? 'Saving as living will clear the recorded death date.' : undefined
          }
          uiStyles={uiStyles}
          onToggleLiving={handleToggleLiving}
        />

        <PersonVitalDateField
          label="Birth date (optional)"
          helperText={
            isLiving
              ? showsLivingBirthDate
                ? 'Birth year or full date (hidden from public views and book exports).'
                : 'Birth year only (month and day are removed on save for living people).'
              : 'Year, full date, or “about 1850”.'
          }
          placeholder={isLiving ? '1984' : '1850'}
          value={birthEdtf}
          fullWidth={isLiving}
          parsed={birthParsed}
          showInvalid={(birthTouched || showErrors) && birthParsed.status === 'invalid'}
          chronologyWarning={chronologyWarning}
          chronologyId={chronologyId}
          disabled={isBusy}
          uiStyles={uiStyles}
          onChange={(val) => updateField('birth_edtf', val)}
          onBlur={() => setBirthTouched(true)}
        />

        {!isLiving && (
          <PersonVitalDateField
            label="Death date (optional)"
            helperText="Leave blank if unknown."
            placeholder="1915"
            value={deathEdtf}
            fullWidth={false}
            parsed={deathParsed}
            showInvalid={(deathTouched || showErrors) && deathParsed.status === 'invalid'}
            chronologyWarning={chronologyWarning}
            chronologyId={chronologyId}
            disabled={isBusy}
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

      <PersonOptionalDetails
        sex={sex}
        lineageGroup={lineageGroup}
        disabled={isBusy}
        uiStyles={uiStyles}
        onChangeSex={(val) => updateField('sex', val)}
        onChangeLineageGroup={(val) => updateField('lineage_group', val)}
      />
    </div>
  );
};
