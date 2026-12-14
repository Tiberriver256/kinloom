import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  formatCostCadenceLabel,
  formatCostCategoryLabel,
  formatUiCurrencyCents,
  parseDecimalMoneyToCents,
  UI_OPEN_FINANCE_COST_CADENCES,
  UI_OPEN_FINANCE_COST_CATEGORIES,
  type UiOpenFinanceCostCadence,
  type UiOpenFinanceCostCategory,
  type UiOpenFinanceCostTotals,
  type UiOpenFinanceCurrency,
} from '../../lib/openFinanceModel.js';
import styles from './OpenFinance.module.css';
import type { CostItemDraftRow } from './openFinanceAdminDraft.js';

interface CostItemDraftCardProps {
  readonly idPrefix: string;
  readonly item: CostItemDraftRow;
  readonly currency: UiOpenFinanceCurrency;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly onUpdate: (id: string, patch: Partial<CostItemDraftRow>) => void;
  readonly onRemove: (id: string) => void;
}

const CostItemDraftCard: React.FC<CostItemDraftCardProps> = ({
  idPrefix,
  item,
  currency,
  fieldErrors,
  onUpdate,
  onRemove,
}) => {
  const itemName = item.label.trim() || item.id;
  return (
    <div className={cx(styles, 'of-admin-row-card')} data-testid={`admin-of-cost-${item.id}`}>
      <div className={cx(styles, 'of-admin-row-head')}>
        <strong>{itemName}</strong>
        <div className={cx(styles, 'of-admin-row-actions')}>
          <label className={cx(styles, 'of-switch-row')}>
            <input
              type="checkbox"
              role="switch"
              aria-checked={item.active}
              aria-label={buildAccessibleName('Active', itemName)}
              className={cx(styles, 'of-switch-input')}
              checked={item.active}
              onChange={(e) => onUpdate(item.id, { active: e.target.checked })}
            />
            <span>Active</span>
          </label>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
            aria-label={buildAccessibleName('Remove Item', itemName)}
            onClick={() => onRemove(item.id)}
          >
            Remove Item
          </button>
        </div>
      </div>

      <div className={cx(styles, 'of-admin-grid')}>
        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-label-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Item Label
          </label>
          <input
            id={`${idPrefix}-cost-label-${item.id}`}
            type="text"
            className={cx(styles, 'of-admin-input')}
            value={item.label}
            aria-invalid={fieldErrors[`cost.${item.id}.label`] ? 'true' : 'false'}
            aria-describedby={
              fieldErrors[`cost.${item.id}.label`] ? `${idPrefix}-cost-label-${item.id}-error` : undefined
            }
            onChange={(e) => onUpdate(item.id, { label: e.target.value })}
          />
          {fieldErrors[`cost.${item.id}.label`] && (
            <span id={`${idPrefix}-cost-label-${item.id}-error`} className={cx(styles, 'of-field-error')}>
              {fieldErrors[`cost.${item.id}.label`]}
            </span>
          )}
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-cat-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Category
          </label>
          <select
            id={`${idPrefix}-cost-cat-${item.id}`}
            className={cx(styles, 'of-admin-select')}
            value={item.category}
            onChange={(e) => onUpdate(item.id, { category: e.target.value as UiOpenFinanceCostCategory })}
          >
            {UI_OPEN_FINANCE_COST_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {formatCostCategoryLabel(cat)}
              </option>
            ))}
          </select>
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-cad-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Cadence
          </label>
          <select
            id={`${idPrefix}-cost-cad-${item.id}`}
            className={cx(styles, 'of-admin-select')}
            value={item.cadence}
            onChange={(e) => onUpdate(item.id, { cadence: e.target.value as UiOpenFinanceCostCadence })}
          >
            {UI_OPEN_FINANCE_COST_CADENCES.map((cad) => (
              <option key={cad} value={cad}>
                {formatCostCadenceLabel(cad)}
              </option>
            ))}
          </select>
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-amt-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Amount ({currency})
          </label>
          <input
            id={`${idPrefix}-cost-amt-${item.id}`}
            type="text"
            inputMode="decimal"
            spellCheck={false}
            autoComplete="off"
            className={cx(styles, 'of-admin-input of-admin-money-input')}
            value={item.amountText}
            aria-invalid={fieldErrors[`cost.${item.id}.amount`] ? 'true' : 'false'}
            aria-describedby={
              fieldErrors[`cost.${item.id}.amount`] ? `${idPrefix}-cost-amt-${item.id}-error` : undefined
            }
            onChange={(e) => onUpdate(item.id, { amountText: e.target.value })}
          />
          {fieldErrors[`cost.${item.id}.amount`] && (
            <span id={`${idPrefix}-cost-amt-${item.id}-error`} className={cx(styles, 'of-field-error')}>
              {fieldErrors[`cost.${item.id}.amount`]}
            </span>
          )}
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-vendor-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Vendor (optional)
          </label>
          <input
            id={`${idPrefix}-cost-vendor-${item.id}`}
            type="text"
            className={cx(styles, 'of-admin-input')}
            value={item.vendor}
            onChange={(e) => onUpdate(item.id, { vendor: e.target.value })}
          />
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-receipt-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Receipt URL (optional HTTPS)
          </label>
          <input
            id={`${idPrefix}-cost-receipt-${item.id}`}
            type="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://example.org/receipts/2026-hosting.pdf"
            className={cx(styles, 'of-admin-input of-admin-mono-input')}
            value={item.receiptUrl}
            aria-invalid={fieldErrors[`cost.${item.id}.receiptUrl`] ? 'true' : 'false'}
            aria-describedby={
              fieldErrors[`cost.${item.id}.receiptUrl`]
                ? `${idPrefix}-cost-receipt-${item.id}-error`
                : undefined
            }
            onChange={(e) => onUpdate(item.id, { receiptUrl: e.target.value })}
          />
          {fieldErrors[`cost.${item.id}.receiptUrl`] && (
            <span
              id={`${idPrefix}-cost-receipt-${item.id}-error`}
              className={cx(styles, 'of-field-error')}
              role="alert"
            >
              {fieldErrors[`cost.${item.id}.receiptUrl`]}
            </span>
          )}
        </div>

        <div className={cx(styles, 'of-admin-field')}>
          <label htmlFor={`${idPrefix}-cost-date-${item.id}`} className={cx(styles, 'of-admin-label')}>
            Invoice Date (optional YYYY-MM-DD)
          </label>
          <input
            id={`${idPrefix}-cost-date-${item.id}`}
            type="date"
            className={cx(styles, 'of-admin-input of-admin-mono-input')}
            value={item.incurredDate}
            aria-invalid={fieldErrors[`cost.${item.id}.incurredDate`] ? 'true' : 'false'}
            aria-describedby={
              fieldErrors[`cost.${item.id}.incurredDate`]
                ? `${idPrefix}-cost-date-${item.id}-error`
                : undefined
            }
            onChange={(e) => onUpdate(item.id, { incurredDate: e.target.value })}
          />
          {fieldErrors[`cost.${item.id}.incurredDate`] && (
            <span
              id={`${idPrefix}-cost-date-${item.id}-error`}
              className={cx(styles, 'of-field-error')}
              role="alert"
            >
              {fieldErrors[`cost.${item.id}.incurredDate`]}
            </span>
          )}
        </div>
      </div>

      <div className={cx(styles, 'of-admin-field')} style={{ marginTop: 10 }}>
        <label htmlFor={`${idPrefix}-cost-notes-${item.id}`} className={cx(styles, 'of-admin-label')}>
          Line Item Notes (optional)
        </label>
        <textarea
          id={`${idPrefix}-cost-notes-${item.id}`}
          rows={2}
          className={cx(styles, 'of-admin-textarea of-admin-notes-textarea')}
          value={item.notes}
          onChange={(e) => onUpdate(item.id, { notes: e.target.value })}
        />
      </div>
    </div>
  );
};

