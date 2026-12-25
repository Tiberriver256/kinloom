import type React from 'react';
import { useId } from 'react';
import { StatusAnnouncer } from '../../components/StatusAnnouncer.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx } from '../../lib/cx.js';
import layoutStyles from '../../styles/Layout.module.css';
import styles from './BookPublishing.module.css';
import { BookPublishingBackendSection } from './BookPublishingBackendSection.js';
import { BookPublishingJobsSection, BookPublishingOrderFieldset } from './BookPublishingOrderSection.js';
import { BookPublishingKpiGrid, BookPublishingSpecFieldset } from './BookPublishingReadinessSection.js';
import { UI_PREPRESS_TRIM_SPECS } from './prepressPreview.js';
import { useBookPublishingAdmin } from './useBookPublishingAdmin.js';

export const BookPublishingAdminPanel: React.FC = () => {
  const idPrefix = useId();
  const admin = useBookPublishingAdmin();
  const headingId = `${idPrefix}-book-pub-heading`;
  const trimShortLabel = UI_PREPRESS_TRIM_SPECS[admin.specForm.trimPreset].shortLabel;

  return (
    <section
      ref={admin.panelRef}
      className={cx(layoutStyles, 'place-map-box')}
      aria-labelledby={headingId}
      data-testid="admin-book-publishing-panel"
    >
      <div className={cx(styles, 'bp-header')}>
        <div>
          <h2 id={headingId} className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Archival Hardcover Book Publishing
          </h2>
          <p className={cx(styles, 'bp-subtitle')}>
            Prepare print-ready hardcover books with living-person privacy protection, estimate print
            shipping, and manage automatic editions.
          </p>
        </div>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          disabled={admin.loading}
          onClick={() => {
            void admin.loadStatus();
          }}
        >
          {admin.loading ? 'Loading…' : 'Refresh Readiness'}
        </button>
      </div>

      {admin.loadError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')}>
          <p>Could not load book publishing status: {admin.loadError}</p>
        </div>
      )}

      {admin.endpointDisabled && !admin.loadError && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner')} data-testid="bp-disabled-banner">
          <p>
            Book publishing is not enabled on this server. Contact your site administrator or self-hosting
            operator to enable print-ready editions and automatic publishing.
          </p>
          <details className={cx(styles, 'bp-tech-details')} data-testid="bp-disabled-tech-details">
            <summary className={cx(styles, 'bp-tech-summary')}>Technical details</summary>
            <p className={cx(styles, 'bp-tech-body')}>
              Server book publishing endpoints are not registered on this instance. Enable the book publishing
              server plugin in your server configuration to allow book compilation and print-on-demand
              fulfillment.
            </p>
          </details>
        </div>
      )}

      {admin.status && (
        <>
          <BookPublishingKpiGrid
            status={admin.status}
            livePrepress={admin.livePrepress}
            trimShortLabel={trimShortLabel}
          />

          <BookPublishingBackendSection idPrefix={idPrefix} />

          <BookPublishingSpecFieldset
            idPrefix={idPrefix}
            status={admin.status}
            specForm={admin.specForm}
            livePrepress={admin.livePrepress}
            compiled={admin.compiled}
            compiling={admin.compiling}
            isCachedRenderUpToDate={admin.isCachedRenderUpToDate}
            archiveContentChanged={admin.archiveContentChanged}
            fieldErrors={admin.fieldErrors}
            onUpdateSpec={admin.updateSpec}
            onCompile={() => {
              void admin.handleCompile();
            }}
          />

          <BookPublishingOrderFieldset
            idPrefix={idPrefix}
            shippingForm={admin.shippingForm}
            estimate={admin.estimate}
            estimating={admin.estimating}
            submitting={admin.submitting}
            isProductionMode={admin.isProductionMode}
            fieldErrors={admin.fieldErrors}
            onUpdateShipping={admin.updateShipping}
            onEstimate={() => {
              void admin.handleEstimate();
            }}
            onSubmitJob={() => {
              void admin.handleSubmitJob();
            }}
          />

          {admin.feedback.kind !== 'idle' && (
            <p
              className={cx(
                styles,
                admin.feedback.kind === 'success' ? 'bp-feedback is-success' : 'bp-feedback is-error'
              )}
              data-testid="bp-feedback"
            >
              {admin.feedback.message}
            </p>
          )}

          {admin.jobs.length > 0 && (
            <BookPublishingJobsSection
              jobs={admin.jobs}
              refreshingJobId={admin.refreshingJobId}
              onRefreshJob={(jobId) => {
                void admin.handleRefreshJob(jobId);
              }}
            />
          )}
        </>
      )}

      <StatusAnnouncer message={admin.statusAnnouncement} politeness="polite" />
      <StatusAnnouncer message={admin.errorAnnouncement} politeness="assertive" />
    </section>
  );
};
