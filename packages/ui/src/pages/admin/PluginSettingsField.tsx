import {
  isSecretPluginSettingField,
  type PluginSettingField,
  type PluginSettingsSnapshot,
} from '@kinloom/core';
import type React from 'react';
import { Select } from '../../components/Select.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { cx } from '../../lib/cx.js';
import {
  type PluginSettingsFormDraft,
  updateDraftFieldValue,
  updateDraftSecretState,
} from '../../lib/pluginSettingsForm.js';
import { formatTabularIsoDate } from './adminHelpers.js';
import styles from './PluginSettingsSection.module.css';

type InteractiveSettingField = Exclude<PluginSettingField, { readonly type: 'readonly' }>;
type BooleanSettingField = Extract<PluginSettingField, { readonly type: 'boolean' }>;
type SelectSettingField = Extract<PluginSettingField, { readonly type: 'select' }>;
type NumberSettingField = Extract<PluginSettingField, { readonly type: 'number' }>;
type TextSettingField = Exclude<
  PluginSettingField,
  { readonly type: 'readonly' | 'boolean' | 'select' | 'number' }
>;

interface FieldMeta {
  readonly inputId: string;
  readonly helpId: string;
  readonly errorId: string;
  readonly errorMsg: string | undefined;
  readonly hasError: boolean;
  readonly ariaDescribedBy: string | undefined;
}

function buildFieldMeta(
  idPrefix: string,
  field: PluginSettingField,
  draft: PluginSettingsFormDraft
): FieldMeta {
  const inputId = `${idPrefix}-field-${field.key}`;
  const helpId = `${idPrefix}-help-${field.key}`;
  const errorId = `${idPrefix}-err-${field.key}`;
  const errorMsg = draft.fieldErrors[field.key];
  const hasError = Boolean(errorMsg);
  const describedByParts: string[] = [];
  if (field.helpText) {
    describedByParts.push(helpId);
  }
  if (hasError) {
    describedByParts.push(errorId);
  }
  return {
    inputId,
    helpId,
    errorId,
    errorMsg,
    hasError,
    ariaDescribedBy: describedByParts.length > 0 ? describedByParts.join(' ') : undefined,
  };
}

function getSecretStatusPresentation(kind: 'unchanged' | 'replacing' | 'cleared', configured: boolean) {
  if (kind === 'cleared') {
    return { statusClass: 'plugin-status-pill is-clearing', statusLabel: 'Pending Clear' };
  }
  if (configured) {
    return { statusClass: 'plugin-status-pill is-configured', statusLabel: 'Configured' };
  }
  return { statusClass: 'plugin-status-pill is-unconfigured', statusLabel: 'Not Configured' };
}

function getFieldPlaceholder(field: InteractiveSettingField): string | undefined {
  return 'placeholder' in field ? field.placeholder : undefined;
}

const FieldFooter: React.FC<{ readonly helpText: string | undefined; readonly meta: FieldMeta }> = ({
  helpText,
  meta,
}) => (
  <>
    {helpText && (
      <p id={meta.helpId} className={cx(styles, 'plugin-help-text')}>
        {helpText}
      </p>
    )}
    {meta.hasError && (
      <p id={meta.errorId} className={cx(styles, 'plugin-field-error')}>
        {meta.errorMsg}
      </p>
    )}
  </>
);

const FieldLabel: React.FC<{
  readonly htmlFor: string;
  readonly label: string;
  readonly required: boolean | undefined;
}> = ({ htmlFor, label, required }) => (
  <label htmlFor={htmlFor} className={cx(styles, 'plugin-field-label')}>
    {label}
    {required && (
      <span className={cx(styles, 'plugin-required-mark')} aria-hidden="true">
        *
      </span>
    )}
  </label>
);

