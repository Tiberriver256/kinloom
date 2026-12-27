import type React from 'react';
import { useId, useMemo } from 'react';
import { ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { cx } from '../../lib/cx.js';
import type { UiOpenFinancePublicSummary } from '../../lib/openFinanceModel.js';
import layoutStyles from '../../styles/Layout.module.css';
import styles from './OpenFinance.module.css';
import { useOpenFinanceContext } from './OpenFinanceContext.js';
import {
  getSafeDonationPlatforms,
  OpenFinanceCategoryBarsSection,
  OpenFinanceFundingGoalSection,
  OpenFinanceKpiGrid,
  OpenFinanceLedgerSection,
  OpenFinancePlatformsSection,
} from './OpenFinanceSupportSections.js';
import { buildCategoryMonthlyBars } from './receiptNotesHelper.js';

const OpenFinancePublishedContent: React.FC<{
  readonly summary: UiOpenFinancePublicSummary;
  readonly idPrefix: string;
}> = ({ summary, idPrefix }) => {
  const categoryBars = useMemo(
    () => buildCategoryMonthlyBars(summary.cost_items, summary.totals.monthly_operating_cents),
    [summary]
  );
  const safePlatforms = useMemo(() => getSafeDonationPlatforms(summary.platforms), [summary.platforms]);

  const hasCostItems = summary.cost_items.length > 0;
  const hasPlatforms = safePlatforms.length > 0;
  const showKpiGrid = hasCostItems || hasPlatforms;

  return (
    <div data-testid="open-finance-support-page">
      <header className={cx(styles, 'of-hero')}>
        <p className={cx(styles, 'of-eyebrow')}>Open Operating Ledger</p>
        <h1 className={cx(styles, 'of-title')}>{summary.page_title}</h1>
        {summary.supporter_message && <p className={cx(styles, 'of-message')}>{summary.supporter_message}</p>}
        <p className={cx(styles, 'of-custody-note')}>
          Contributions open directly on the external support platforms listed below. This family archive
          never collects payment details or processes payments on this site.
        </p>
      </header>

      {showKpiGrid && (
        <OpenFinanceKpiGrid
          totals={summary.totals}
          currency={summary.currency}
          hasCostItems={hasCostItems}
          platformCount={safePlatforms.length}
        />
      )}

      {summary.funding_goal && (
        <OpenFinanceFundingGoalSection
          headingId={`${idPrefix}-goal-heading`}
          fundingGoal={summary.funding_goal}
          currency={summary.currency}
        />
      )}

      {hasPlatforms && (
        <OpenFinancePlatformsSection headingId={`${idPrefix}-platforms-heading`} platforms={safePlatforms} />
      )}

      {categoryBars.length > 0 && (
        <OpenFinanceCategoryBarsSection
          headingId={`${idPrefix}-category-heading`}
          categoryBars={categoryBars}
          monthlyOperatingCents={summary.totals.monthly_operating_cents}
          currency={summary.currency}
        />
      )}

      <OpenFinanceLedgerSection headingId={`${idPrefix}-ledger-heading`} summary={summary} />
    </div>
  );
};

export const OpenFinanceSupportPage: React.FC = () => {
  const { summary, loading, error, refreshPublicSummary } = useOpenFinanceContext();
  const archiveData = useOptionalArchiveData();
  const idPrefix = useId();

  const publishedPageTitle = summary?.visibility.show_support_page
    ? summary.page_title.trim() || 'Open Finance & Support'
    : undefined;
  useDocumentTitle(publishedPageTitle, {
    siteTitle: archiveData?.siteConfig.site.title,
    enabled: Boolean(publishedPageTitle),
  });

  let content: React.ReactNode;
  if (loading && !summary) {
    content = (
      <section className={cx(styles, 'of-section')} aria-live="polite" data-testid="open-finance-loading">
        <p className={cx(styles, 'of-message')}>Loading archive support details…</p>
      </section>
    );
  } else if (error && !summary) {
    content = (
      <section className={cx(styles, 'of-section')} role="alert" data-testid="open-finance-error">
        <h1 className={cx(styles, 'of-title')}>Open Finance &amp; Support</h1>
        <p className={cx(styles, 'of-message')}>Could not load archive operating cost details: {error}</p>
        <button
          type="button"
          className={cx(styles, 'of-cta-link')}
          onClick={() => {
            void refreshPublicSummary();
          }}
        >
          Try again
        </button>
      </section>
    );
  } else if (!summary?.visibility.show_support_page) {
    content = (
      <section className={cx(styles, 'of-section')} data-testid="open-finance-unpublished">
        <h1 className={cx(styles, 'of-title')}>Open Finance &amp; Support</h1>
        <p className={cx(styles, 'of-message')}>
          This archive has not published a public Open Finance or donation page.
        </p>
      </section>
    );
  } else {
    content = <OpenFinancePublishedContent summary={summary} idPrefix={idPrefix} />;
  }

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <ArchivalPageShell variant="standard">{content}</ArchivalPageShell>
      <KinloomFooter />
    </div>
  );
};
