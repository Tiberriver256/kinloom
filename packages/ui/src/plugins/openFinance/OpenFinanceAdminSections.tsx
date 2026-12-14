import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  formatUiCurrencyCents,
  UI_DONATION_PLATFORM_REGISTRY,
  UI_OPEN_FINANCE_CURRENCIES,
  type UiDonationPlatformId,
  type UiOpenFinanceCostTotals,
  type UiOpenFinanceCurrency,
} from '../../lib/openFinanceModel.js';
import styles from './OpenFinance.module.css';
import type { OpenFinanceDraftState, PlatformDraftRow } from './openFinanceAdminDraft.js';

export const OpenFinanceAdminKpiGrid: React.FC<{
  readonly previewTotals: UiOpenFinanceCostTotals;
  readonly currency: UiOpenFinanceCurrency;
  readonly enabledPlatformCount: number;
}> = ({ previewTotals, currency, enabledPlatformCount }) => (
  <div className={cx(styles, 'of-kpi-grid')}>
    <div className={cx(styles, 'of-kpi-card')}>
      <span className={cx(styles, 'of-kpi-label')}>Draft Monthly Cost</span>
      <span className={cx(styles, 'of-kpi-value')} data-testid="admin-of-monthly-preview" translate="no">
        {formatUiCurrencyCents(previewTotals.monthly_operating_cents, currency)}
      </span>
      <span className={cx(styles, 'of-kpi-meta')}>
        {previewTotals.active_item_count} active {previewTotals.active_item_count === 1 ? 'item' : 'items'}
      </span>
    </div>
    <div className={cx(styles, 'of-kpi-card')}>
      <span className={cx(styles, 'of-kpi-label')}>Draft Annual Cost</span>
      <span className={cx(styles, 'of-kpi-value')} data-testid="admin-of-annual-preview" translate="no">
        {formatUiCurrencyCents(previewTotals.annual_operating_cents, currency)}
      </span>
      <span className={cx(styles, 'of-kpi-meta')}>12-month recurring total</span>
    </div>
    <div className={cx(styles, 'of-kpi-card')}>
      <span className={cx(styles, 'of-kpi-label')}>Configured Platforms</span>
      <span className={cx(styles, 'of-kpi-value')} translate="no">
        {enabledPlatformCount}
      </span>
      <span className={cx(styles, 'of-kpi-meta')}>Allowlisted HTTPS channels</span>
    </div>
  </div>
);

interface OpenFinanceVisibilityFieldsetProps {
  readonly idPrefix: string;
  readonly draft: OpenFinanceDraftState;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly disabled?: boolean | undefined;
  readonly onUpdateDraft: (patch: Partial<OpenFinanceDraftState>) => void;
}