const SecretUnchangedView: React.FC<{
  readonly field: InteractiveSettingField;
  readonly configured: boolean;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
}> = ({ field, configured, onUpdateDraft }) => (
  <>
    <span className={cx(styles, 'plugin-secret-mask')} translate="no">
      {configured ? '•••••••••••• (write-only stored secret)' : 'No secret stored'}
    </span>
    <div className={cx(styles, 'plugin-secret-actions')}>
      <button
        type="button"
        data-field-key={field.key}
        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        onClick={() => {
          onUpdateDraft((prev) =>
            updateDraftSecretState(prev, field.key, { kind: 'replacing', value: '', revealed: false })
          );
        }}
      >
        {configured ? `Replace ${field.label}` : `Set ${field.label}`}
      </button>
      {configured && !field.required && (
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          onClick={() => {
            onUpdateDraft((prev) => updateDraftSecretState(prev, field.key, { kind: 'cleared' }));
          }}
        >
          Clear {field.label}
        </button>
      )}
    </div>
  </>
);

const SecretReplacingView: React.FC<{
  readonly field: InteractiveSettingField;
  readonly value: string;
  readonly revealed: boolean;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}> = ({ field, value, revealed, meta, onUpdateDraft, onFieldBlur }) => (
  <div className={cx(styles, 'plugin-secret-input-row')}>
    <input
      id={meta.inputId}
      name={field.key}
      data-field-key={field.key}
      type={revealed ? 'text' : 'password'}
      className={cx(styles, 'plugin-input')}
      value={value}
      placeholder={getFieldPlaceholder(field) ?? `Enter new ${field.label}`}
      autoComplete="new-password"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      aria-invalid={meta.hasError ? 'true' : 'false'}
      aria-describedby={meta.ariaDescribedBy}
      onChange={(e) => {
        onUpdateDraft((prev) =>
          updateDraftSecretState(prev, field.key, { kind: 'replacing', value: e.target.value, revealed })
        );
      }}
      onBlur={() => onFieldBlur(field)}
    />
    <button
      type="button"
      aria-pressed={revealed}
      className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
      onClick={() => {
        onUpdateDraft((prev) =>
          updateDraftSecretState(prev, field.key, { kind: 'replacing', value, revealed: !revealed })
        );
      }}
    >
      {revealed ? 'Hide' : 'Show'}
    </button>
    <button
      type="button"
      className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
      onClick={() => {
        onUpdateDraft((prev) => updateDraftSecretState(prev, field.key, { kind: 'unchanged' }));
      }}
    >
      Cancel
    </button>
  </div>
);

const PluginSecretField: React.FC<{
  readonly field: InteractiveSettingField;
  readonly snapshot: PluginSettingsSnapshot;
  readonly draft: PluginSettingsFormDraft;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}> = ({ field, snapshot, draft, meta, onUpdateDraft, onFieldBlur }) => {
  const serverSecret = snapshot.secrets[field.key] ?? { configured: false, updated_at: null };
  const secretDraft = draft.secrets[field.key] ?? { kind: 'unchanged' };
  const { statusClass, statusLabel } = getSecretStatusPresentation(secretDraft.kind, serverSecret.configured);
  const showUpdatedAt = Boolean(
    serverSecret.configured && serverSecret.updated_at && secretDraft.kind === 'unchanged'
  );

  return (
    <div className={cx(styles, 'plugin-field')}>
      {secretDraft.kind === 'replacing' ? (
        <FieldLabel htmlFor={meta.inputId} label={field.label} required={field.required} />
      ) : (
        <span className={cx(styles, 'plugin-field-label')}>
          {field.label}
          {field.required && (
            <span className={cx(styles, 'plugin-required-mark')} aria-hidden="true">
              *
            </span>
          )}
        </span>
      )}
      <div className={cx(styles, 'plugin-secret-box')} data-secret-field={field.key}>
        <div className={cx(styles, 'plugin-secret-header')}>
          <span className={cx(styles, statusClass)}>{statusLabel}</span>
          {showUpdatedAt && serverSecret.updated_at && (
            <span className={cx(styles, 'plugin-card-meta')} translate="no">
              Updated{' '}
              <time dateTime={serverSecret.updated_at} title={serverSecret.updated_at}>
                {formatTabularIsoDate(serverSecret.updated_at, true)}
              </time>
            </span>
          )}
        </div>

        {secretDraft.kind === 'unchanged' && (
          <SecretUnchangedView
            field={field}
            configured={serverSecret.configured}
            onUpdateDraft={onUpdateDraft}
          />
        )}
        {secretDraft.kind === 'replacing' && (
          <SecretReplacingView
            field={field}
            value={secretDraft.value}
            revealed={secretDraft.revealed}
            meta={meta}
            onUpdateDraft={onUpdateDraft}
            onFieldBlur={onFieldBlur}
          />
        )}
        {secretDraft.kind === 'cleared' && (
          <div className={cx(styles, 'plugin-secret-actions')}>
            <span className={cx(styles, 'plugin-help-text')}>Saving removes the existing secret.</span>
            <button
              type="button"
              data-field-key={field.key}
              className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
              onClick={() => {
                onUpdateDraft((prev) => updateDraftSecretState(prev, field.key, { kind: 'unchanged' }));
              }}
            >
              Keep Existing
            </button>
          </div>
        )}
      </div>
      <FieldFooter helpText={field.helpText} meta={meta} />
    </div>
  );
};

