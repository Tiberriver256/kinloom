import type React from 'react';
import { useEffect, useRef } from 'react';
import { FieldError, RequiredMark } from '../../components/FormValidationPrimitives.js';
import { Select } from '../../components/Select.js';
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
import { buildFieldAriaProps, type FieldErrorMap } from '../../lib/formValidation.js';
import styles from './BookPublishing.module.css';
import type {
  BookPublishingFieldKey,
  BookSpecFormState,
  ShippingFormState,
} from './bookPublishingAdminState.js';

const EMPTY_FIELD_ERRORS: FieldErrorMap<BookPublishingFieldKey> = {};

interface BookPublishingOrderFieldsetProps {
  readonly idPrefix: string;
  readonly specForm?: BookSpecFormState | undefined;
  readonly branches?: readonly { readonly id: string; readonly label: string }[] | undefined;
  readonly publisherProvider?: string | undefined;
  readonly shippingForm: ShippingFormState;
  readonly estimate: UiBookEstimateResponse | null;
  readonly estimateStale?: boolean | undefined;
  readonly estimating: boolean;
  readonly submitting: boolean;
  readonly isProductionMode: boolean;
  readonly fieldErrors?: FieldErrorMap<BookPublishingFieldKey>;
  readonly onUpdateShipping: (patch: Partial<ShippingFormState>) => void;
  readonly onEstimate: () => void;
  readonly onSubmitJob: () => void;
}

function resolveOrderSubmitLabel(
  submitting: boolean,
  isProductionMode: boolean,
  publisherProvider: string
): string {
  if (submitting) {
    return 'Submitting…';
  }
  if (isProductionMode) {
    return 'Submit Paid Print Order';
  }
  return publisherProvider === 'lulu' ? 'Submit Lulu Sandbox Order' : 'Submit Offline Mock Order';
}

const OrderEstimateSummary: React.FC<{
  readonly estimate: UiBookEstimateResponse;
  readonly estimateStale: boolean;
}> = ({ estimate, estimateStale }) => (
  <>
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
    {estimateStale && (
      <p className={cx(styles, 'bp-warning-box')} role="status" data-testid="bp-quote-stale-notice">
        Estimate outdated. Re-estimate before submitting.
      </p>
    )}
    {estimate.quote.providerId === 'mock' && (
      <p className={cx(styles, 'bp-info-box')} role="status" data-testid="bp-mock-quote-notice">
        Offline mock estimate. Configure Lulu Print API credentials in{' '}
        <strong>Plugins &amp; Publishing → Archival Book Publishing &amp; POD</strong> for live pricing.
      </p>
    )}
  </>
);

const ProductionModeWarning: React.FC<{
  readonly idPrefix: string;
  readonly specForm?: BookSpecFormState | undefined;
  readonly branches: readonly { readonly id: string; readonly label: string }[];
  readonly shippingForm: ShippingFormState;
  readonly estimate: UiBookEstimateResponse | null;
  readonly estimateStale: boolean;
  readonly confirmError?: string | undefined;
  readonly onUpdateShipping: (patch: Partial<ShippingFormState>) => void;
}> = ({
  idPrefix,
  specForm,
  branches,
  shippingForm,
  estimate,
  estimateStale,
  confirmError,
  onUpdateShipping,
}) => {
  const productionWarningId = `${idPrefix}-production-warning`;
  const editionLabel = specForm?.edition === 'private' ? 'Private Family Edition' : 'Public Redacted Edition';
  const branchLabel = specForm?.branchId
    ? (branches.find((b) => b.id === specForm.branchId)?.label ?? specForm.branchId)
    : 'Entire Archive';
  const quantityLabel = `${shippingForm.quantity} ${shippingForm.quantity === 1 ? 'copy' : 'copies'}`;
  const freshEstimate = estimate && !estimateStale ? estimate : null;

  return (
    <div className={cx(styles, 'bp-warning-box')}>
      <span id={productionWarningId}>
        <strong>Production Mode Active:</strong> Submitting immediately places a paid hardcover print order
        for {quantityLabel} ({editionLabel}, {branchLabel}) billed to your configured Lulu account
        {freshEstimate
          ? ` (est. ${formatBookCurrencyCents(freshEstimate.quote.totalCostCents, freshEstimate.quote.currency)} to ${shippingForm.recipientName || 'recipient'})`
          : ''}
        . Orders cannot be canceled in Kinloom; cancel directly in your Lulu dashboard before printing begins.
        {estimate && estimateStale ? ' Estimate outdated. Re-estimate before submitting.' : ''}
      </span>
      <label className={cx(styles, 'bp-checkbox-row')}>
        <input
          id={`${idPrefix}-confirm-production`}
          type="checkbox"
          required
          className={cx(styles, 'bp-checkbox-input')}
          checked={shippingForm.confirmProductionOrder}
          {...buildFieldAriaProps({
            errorId: `${idPrefix}-confirm-production-error`,
            hasError: Boolean(confirmError),
            describedBy: [productionWarningId],
          })}
          onChange={(e) => onUpdateShipping({ confirmProductionOrder: e.target.checked })}
          data-testid="bp-confirm-production-checkbox"
        />
        <span>
          I confirm this paid production print order and shipping address. <RequiredMark />
        </span>
      </label>
      <FieldError id={`${idPrefix}-confirm-production-error`} message={confirmError} />
    </div>
  );
};