export const OpenFinanceVisibilityFieldset: React.FC<OpenFinanceVisibilityFieldsetProps> = ({
  idPrefix,
  draft,
  fieldErrors,
  disabled,
  onUpdateDraft,
}) => (
  <fieldset className={cx(styles, 'of-admin-fieldset')} disabled={disabled}>
    <legend className={cx(styles, 'of-admin-legend')}>Visibility &amp; Messaging</legend>
    <div className={cx(styles, 'of-admin-switches')}>
      <label className={cx(styles, 'of-switch-row')}>
        <input
          type="checkbox"
          role="switch"
          aria-checked={draft.showSupportPage}
          className={cx(styles, 'of-switch-input')}
          checked={draft.showSupportPage}
          onChange={(e) => onUpdateDraft({ showSupportPage: e.target.checked })}
        />
        <span>Publish /support page</span>
      </label>
      <label className={cx(styles, 'of-switch-row')}>
        <input
          type="checkbox"
          role="switch"
          aria-checked={draft.showInNav}
          className={cx(styles, 'of-switch-input')}
          checked={draft.showInNav}
          onChange={(e) => onUpdateDraft({ showInNav: e.target.checked })}
        />
        <span>Show in navigation</span>
      </label>
      <label className={cx(styles, 'of-switch-row')}>
        <input
          type="checkbox"
          role="switch"
          aria-checked={draft.showInFooter}
          className={cx(styles, 'of-switch-input')}
          checked={draft.showInFooter}
          onChange={(e) => onUpdateDraft({ showInFooter: e.target.checked })}
        />
        <span>Show in site footer</span>
      </label>
    </div>

    <div className={cx(styles, 'of-admin-grid')}>
      <div className={cx(styles, 'of-admin-field')}>
        <label htmlFor={`${idPrefix}-title`} className={cx(styles, 'of-admin-label')}>
          Page Title
        </label>
        <input
          id={`${idPrefix}-title`}
          type="text"
          className={cx(styles, 'of-admin-input')}
          value={draft.pageTitle}
          aria-invalid={fieldErrors['pageTitle'] ? 'true' : 'false'}
          aria-describedby={fieldErrors['pageTitle'] ? `${idPrefix}-title-error` : undefined}
          onChange={(e) => onUpdateDraft({ pageTitle: e.target.value })}
        />
        {fieldErrors['pageTitle'] && (
          <span id={`${idPrefix}-title-error`} className={cx(styles, 'of-field-error')}>
            {fieldErrors['pageTitle']}
          </span>
        )}
      </div>

      <div className={cx(styles, 'of-admin-field')}>
        <label htmlFor={`${idPrefix}-nav-label`} className={cx(styles, 'of-admin-label')}>
          Navigation &amp; Footer Label
        </label>
        <input
          id={`${idPrefix}-nav-label`}
          type="text"
          className={cx(styles, 'of-admin-input')}
          value={draft.navLabel}
          aria-invalid={fieldErrors['navLabel'] ? 'true' : 'false'}
          aria-describedby={fieldErrors['navLabel'] ? `${idPrefix}-nav-label-error` : undefined}
          onChange={(e) => onUpdateDraft({ navLabel: e.target.value })}
        />
        {fieldErrors['navLabel'] && (
          <span id={`${idPrefix}-nav-label-error`} className={cx(styles, 'of-field-error')}>
            {fieldErrors['navLabel']}
          </span>
        )}
      </div>

      <div className={cx(styles, 'of-admin-field')}>
        <label htmlFor={`${idPrefix}-currency`} className={cx(styles, 'of-admin-label')}>
          Currency
        </label>
        <select
          id={`${idPrefix}-currency`}
          className={cx(styles, 'of-admin-select')}
          value={draft.currency}
          onChange={(e) => onUpdateDraft({ currency: e.target.value as UiOpenFinanceCurrency })}
        >
          {UI_OPEN_FINANCE_CURRENCIES.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      </div>
    </div>

    <div className={cx(styles, 'of-admin-field')} style={{ marginTop: 12 }}>
      <label htmlFor={`${idPrefix}-msg`} className={cx(styles, 'of-admin-label')}>
        Supporter Message
      </label>
      <textarea
        id={`${idPrefix}-msg`}
        className={cx(styles, 'of-admin-textarea')}
        value={draft.supporterMessage}
        onChange={(e) => onUpdateDraft({ supporterMessage: e.target.value })}
      />
    </div>
  </fieldset>
);

interface OpenFinancePlatformsFieldsetProps {
  readonly idPrefix: string;
  readonly platforms: readonly PlatformDraftRow[];
  readonly primaryPlatform: UiDonationPlatformId | '';
  readonly availablePlatformsToAdd: readonly UiDonationPlatformId[];
  readonly platformToAdd: UiDonationPlatformId;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly disabled?: boolean | undefined;
  readonly onSelectPrimary: (platform: UiDonationPlatformId) => void;
  readonly onUpdatePlatform: (platform: UiDonationPlatformId, patch: Partial<PlatformDraftRow>) => void;
  readonly onMovePlatform: (index: number, direction: -1 | 1) => void;
  readonly onRemovePlatform: (platform: UiDonationPlatformId) => void;
  readonly onSelectPlatformToAdd: (platform: UiDonationPlatformId) => void;
  readonly onAddPlatform: () => void;
}

export const OpenFinancePlatformsFieldset: React.FC<OpenFinancePlatformsFieldsetProps> = ({
  idPrefix,
  platforms,
  primaryPlatform,
  availablePlatformsToAdd,
  platformToAdd,
  fieldErrors,
  disabled,
  onSelectPrimary,
  onUpdatePlatform,
  onMovePlatform,
  onRemovePlatform,
  onSelectPlatformToAdd,
  onAddPlatform,
}) => (
  <fieldset className={cx(styles, 'of-admin-fieldset')} disabled={disabled}>
    <legend className={cx(styles, 'of-admin-legend')}>Donation Platforms (Strict HTTPS Allowlist)</legend>

    {platforms.map((row, idx) => {
      const spec = UI_DONATION_PLATFORM_REGISTRY[row.platform];
      const errKey = `platform.${row.platform}`;
      return (
        <div
          key={row.platform}
          className={cx(styles, 'of-admin-row-card')}
          data-testid={`admin-of-platform-${row.platform}`}
        >
          <div className={cx(styles, 'of-admin-row-head')}>
            <strong>{spec.name}</strong>
            <div className={cx(styles, 'of-admin-row-actions')}>
              <label className={cx(styles, 'of-switch-row')}>
                <input
                  type="radio"
                  className={cx(styles, 'of-radio-input')}
                  name={`${idPrefix}-primary-platform`}
                  aria-label={buildAccessibleName('Primary CTA', spec.name)}
                  checked={primaryPlatform === row.platform}
                  disabled={!row.enabled}
                  onChange={() => onSelectPrimary(row.platform)}
                />
                <span>Primary CTA</span>
              </label>
              <label className={cx(styles, 'of-switch-row')}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={row.enabled}
                  aria-label={buildAccessibleName('Enabled', spec.name)}
                  className={cx(styles, 'of-switch-input')}
                  checked={row.enabled}
                  onChange={(e) => onUpdatePlatform(row.platform, { enabled: e.target.checked })}
                />
                <span>Enabled</span>
              </label>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                aria-label={buildAccessibleName('Move Up', spec.name)}
                disabled={idx === 0}
                onClick={() => onMovePlatform(idx, -1)}
              >
                Move Up
              </button>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                aria-label={buildAccessibleName('Move Down', spec.name)}
                disabled={idx === platforms.length - 1}
                onClick={() => onMovePlatform(idx, 1)}
              >
                Move Down
              </button>
              <button
                type="button"
                className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
                aria-label={buildAccessibleName('Remove', spec.name)}
                onClick={() => onRemovePlatform(row.platform)}
              >
                Remove
              </button>
            </div>
          </div>

          <div className={cx(styles, 'of-admin-grid')}>
            <div className={cx(styles, 'of-admin-field')}>
              <label
                htmlFor={`${idPrefix}-plat-url-${row.platform}`}
                className={cx(styles, 'of-admin-label')}
              >
                Allowlisted URL or Handle
              </label>
              <input
                id={`${idPrefix}-plat-url-${row.platform}`}
                type="text"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                className={cx(styles, 'of-admin-input of-admin-mono-input')}
                placeholder={spec.placeholderUrl}
                value={row.urlOrHandle}
                aria-invalid={fieldErrors[errKey] ? 'true' : 'false'}
                aria-describedby={
                  fieldErrors[errKey]
                    ? `${idPrefix}-plat-url-${row.platform}-help ${idPrefix}-plat-url-${row.platform}-error`
                    : `${idPrefix}-plat-url-${row.platform}-help`
                }
                onChange={(e) => onUpdatePlatform(row.platform, { urlOrHandle: e.target.value })}
              />
              <span
                id={`${idPrefix}-plat-url-${row.platform}-help`}
                className={cx(styles, 'of-field-help')}
                translate="no"
              >
                Format: {spec.canonicalPrefix}
                {spec.handleExample}
              </span>
              {fieldErrors[errKey] && (
                <span
                  id={`${idPrefix}-plat-url-${row.platform}-error`}
                  className={cx(styles, 'of-field-error')}
                  role="alert"
                >
                  {fieldErrors[errKey]}
                </span>
              )}
            </div>

            <div className={cx(styles, 'of-admin-field')}>
              <label
                htmlFor={`${idPrefix}-plat-label-${row.platform}`}
                className={cx(styles, 'of-admin-label')}
              >
                Button Label
              </label>
              <input
                id={`${idPrefix}-plat-label-${row.platform}`}
                type="text"
                className={cx(styles, 'of-admin-input')}
                value={row.label}
                onChange={(e) => onUpdatePlatform(row.platform, { label: e.target.value })}
              />
            </div>
          </div>
        </div>
      );
    })}

    {availablePlatformsToAdd.length > 0 && (
      <div className={cx(styles, 'of-admin-row-actions')}>
        <select
          aria-label="Choose donation platform to add"
          className={cx(styles, 'of-admin-select of-admin-inline-select')}
          value={platformToAdd}
          onChange={(e) => onSelectPlatformToAdd(e.target.value as UiDonationPlatformId)}
        >
          {availablePlatformsToAdd.map((id) => (
            <option key={id} value={id}>
              {UI_DONATION_PLATFORM_REGISTRY[id].name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          onClick={onAddPlatform}
        >
          Add Platform
        </button>
      </div>
    )}
  </fieldset>
);

interface OpenFinanceFundingGoalFieldsetProps {
  readonly idPrefix: string;
  readonly draft: OpenFinanceDraftState;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly disabled?: boolean | undefined;
  readonly onUpdateDraft: (patch: Partial<OpenFinanceDraftState>) => void;
}

export const OpenFinanceFundingGoalFieldset: React.FC<OpenFinanceFundingGoalFieldsetProps> = ({
  idPrefix,
  draft,
  fieldErrors,
  disabled,
  onUpdateDraft,
}) => (
  <fieldset className={cx(styles, 'of-admin-fieldset')} disabled={disabled}>
    <legend className={cx(styles, 'of-admin-legend')}>Optional Funding Goal Progress</legend>
    <label className={cx(styles, 'of-switch-row')}>
      <input
        type="checkbox"
        role="switch"
        aria-checked={draft.goalEnabled}
        className={cx(styles, 'of-switch-input')}
        checked={draft.goalEnabled}
        onChange={(e) => onUpdateDraft({ goalEnabled: e.target.checked })}
      />
      <span>Show funding goal progress bar</span>
    </label>
    {draft.goalEnabled && (
      <div className={cx(styles, 'of-admin-grid')}>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-goal-period`} className={cx(styles, 'of-admin-label')}>
            Goal Period
          </label>
          <select
            id={`${idPrefix}-goal-period`}
            className={cx(styles, 'of-admin-select')}
            value={draft.goalPeriod}
            onChange={(e) =>
              onUpdateDraft({ goalPeriod: e.target.value === 'monthly' ? 'monthly' : 'annual' })
            }
          >
            <option value="annual">Annual</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-goal-target`} className={cx(styles, 'of-admin-label')}>
            Target Amount (0 uses operating cost)
          </label>
          <input
            id={`${idPrefix}-goal-target`}
            type="text"
            inputMode="decimal"
            spellCheck={false}
            autoComplete="off"
            className={cx(styles, 'of-admin-input of-admin-money-input')}
            value={draft.goalTargetText}
            aria-invalid={fieldErrors['goalTarget'] ? 'true' : 'false'}
            aria-describedby={fieldErrors['goalTarget'] ? `${idPrefix}-goal-target-error` : undefined}
            onChange={(e) => onUpdateDraft({ goalTargetText: e.target.value })}
          />
          {fieldErrors['goalTarget'] && (
            <span id={`${idPrefix}-goal-target-error`} className={cx(styles, 'of-field-error')}>
              {fieldErrors['goalTarget']}
            </span>
          )}
        </div>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-goal-received`} className={cx(styles, 'of-admin-label')}>
            Received So Far
          </label>
          <input
            id={`${idPrefix}-goal-received`}
            type="text"
            inputMode="decimal"
            spellCheck={false}
            autoComplete="off"
            className={cx(styles, 'of-admin-input of-admin-money-input')}
            value={draft.goalReceivedText}
            aria-invalid={fieldErrors['goalReceived'] ? 'true' : 'false'}
            aria-describedby={fieldErrors['goalReceived'] ? `${idPrefix}-goal-received-error` : undefined}
            onChange={(e) => onUpdateDraft({ goalReceivedText: e.target.value })}
          />
          {fieldErrors['goalReceived'] && (
            <span id={`${idPrefix}-goal-received-error`} className={cx(styles, 'of-field-error')}>
              {fieldErrors['goalReceived']}
            </span>
          )}
        </div>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-goal-label`} className={cx(styles, 'of-admin-label')}>
            Goal Label (optional)
          </label>
          <input
            id={`${idPrefix}-goal-label`}
            type="text"
            className={cx(styles, 'of-admin-input')}
            value={draft.goalLabel}
            onChange={(e) => onUpdateDraft({ goalLabel: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-goal-date`} className={cx(styles, 'of-admin-label')}>
            As-of Date (YYYY-MM-DD)
          </label>
          <input
            id={`${idPrefix}-goal-date`}
            type="text"
            spellCheck={false}
            autoComplete="off"
            className={cx(styles, 'of-admin-input of-admin-mono-input')}
            placeholder="2026-11-01"
            value={draft.goalAsOfDate}
            aria-invalid={fieldErrors['goalAsOfDate'] ? 'true' : 'false'}
            aria-describedby={fieldErrors['goalAsOfDate'] ? `${idPrefix}-goal-date-error` : undefined}
            onChange={(e) => onUpdateDraft({ goalAsOfDate: e.target.value })}
          />
          {fieldErrors['goalAsOfDate'] && (
            <span id={`${idPrefix}-goal-date-error`} className={cx(styles, 'of-field-error')}>
              {fieldErrors['goalAsOfDate']}
            </span>
          )}
        </div>
      </div>
    )}
  </fieldset>
);