const DraftLedgerPreviewTable: React.FC<{
  readonly costItems: readonly CostItemDraftRow[];
  readonly currency: UiOpenFinanceCurrency;
  readonly previewTotals: UiOpenFinanceCostTotals;
}> = ({ costItems, currency, previewTotals }) => (
  <div
    // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
    tabIndex={0}
    role="region"
    aria-label="Draft operating ledger summary"
    className={cx(styles, 'of-admin-preview-wrap')}
  >
    <table className={cx(styles, 'of-table')} aria-label="Draft operating ledger summary">
      <thead>
        <tr>
          <th scope="col">Line Item</th>
          <th scope="col" className={cx(styles, 'of-nowrap')}>
            Cadence
          </th>
          <th scope="col" className={cx(styles, 'of-table-num')}>
            Billed
          </th>
          <th scope="col" className={cx(styles, 'of-table-num')}>
            Monthly Equiv.
          </th>
          <th scope="col" className={cx(styles, 'of-table-num')}>
            Annual Equiv.
          </th>
        </tr>
      </thead>
      <tbody>
        {costItems.map((row) => {
          const cents = parseDecimalMoneyToCents(row.amountText) ?? 0;
          const isRecurring = row.active && row.cadence !== 'one_time';
          const monthlyEq = !isRecurring ? null : row.cadence === 'monthly' ? cents : Math.round(cents / 12);
          const annualEq = !isRecurring ? null : row.cadence === 'monthly' ? cents * 12 : cents;
          return (
            <tr key={`preview-${row.id}`}>
              <th scope="row">{row.label.trim() || row.id}</th>
              <td className={cx(styles, 'of-nowrap')}>
                {row.active ? formatCostCadenceLabel(row.cadence) : 'Inactive'}
              </td>
              <td className={cx(styles, 'of-table-num')} translate="no">
                {formatUiCurrencyCents(cents, currency)}
              </td>
              <td className={cx(styles, 'of-table-num')} translate="no">
                {monthlyEq === null ? '—' : formatUiCurrencyCents(monthlyEq, currency)}
              </td>
              <td className={cx(styles, 'of-table-num')} translate="no">
                {annualEq === null ? '—' : formatUiCurrencyCents(annualEq, currency)}
              </td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colSpan={3}>
            Draft Recurring Totals
          </th>
          <td className={cx(styles, 'of-table-num')} translate="no">
            {formatUiCurrencyCents(previewTotals.monthly_operating_cents, currency)}
          </td>
          <td className={cx(styles, 'of-table-num')} translate="no">
            {formatUiCurrencyCents(previewTotals.annual_operating_cents, currency)}
          </td>
        </tr>
      </tfoot>
    </table>
  </div>
);

interface OpenFinanceCostItemsFieldsetProps {
  readonly idPrefix: string;
  readonly costItems: readonly CostItemDraftRow[];
  readonly currency: UiOpenFinanceCurrency;
  readonly previewTotals: UiOpenFinanceCostTotals;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly disabled?: boolean | undefined;
  readonly onUpdateCostItem: (id: string, patch: Partial<CostItemDraftRow>) => void;
  readonly onRemoveCostItem: (id: string) => void;
  readonly onAddCostItem: () => void;
}

export const OpenFinanceCostItemsFieldset: React.FC<OpenFinanceCostItemsFieldsetProps> = ({
  idPrefix,
  costItems,
  currency,
  previewTotals,
  fieldErrors,
  disabled,
  onUpdateCostItem,
  onRemoveCostItem,
  onAddCostItem,
}) => (
  <fieldset className={cx(styles, 'of-admin-fieldset')} disabled={disabled}>
    <legend className={cx(styles, 'of-admin-legend')}>Operating Cost Breakdown</legend>
    {costItems.map((item) => (
      <CostItemDraftCard
        key={item.id}
        idPrefix={idPrefix}
        item={item}
        currency={currency}
        fieldErrors={fieldErrors}
        onUpdate={onUpdateCostItem}
        onRemove={onRemoveCostItem}
      />
    ))}

    <button
      type="button"
      className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
      onClick={onAddCostItem}
    >
      Add Cost Item
    </button>

    {costItems.length > 0 && (
      <DraftLedgerPreviewTable costItems={costItems} currency={currency} previewTotals={previewTotals} />
    )}
  </fieldset>
);