export const BookPublishingOrderFieldset: React.FC<BookPublishingOrderFieldsetProps> = ({
  idPrefix,
  specForm,
  branches = [],
  publisherProvider = 'mock',
  shippingForm,
  estimate,
  estimateStale = false,
  estimating,
  submitting,
  isProductionMode,
  fieldErrors = EMPTY_FIELD_ERRORS,
  onUpdateShipping,
  onEstimate,
  onSubmitJob,
}) => {
  const submitLabel = resolveOrderSubmitLabel(submitting, isProductionMode, publisherProvider);
  const { message: modeAnnouncement, announce: announceMode, clear: clearMode } = useStatusAnnouncement();
  const prevProductionModeRef = useRef<boolean>(isProductionMode);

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
            Recipient Name <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-name`}
            type="text"
            required
            autoComplete="name"
            className={cx(styles, 'bp-input')}
            value={shippingForm.recipientName}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-name-error`,
              hasError: Boolean(fieldErrors.recipientName),
            })}
            onChange={(e) => onUpdateShipping({ recipientName: e.target.value })}
          />
          <FieldError id={`${idPrefix}-ship-name-error`} message={fieldErrors.recipientName} />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-street`} className={cx(styles, 'bp-label')}>
            Street Address <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-street`}
            type="text"
            required
            autoComplete="street-address"
            className={cx(styles, 'bp-input')}
            value={shippingForm.street1}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-street-error`,
              hasError: Boolean(fieldErrors.street1),
            })}
            onChange={(e) => onUpdateShipping({ street1: e.target.value })}
          />
          <FieldError id={`${idPrefix}-ship-street-error`} message={fieldErrors.street1} />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-city`} className={cx(styles, 'bp-label')}>
            City <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-city`}
            type="text"
            required
            autoComplete="address-level2"
            className={cx(styles, 'bp-input')}
            value={shippingForm.city}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-city-error`,
              hasError: Boolean(fieldErrors.city),
            })}
            onChange={(e) => onUpdateShipping({ city: e.target.value })}
          />
          <FieldError id={`${idPrefix}-ship-city-error`} message={fieldErrors.city} />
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
            Postal Code <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-postal`}
            type="text"
            required
            spellCheck={false}
            autoComplete="postal-code"
            className={cx(styles, 'bp-input')}
            value={shippingForm.postalCode}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-postal-error`,
              hasError: Boolean(fieldErrors.postalCode),
            })}
            onChange={(e) => onUpdateShipping({ postalCode: e.target.value })}
          />
          <FieldError id={`${idPrefix}-ship-postal-error`} message={fieldErrors.postalCode} />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-country`} className={cx(styles, 'bp-label')}>
            Country (ISO-2) <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-country`}
            type="text"
            required
            maxLength={2}
            spellCheck={false}
            autoCapitalize="characters"
            autoComplete="country"
            className={cx(styles, 'bp-input')}
            value={shippingForm.countryCode}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-country-error`,
              hasError: Boolean(fieldErrors.countryCode),
            })}
            onChange={(e) => onUpdateShipping({ countryCode: e.target.value.toUpperCase() })}
          />
          <FieldError id={`${idPrefix}-ship-country-error`} message={fieldErrors.countryCode} />
        </div>
        <div className={cx(styles, 'bp-field')}>
          <label htmlFor={`${idPrefix}-ship-phone`} className={cx(styles, 'bp-label')}>
            Phone Number <RequiredMark />
          </label>
          <input
            id={`${idPrefix}-ship-phone`}
            type="tel"
            required
            spellCheck={false}
            autoComplete="tel"
            className={cx(styles, 'bp-input')}
            value={shippingForm.phoneNumber}
            {...buildFieldAriaProps({
              errorId: `${idPrefix}-ship-phone-error`,
              hasError: Boolean(fieldErrors.phoneNumber),
            })}
            onChange={(e) => onUpdateShipping({ phoneNumber: e.target.value })}
          />
          <FieldError id={`${idPrefix}-ship-phone-error`} message={fieldErrors.phoneNumber} />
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
          <Select
            id={`${idPrefix}-ship-level`}
            value={shippingForm.shippingLevel}
            onChange={(e) => onUpdateShipping({ shippingLevel: e.target.value as UiBookShippingLevel })}
          >
            {UI_BOOK_SHIPPING_LEVELS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {estimate && <OrderEstimateSummary estimate={estimate} estimateStale={estimateStale} />}

      {isProductionMode && (
        <ProductionModeWarning
          idPrefix={idPrefix}
          specForm={specForm}
          branches={branches}
          shippingForm={shippingForm}
          estimate={estimate}
          estimateStale={estimateStale}
          confirmError={fieldErrors.confirmProductionOrder}
          onUpdateShipping={onUpdateShipping}
        />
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
              {job.statusDetail ? (
                <div className={cx(styles, 'bp-job-meta')} data-testid={`bp-job-detail-${job.jobId}`}>
                  {job.statusDetail}
                </div>
              ) : null}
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
