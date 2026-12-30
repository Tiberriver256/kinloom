import type { PluginSettingField, PluginSettingsSnapshot, PluginSettingsUpdateRequest } from '@kinloom/core';
import type React from 'react';
import { useId, useMemo, useRef, useState } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import {
  buildPluginSettingsSubmitPayload,
  createPluginSettingsDraft,
  extractPluginSettingsApiFieldErrors,
  formatReadonlySettingValue,
  isPluginSettingsDraftDirty,
  type PluginSettingsFormDraft,
  validateSingleDraftField,
} from '../../lib/pluginSettingsForm.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import { ADMIN_COPY, formatPluginRuntimeStatus } from './adminCopy.js';
import { formatTabularIsoDate } from './adminHelpers.js';
import { PluginSettingsField } from './PluginSettingsField.js';
import styles from './PluginSettingsSection.module.css';

export interface PluginSettingsSectionProps {
  readonly plugins: readonly PluginSettingsSnapshot[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onUpdatePlugin: (
    pluginId: string,
    input: PluginSettingsUpdateRequest
  ) => Promise<PluginSettingsSnapshot>;
}

type FormSubmitFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

interface PluginSettingsCardProps {
  readonly snapshot: PluginSettingsSnapshot;
  readonly onUpdatePlugin: (
    pluginId: string,
    input: PluginSettingsUpdateRequest
  ) => Promise<PluginSettingsSnapshot>;
}

const PluginSettingsCard: React.FC<PluginSettingsCardProps> = ({ snapshot, onUpdatePlugin }) => {
  const idPrefix = useId();
  const [syncedSnapshot, setSyncedSnapshot] = useState<PluginSettingsSnapshot>(snapshot);
  const [draft, setDraft] = useState<PluginSettingsFormDraft>(() => createPluginSettingsDraft(snapshot));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FormSubmitFeedback>({ kind: 'idle' });
  const formRef = useRef<HTMLFormElement | null>(null);

  if (syncedSnapshot !== snapshot) {
    setSyncedSnapshot(snapshot);
    setDraft(createPluginSettingsDraft(snapshot));
  }

  const dirty = useMemo(() => isPluginSettingsDraftDirty(snapshot, draft), [snapshot, draft]);
  const headingId = `${idPrefix}-heading`;

  const handleFieldBlur = (field: PluginSettingField): void => {
    setDraft((prev) => {
      const err = validateSingleDraftField(prev, field);
      const nextErrors = { ...prev.fieldErrors };
      if (err) {
        nextErrors[field.key] = err;
      } else {
        delete nextErrors[field.key];
      }
      return { ...prev, fieldErrors: nextErrors };
    });
  };

  const focusFirstInvalidField = (fieldErrors: Readonly<Record<string, string>>): void => {
    const firstKey = Object.keys(fieldErrors)[0];
    if (!firstKey || !formRef.current) {
      return;
    }
    const target = formRef.current.querySelector<HTMLElement>(`[data-field-key="${CSS.escape(firstKey)}"]`);
    target?.focus();
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (saving) {
      return;
    }
    setFeedback({ kind: 'idle' });

    const prepared = buildPluginSettingsSubmitPayload(snapshot, draft);
    if (!prepared.ok) {
      setDraft((prev) => ({ ...prev, fieldErrors: prepared.fieldErrors }));
      setFeedback({
        kind: 'error',
        message: Object.values(prepared.fieldErrors)[0] ?? 'Please fix the highlighted setting errors.',
      });
      focusFirstInvalidField(prepared.fieldErrors);
      return;
    }

    setSaving(true);
    try {
      const updated = await onUpdatePlugin(snapshot.plugin_id, prepared.payload);
      setSyncedSnapshot(updated);
      setDraft(createPluginSettingsDraft(updated));
      setFeedback({
        kind: 'success',
        message: 'Settings saved. Changes take effect across all workers within 30 seconds.',
      });
    } catch (err) {
      const serverFieldErrors = extractPluginSettingsApiFieldErrors(err);
      if (Object.keys(serverFieldErrors).length > 0) {
        setDraft((prev) => ({ ...prev, fieldErrors: serverFieldErrors }));
        focusFirstInvalidField(serverFieldErrors);
      }
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = (): void => {
    setDraft(createPluginSettingsDraft(snapshot));
    setFeedback({ kind: 'idle' });
  };

  const hasWritableFields = snapshot.schema.sections.some((section) =>
    section.fields.some((field) => field.type !== 'readonly')
  );

  return (
    <article className={cx(styles, 'plugin-card')} data-testid={`plugin-settings-card-${snapshot.plugin_id}`}>
      <div className={cx(styles, 'plugin-card-header')}>
        <div className={cx(styles, 'plugin-card-title-group')}>
          <h3 id={headingId} className={cx(styles, 'plugin-card-title')}>
            {snapshot.schema.title ?? snapshot.plugin_name}
          </h3>
          <div className={cx(styles, 'plugin-card-meta')}>
            <span translate="no">{snapshot.plugin_id}</span>
            <span translate="no">v{snapshot.plugin_version}</span>
            <span className={cx(styles, `plugin-status-pill is-${snapshot.status}`)}>
              {formatPluginRuntimeStatus(snapshot.status)}
            </span>
            {dirty && <span className={cx(styles, 'plugin-status-pill is-dirty')}>Unsaved Changes</span>}
          </div>
          {snapshot.schema.description && (
            <p className={cx(styles, 'plugin-card-description')}>{snapshot.schema.description}</p>
          )}
        </div>
        {snapshot.updated_at && (
          <span className={cx(styles, 'plugin-card-meta')} translate="no">
            Last saved{' '}
            <time dateTime={snapshot.updated_at} title={snapshot.updated_at}>
              {formatTabularIsoDate(snapshot.updated_at, true)}
            </time>
          </span>
        )}
      </div>

      <form ref={formRef} aria-labelledby={headingId} noValidate onSubmit={(e) => void handleSubmit(e)}>
        {snapshot.schema.sections.map((section) => {
          const readonlyFields = section.fields.filter((f) => f.type === 'readonly');
          const interactiveFields = section.fields.filter((f) => f.type !== 'readonly');

          return (
            <fieldset key={section.id} className={cx(styles, 'plugin-fieldset')}>
              <legend className={cx(styles, 'plugin-legend')}>{section.title}</legend>
              {section.description && (
                <p className={cx(styles, 'plugin-section-desc')}>{section.description}</p>
              )}

              {readonlyFields.length > 0 && (
                <dl className={cx(styles, 'plugin-readonly-dl')}>
                  {readonlyFields.map((field) => (
                    <div key={field.key} className={cx(styles, 'plugin-readonly-item')}>
                      <dt>{field.label}</dt>
                      <dd translate="no">
                        {formatReadonlySettingValue(snapshot.readonly_values[field.key])}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}

              {interactiveFields.length > 0 && (
                <div className={cx(styles, 'plugin-fields-stack')}>
                  {interactiveFields.map((field) => (
                    <PluginSettingsField
                      key={field.key}
                      idPrefix={idPrefix}
                      field={field}
                      snapshot={snapshot}
                      draft={draft}
                      onUpdateDraft={setDraft}
                      onFieldBlur={handleFieldBlur}
                    />
                  ))}
                </div>
              )}
            </fieldset>
          );
        })}

        {hasWritableFields && (
          <div className={cx(styles, 'plugin-form-footer')}>
            <div className={cx(styles, 'plugin-form-actions')}>
              <button
                type="submit"
                className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
                disabled={saving}
              >
                {saving ? 'Saving…' : `Save ${snapshot.plugin_name} Settings`}
              </button>
              {dirty && (
                <button
                  type="button"
                  className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                  disabled={saving}
                  onClick={handleReset}
                >
                  Discard Unsaved Changes
                </button>
              )}
            </div>
            <span
              role="status"
              aria-live="polite"
              className={cx(
                styles,
                feedback.kind === 'success'
                  ? 'plugin-feedback-status is-success'
                  : feedback.kind === 'error'
                    ? 'plugin-feedback-status is-error'
                    : 'plugin-feedback-status'
              )}
            >
              {feedback.kind === 'idle' ? '' : feedback.message}
            </span>
          </div>
        )}
      </form>
    </article>
  );
};

export const PluginSettingsSection: React.FC<PluginSettingsSectionProps> = ({
  plugins,
  loading,
  error,
  supported,
  onRefresh,
  onUpdatePlugin,
}) => (
  <section
    id="plugin-settings"
    className={`${cx(layoutStyles, 'place-map-box')} ${cx(styles, 'plugin-settings-section')}`}
    aria-labelledby="admin-plugin-settings-heading"
    data-testid="admin-plugin-settings"
  >
    <div className={cx(styles, 'plugin-settings-header')}>
      <div className={cx(styles, 'plugin-settings-header-copy')}>
        <h2 id="admin-plugin-settings-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
          Plugins &amp; Publishing
        </h2>
        <p className={cx(styles, 'plugin-settings-subtitle')}>{ADMIN_COPY.pluginSettingsSubtitle}</p>
      </div>
      {supported && (
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          disabled={loading}
          onClick={() => {
            void onRefresh();
          }}
        >
          {loading ? 'Refreshing…' : 'Refresh Plugins'}
        </button>
      )}
    </div>

    {!supported && (
      <p className={cx(controlStyles, 'empty-ring-note')}>{ADMIN_COPY.pluginSettingsUnsupported}</p>
    )}

    {error && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
        <p>Could not load plugin settings: {error}</p>
      </div>
    )}

    {supported && loading && plugins.length === 0 && (
      <p className={cx(controlStyles, 'empty-ring-note')}>Loading plugin settings…</p>
    )}

    {supported && !loading && !error && plugins.length === 0 && (
      <p className={cx(controlStyles, 'empty-ring-note')}>{ADMIN_COPY.pluginSettingsEmpty}</p>
    )}

    {plugins.length > 0 && (
      <div className={cx(styles, 'plugin-settings-list')}>
        {plugins.map((snapshot) => (
          <PluginSettingsCard key={snapshot.plugin_id} snapshot={snapshot} onUpdatePlugin={onUpdatePlugin} />
        ))}
      </div>
    )}
  </section>
);
