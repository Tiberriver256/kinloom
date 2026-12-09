import type React from 'react';
import { useId } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import styles from './OpenFinance.module.css';
import {
  OpenFinanceAdminKpiGrid,
  OpenFinanceFundingGoalFieldset,
  OpenFinancePlatformsFieldset,
  OpenFinanceVisibilityFieldset,
} from './OpenFinanceAdminSections.js';
import { OpenFinanceCostItemsFieldset } from './OpenFinanceCostItemsFieldset.js';
import { formatTabularUtcDate } from './receiptNotesHelper.js';
import { useOpenFinanceAdmin } from './useOpenFinanceAdmin.js';

export const OpenFinanceAdminPanel: React.FC = () => {
  const idPrefix = useId();
  const admin = useOpenFinanceAdmin();
  const headingId = `${idPrefix}-of-admin-heading`;

  return (
    <section
      className={cx(layoutStyles, 'place-map-box')}
      aria-labelledby={headingId}
      data-testid="admin-open-finance-panel"
    >
      <div className={cx(styles, 'of-admin-header')}>
        <div>
          <h2 id={headingId} className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Open Finance &amp; Donations Ledger
          </h2>
          <p className={cx(styles, 'of-admin-subtitle')}>
            Publish transparent operating cost line items, optional HTTPS receipt links, and allowlisted
            community support platforms. Zero payment custody on this site.
          </p>
        </div>
        {admin.client && (
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
            disabled={admin.loading}
            onClick={() => {
              void admin.loadConfig();
            }}
          >
            {admin.loading ? 'Loading…' : 'Reload Ledger'}
          </button>
        )}
      </div>

      {admin.loadError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>Could not load Open Finance configuration: {admin.loadError}</p>
        </div>
      )}

      {admin.endpointDisabled && !admin.loadError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner')} role="status">
          <p>
            Server open-finance endpoints are not registered on this instance. Register{' '}
            <code translate="no">createOpenFinancePlugin()</code> in{' '}
            <code translate="no">@kinloom/server</code> to enable live editing.
          </p>
        </div>
      )}

      <OpenFinanceAdminKpiGrid
        previewTotals={admin.previewTotals}
        currency={admin.draft.currency}
        enabledPlatformCount={admin.draft.platforms.filter((p) => p.enabled).length}
      />

      <form onSubmit={(e) => void admin.handleSubmit(e)} aria-busy={admin.loading} noValidate>
        <OpenFinanceVisibilityFieldset
          idPrefix={idPrefix}
          draft={admin.draft}
          fieldErrors={admin.fieldErrors}
          disabled={admin.loading}
          onUpdateDraft={admin.updateDraft}
        />

        <OpenFinancePlatformsFieldset
          idPrefix={idPrefix}
          platforms={admin.draft.platforms}
          primaryPlatform={admin.draft.primaryPlatform}
          availablePlatformsToAdd={admin.availablePlatformsToAdd}
          platformToAdd={admin.platformToAdd}
          fieldErrors={admin.fieldErrors}
          disabled={admin.loading}
          onSelectPrimary={(platform) => admin.updateDraft({ primaryPlatform: platform })}
          onUpdatePlatform={admin.handleUpdatePlatform}
          onMovePlatform={admin.handleMovePlatform}
          onRemovePlatform={admin.handleRemovePlatform}
          onSelectPlatformToAdd={admin.setPlatformToAdd}
          onAddPlatform={admin.handleAddPlatform}
        />

        <OpenFinanceCostItemsFieldset
          idPrefix={idPrefix}
          costItems={admin.draft.costItems}
          currency={admin.draft.currency}
          previewTotals={admin.previewTotals}
          fieldErrors={admin.fieldErrors}
          disabled={admin.loading}
          onUpdateCostItem={admin.handleUpdateCostItem}
          onRemoveCostItem={admin.handleRemoveCostItem}
          onAddCostItem={admin.handleAddCostItem}
        />

        <OpenFinanceFundingGoalFieldset
          idPrefix={idPrefix}
          draft={admin.draft}
          fieldErrors={admin.fieldErrors}
          disabled={admin.loading}
          onUpdateDraft={admin.updateDraft}
        />

        <div className={cx(styles, 'of-admin-footer')}>
          <div>
            {admin.feedback.kind !== 'idle' && (
              <span
                className={cx(
                  styles,
                  `of-status-msg ${admin.feedback.kind === 'success' ? 'is-success' : 'is-error'}`
                )}
                role={admin.feedback.kind === 'error' ? 'alert' : 'status'}
              >
                {admin.feedback.message}
              </span>
            )}
            {admin.updatedAt && (
              <span className={cx(styles, 'of-field-help')} style={{ display: 'block' }}>
                Last updated{' '}
                <time dateTime={admin.updatedAt} title={admin.updatedAt}>
                  {formatTabularUtcDate(admin.updatedAt)}
                </time>
                {admin.updatedBy ? ` by ${admin.updatedBy}` : ''}
              </span>
            )}
          </div>
          {admin.client && (
            <button
              type="submit"
              className={cx(wikiChromeStyles, 'wiki-btn-primary')}
              disabled={admin.loading || admin.saving || admin.endpointDisabled}
            >
              {admin.saving ? 'Saving…' : 'Save Open Finance Settings'}
            </button>
          )}
        </div>
      </form>
    </section>
  );
};