const PluginBooleanField: React.FC<{
  readonly field: BooleanSettingField;
  readonly draft: PluginSettingsFormDraft;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
}> = ({ field, draft, meta, onUpdateDraft }) => {
  const checked = draft.values[field.key] === true;
  return (
    <div className={cx(styles, 'plugin-field')}>
      <label htmlFor={meta.inputId} className={cx(styles, 'plugin-toggle-row')}>
        <input
          id={meta.inputId}
          name={field.key}
          data-field-key={field.key}
          type="checkbox"
          role="switch"
          aria-checked={checked}
          checked={checked}
          className={cx(styles, 'plugin-toggle-checkbox')}
          aria-invalid={meta.hasError ? 'true' : 'false'}
          aria-describedby={meta.ariaDescribedBy}
          onChange={(e) => {
            onUpdateDraft((prev) => updateDraftFieldValue(prev, field.key, e.target.checked));
          }}
        />
        <span className={cx(styles, 'plugin-toggle-label')}>{field.label}</span>
      </label>
      <FieldFooter helpText={field.helpText} meta={meta} />
    </div>
  );
};

const PluginSelectField: React.FC<{
  readonly field: SelectSettingField;
  readonly draft: PluginSettingsFormDraft;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}> = ({ field, draft, meta, onUpdateDraft, onFieldBlur }) => {
  const currentVal = typeof draft.values[field.key] === 'string' ? String(draft.values[field.key]) : '';
  return (
    <div className={cx(styles, 'plugin-field')}>
      <FieldLabel htmlFor={meta.inputId} label={field.label} required={field.required} />
      <Select
        id={meta.inputId}
        name={field.key}
        data-field-key={field.key}
        className={cx(styles, 'plugin-select')}
        value={currentVal}
        required={field.required}
        aria-invalid={meta.hasError ? 'true' : 'false'}
        aria-describedby={meta.ariaDescribedBy}
        onChange={(e) => {
          onUpdateDraft((prev) => updateDraftFieldValue(prev, field.key, e.target.value));
        }}
        onBlur={() => onFieldBlur(field)}
      >
        {field.options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </Select>
      <FieldFooter helpText={field.helpText} meta={meta} />
    </div>
  );
};

const PluginNumberField: React.FC<{
  readonly field: NumberSettingField;
  readonly draft: PluginSettingsFormDraft;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}> = ({ field, draft, meta, onUpdateDraft, onFieldBlur }) => {
  const rawVal = draft.values[field.key];
  const stringVal =
    typeof rawVal === 'number' && Number.isFinite(rawVal)
      ? String(rawVal)
      : typeof rawVal === 'string'
        ? rawVal
        : '';
  return (
    <div className={cx(styles, 'plugin-field')}>
      <FieldLabel htmlFor={meta.inputId} label={field.label} required={field.required} />
      <input
        id={meta.inputId}
        name={field.key}
        data-field-key={field.key}
        type="text"
        inputMode={field.integer ? 'numeric' : 'decimal'}
        spellCheck={false}
        autoComplete="off"
        className={cx(styles, 'plugin-input plugin-input-num')}
        value={stringVal}
        placeholder={field.placeholder}
        required={field.required}
        aria-invalid={meta.hasError ? 'true' : 'false'}
        aria-describedby={meta.ariaDescribedBy}
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (raw === '') {
            onUpdateDraft((prev) => updateDraftFieldValue(prev, field.key, null));
          } else {
            const num = Number(raw);
            onUpdateDraft((prev) => updateDraftFieldValue(prev, field.key, Number.isFinite(num) ? num : raw));
          }
        }}
        onBlur={() => onFieldBlur(field)}
      />
      <FieldFooter helpText={field.helpText} meta={meta} />
    </div>
  );
};

