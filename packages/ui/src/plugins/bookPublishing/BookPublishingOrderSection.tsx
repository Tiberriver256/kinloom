import type React from 'react';
import { useEffect, useRef } from 'react';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import {
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  formatBookTimestampLabel,
  UI_BOOK_SHIPPING_LEVELS,
  type UiBookEstimateResponse,
  type UiBookPrintJob,
  type UiBookShippingLevel,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import type { ShippingFormState } from './bookPublishingAdminState.js';

interface BookPublishingOrderFieldsetProps {
  readonly idPrefix: string;
  readonly shippingForm: ShippingFormState;
  readonly estimate: UiBookEstimateResponse | null;
  readonly estimating: boolean;
  readonly submitting: boolean;
  readonly isProductionMode: boolean;
  readonly onUpdateShipping: (patch: Partial<ShippingFormState>) => void;
  readonly onEstimate: () => void;
  readonly onSubmitJob: () => void;
}

export const BookPublishingOrderFieldset: React.FC<BookPublishingOrderFieldsetProps> = ({
  idPrefix,
  shippingForm,
  estimate,
  estimating,
  submitting,
  isProductionMode,
  onUpdateShipping,
  onEstimate,
  onSubmitJob,
}) => {
  const submitLabel = submitting
    ? 'Submitting…'
    : isProductionMode
      ? 'Submit Paid Print Order'
      : 'Submit Sandbox Test Order';
  const productionWarningId = `${idPrefix}-production-warning`;
  const { message: modeAnnouncement, announce: announceMode, clear: clearMode } = useStatusAnnouncement();
  const prevProductionModeRef = useRef<boolean>(false);

  useEffect(() => {
    const wasProduction = prevProductionModeRef.current;
    prevProductionModeRef.current = isProductionMode;
    if (isProductionMode && !wasProduction) {
      announceMode(
        'Production Mode Active: Submitting places a real paid hardcover print order with Lulu Print API. Confirmation required.'
      );
    } else if (!isProductionMode && wasProduction) {
      clearMode();
    }
  }, [isProductionMode, announceMode, clearMode]);

  return (
    <fieldset className={cx(styles, 'bp-fieldset')}>
      <legend className={cx(styles, 'bp-legend')}>2. Print-on-Demand Quote &amp; Order Submission</legend>
      <StatusAnnouncer message={modeAnnouncement} />
      <div className={cx(styles, 'bp-grid')}>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-name`} className={cx(styles, 'bp-label')}>
            Recipient Name
          </label>
          <input
            id={`${idPrefix}-ship-name`}
            type="text"
            autoComplete="name"
            className={cx(styles, 'bp-input')}
            value={shippingForm.recipientName}
            onChange={(e) => onUpdateShipping({ recipientName: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-street`} className={cx(styles, 'bp-label')}>
            Street Address
          </label>
          <input
            id={`${idPrefix}-ship-street`}
            type="text"
            autoComplete="street-address"
            className={cx(styles, 'bp-input')}
            value={shippingForm.street1}
            onChange={(e) => onUpdateShipping({ street1: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-city`} className={cx(styles, 'bp-label')}>
            City
          </label>
          <input
            id={`${idPrefix}-ship-city`}
            type="text"
            autoComplete="address-level2"
            className={cx(styles, 'bp-input')}
            value={shippingForm.city}
            onChange={(e) => onUpdateShipping({ city: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-state`} className={cx(styles, 'bp-label')}>
            State / Region
          </label>
          <input
            id={`${idPrefix}-ship-state`}
            type="text"
            spellCheck={false}
            autoComplete="address-level1"
            className={cx(styles, 'bp-input')}
            value={shippingForm.stateCode}
            onChange={(e) => onUpdateShipping({ stateCode: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-postal`} className={cx(styles, 'bp-label')}>
            Postal Code
          </label>
          <input
            id={`${idPrefix}-ship-postal`}
            type="text"
            spellCheck={false}
            autoComplete="postal-code"
            className={cx(styles, 'bp-input')}
            value={shippingForm.postalCode}
            onChange={(e) => onUpdateShipping({ postalCode: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-country`} className={cx(styles, 'bp-label')}>
            Country (ISO-2)
          </label>
          <input
            id={`${idPrefix}-ship-country`}
            type="text"
            maxLength={2}
            spellCheck={false}
            autoCapitalize="characters"
            autoComplete="country"
            className={cx(styles, 'bp-input')}
            value={shippingForm.countryCode}
            onChange={(e) => onUpdateShipping({ countryCode: e.target.value.toUpperCase() })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-phone`} className={cx(styles, 'bp-label')}>
            Phone Number
          </label>
          <input
            id={`${idPrefix}-ship-phone`}
            type="tel"
            spellCheck={false}
            autoComplete="tel"
            className={cx(styles, 'bp-input')}
            value={shippingForm.phoneNumber}
            onChange={(e) => onUpdateShipping({ phoneNumber: e.target.value })}
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-qty`} className={cx(styles, 'bp-label')}>
            Quantity
          </label>
          <input
            id={`${idPrefix}-qty`}
            type="number"
            min={1}
            max={250}
            inputMode="numeric"
            className={cx(styles, 'bp-input')}
            value={shippingForm.quantity}
            onChange={(e) =>
              onUpdateShipping({ quantity: Math.max(1, Number.parseInt(e.target.value, 10) || 1) })
            }
          />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-level`} className={cx(styles, 'bp-label')}>
            Shipping Speed
          </label>
          <select
            id={`${idPrefix}-ship-level`}
            className={cx(styles, 'bp-select')}
            value={shippingForm.shippingLevel}
            onChange={(e) => onUpdateShipping({ shippingLevel: e.target.value as UiBookShippingLevel })}
          >
            {UI_BOOK_SHIPPING_LEVELS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {estimate && (
        <div className={cx(styles, 'bp-quote-grid')} data-testid="bp-quote-summary">
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Manufacturing</span>
            <span className={cx(styles, 'bp-kpi-value')}>
              {formatBookCurrencyCents(estimate.quote.manufacturingCostCents, estimate.quote.currency)}
            </span>
          </div>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Shipping</span>
            <span className={cx(styles, 'bp-kpi-value')}>
              {formatBookCurrencyCents(estimate.quote.shippingCostCents, estimate.quote.currency)}
            </span>
          </div>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Tax &amp; Fees</span>
            <span className={cx(styles, 'bp-kpi-value')}>
              {formatBookCurrencyCents(
                estimate.quote.taxCents + estimate.quote.fulfillmentFeeCents,
                estimate.quote.currency
              )}
            </span>
          </div>
          <div className={cx(styles, 'bp-kpi-card')}>
            <span className={cx(styles, 'bp-kpi-label')}>Estimated Total</span>
            <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-quote-total">
              {formatBookCurrencyCents(estimate.quote.totalCostCents, estimate.quote.currency)}
            </span>
          </div>
        </div>
      )}

      {isProductionMode && (
        <div className={cx(styles, 'bp-warning-box')}>
          <span id={productionWarningId}>
            <strong>Production Mode Active:</strong> Submitting places a real paid hardcover print order with
            Lulu Print API
            {estimate
              ? ` (${formatBookCurrencyCents(estimate.quote.totalCostCents, estimate.quote.currency)} to ${shippingForm.recipientName || 'recipient'})`
              : ''}
            .
          </span>
          <label className={cx(styles, 'bp-checkbox-row')}>
            <input
              type="checkbox"
              className={cx(styles, 'bp-checkbox-input')}
              aria-describedby={productionWarningId}
              checked={shippingForm.confirmProductionOrder}
              onChange={(e) => onUpdateShipping({ confirmProductionOrder: e.target.checked })}
              data-testid="bp-confirm-production-checkbox"
            />
            <span>I confirm this paid production print order and shipping address.</span>
          </label>
        </div>
      )}

      <div className={cx(styles, 'bp-actions-row')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
          disabled={estimating}
          onClick={onEstimate}
          data-testid="bp-estimate-btn"
        >
          {estimating ? 'Estimating…' : 'Estimate Print & Shipping Cost'}
        </button>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          disabled={submitting}
          onClick={onSubmitJob}
          data-testid="bp-submit-job-btn"
        >
          {submitLabel}
        </button>
      </div>
    </fieldset>
  );
};

interface BookPublishingJobsSectionProps {
  readonly jobs: readonly UiBookPrintJob[];
  readonly refreshingJobId: string | null;
  readonly onRefreshJob: (jobId: string) => void;
}

export const BookPublishingJobsSection: React.FC<BookPublishingJobsSectionProps> = ({
  jobs,
  refreshingJobId,
  onRefreshJob,
}) => (
  <fieldset className={cx(styles, 'bp-fieldset')}>
    <legend className={cx(styles, 'bp-legend')}>3. Print Job Status Tracker</legend>
    <div className={cx(styles, 'bp-job-list')} data-testid="bp-jobs-list">
      {jobs.map((job) => {
        const jobUpdatedLabel = formatBookTimestampLabel(job.updatedAt);
        return (
          <div key={job.jobId} className={cx(styles, 'bp-job-row')} data-testid={`bp-job-${job.jobId}`}>
            <div className={cx(styles, 'bp-job-info')}>
              <strong>{job.title}</strong>{' '}
              <span className={cx(styles, 'bp-status-pill')}>{formatBookJobStatusLabel(job.status)}</span>
              <div className={cx(styles, 'bp-job-meta')}>
                ID: {job.jobId} · Qty: {job.quantity} · {job.sandbox ? 'Sandbox' : 'Production'}
                {job.updatedAt && jobUpdatedLabel ? (
                  <>
                    {' '}
                    · Updated{' '}
                    <time
                      dateTime={job.updatedAt}
                      title={job.updatedAt}
                      data-testid={`bp-job-time-${job.jobId}`}
                    >
                      {jobUpdatedLabel}
                    </time>
                  </>
                ) : null}
                {job.trackingUrls.length > 0 ? (
                  <>
                    {' '}
                    · Tracking:{' '}
                    {job.trackingUrls.map((url, idx) => (
                      <span key={url}>
                        {idx > 0 ? ', ' : ''}
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className={cx(styles, 'bp-tracking-link')}
                        >
                          {job.trackingUrls.length > 1 ? `Shipment ${idx + 1}` : 'Carrier Link'}
                        </a>
                      </span>
                    ))}
                  </>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
              disabled={refreshingJobId === job.jobId}
              onClick={() => {
                onRefreshJob(job.jobId);
              }}
            >
              {refreshingJobId === job.jobId ? 'Checking…' : 'Refresh Status'}
            </button>
          </div>
        );
      })}
    </div>
  </fieldset>
);
