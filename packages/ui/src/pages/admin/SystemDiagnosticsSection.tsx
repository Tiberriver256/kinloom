import type { AdminDiagnosticsReport } from '@kinloom/core';
import type React from 'react';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import { SystemDiagnosticsActions, SystemDiagnosticsSummaryCards } from './SystemDiagnosticsCards.js';
import diagStyles from './SystemDiagnosticsSection.module.css';
import { SystemDiagnosticsTables } from './SystemDiagnosticsTables.js';
import { useSystemDiagnosticsState } from './useSystemDiagnosticsState.js';

export interface SystemDiagnosticsSectionProps {
  readonly report: AdminDiagnosticsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly maxIssueUrlLength?: number;
}

export const SystemDiagnosticsSection: React.FC<SystemDiagnosticsSectionProps> = ({
  report,
  loading,
  error,
  supported,
  onRefresh,
  maxIssueUrlLength,
}) => {
  const state = useSystemDiagnosticsState(report, maxIssueUrlLength);

  return (
    <section
      id="diagnostics"
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(diagStyles, 'diag-section'))}
      aria-labelledby="admin-system-diagnostics-heading"
      data-testid="admin-system-diagnostics"
    >
      <div className={cx(diagStyles, 'diag-header')}>
        <div className={cx(diagStyles, 'diag-header-copy')}>
          <h2 id="admin-system-diagnostics-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Core Application Settings &amp; Diagnostics
          </h2>
          <p className={cx(diagStyles, 'diag-subtitle')}>
            Strictly redacted runtime versions, storage health, configuration flags, and installed plugins for
            troubleshooting and GitHub bug reports. We exclude all secrets, tokens, emails, and living-person
            records.
          </p>
        </div>
        {supported && (
          <SystemDiagnosticsActions
            report={report}
            loading={loading}
            copyFeedback={state.copyFeedback}
            bugReportLink={state.bugReportLink}
            onCopyMarkdown={state.handleCopyMarkdown}
            onRefresh={onRefresh}
          />
        )}
      </div>

      {!supported && (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          The active admin data source does not provide a system diagnostics endpoint.
        </p>
      )}

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>Could not load system diagnostics: {error}</p>
        </div>
      )}

      {supported && loading && !report && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading system diagnostics…</p>
      )}

      {state.bugReportLink && !state.bugReportLink.diagnosticsIncludedInUrl && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} role="note">
          <p>
            The diagnostics bundle is too long to pre-fill in the GitHub URL. Select{' '}
            <strong>Copy Diagnostics for GitHub Issue</strong> first, then paste it into the GitHub issue
            form.
          </p>
        </div>
      )}

      {report && (
        <>
          <SystemDiagnosticsSummaryCards
            report={report}
            clientEnv={state.clientEnv}
            copiedSha={state.copiedSha}
            onCopyCommitSha={state.handleCopyCommitSha}
          />
          <SystemDiagnosticsTables
            report={report}
            mergedPlugins={state.mergedPlugins}
            keyedRecentErrors={state.keyedRecentErrors}
            markdownBundle={state.markdownBundle}
          />
        </>
      )}
    </section>
  );
};