const PluginTextField: React.FC<{
  readonly field: TextSettingField;
  readonly draft: PluginSettingsFormDraft;
  readonly meta: FieldMeta;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}> = ({ field, draft, meta, onUpdateDraft, onFieldBlur }) => {
  const inputType = field.type === 'url' ? 'url' : 'text';
  const currentVal = typeof draft.values[field.key] === 'string' ? String(draft.values[field.key]) : '';
  return (
    <div className={cx(styles, 'plugin-field')}>
      <FieldLabel htmlFor={meta.inputId} label={field.label} required={field.required} />
      <input
        id={meta.inputId}
        name={field.key}
        data-field-key={field.key}
        type={inputType}
        className={cx(styles, 'plugin-input')}
        value={currentVal}
        placeholder={field.placeholder}
        required={field.required}
        autoCorrect={field.type === 'url' ? 'off' : undefined}
        autoCapitalize={field.type === 'url' ? 'none' : undefined}
        spellCheck={false}
        aria-invalid={meta.hasError ? 'true' : 'false'}
        aria-describedby={meta.ariaDescribedBy}
        onChange={(e) => {
          onUpdateDraft((prev) => updateDraftFieldValue(prev, field.key, e.target.value));
        }}
        onBlur={() => onFieldBlur(field)}
      />
      <FieldFooter helpText={field.helpText} meta={meta} />
    </div>
  );
};

export interface PluginSettingsFieldProps {
  readonly idPrefix: string;
  readonly field: PluginSettingField;
  readonly snapshot: PluginSettingsSnapshot;
  readonly draft: PluginSettingsFormDraft;
  readonly onUpdateDraft: React.Dispatch<React.SetStateAction<PluginSettingsFormDraft>>;
  readonly onFieldBlur: (field: PluginSettingField) => void;
}

export const PluginSettingsField: React.FC<PluginSettingsFieldProps> = ({
  idPrefix,
  field,
  snapshot,
  draft,
  onUpdateDraft,
  onFieldBlur,
}) => {
  if (field.type === 'readonly') {
    return null;
  }

  const meta = buildFieldMeta(idPrefix, field, draft);

  if (isSecretPluginSettingField(field)) {
    return (
      <PluginSecretField
        field={field}
        snapshot={snapshot}
        draft={draft}
        meta={meta}
        onUpdateDraft={onUpdateDraft}
        onFieldBlur={onFieldBlur}
      />
    );
  }
  if (field.type === 'boolean') {
    return <PluginBooleanField field={field} draft={draft} meta={meta} onUpdateDraft={onUpdateDraft} />;
  }
  if (field.type === 'select') {
    return (
      <PluginSelectField
        field={field}
        draft={draft}
        meta={meta}
        onUpdateDraft={onUpdateDraft}
        onFieldBlur={onFieldBlur}
      />
    );
  }
  if (field.type === 'number') {
    return (
      <PluginNumberField
        field={field}
        draft={draft}
        meta={meta}
        onUpdateDraft={onUpdateDraft}
        onFieldBlur={onFieldBlur}
      />
    );
  }
  return (
    <PluginTextField
      field={field}
      draft={draft}
      meta={meta}
      onUpdateDraft={onUpdateDraft}
      onFieldBlur={onFieldBlur}
    />
  );
};
