import { useId, useState } from 'react';
import { ArchivalTabPanel, ArchivalTabs } from '../../components/ArchivalPrimitives.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  WeeklyDigestDiagnosticsData,
  WeeklyDigestPreviewData,
  WeeklyDigestRunSummary,
} from '../../lib/weeklyDigestModel.js';
import { formatDigestCronStatus, formatDigestDeliveryProvider } from './adminCopy.js';
import styles from './WeeklyDigestPanel.module.css';

export type { WeeklyDigestDiagnosticsData, WeeklyDigestPreviewData };

export interface WeeklyDigestPanelProps {
  readonly preview: WeeklyDigestPreviewData | null;
  readonly diagnostics: WeeklyDigestDiagnosticsData | null;
  readonly runs?: readonly WeeklyDigestRunSummary[] | undefined;
  readonly loading?: boolean;
  readonly error?: string | null | undefined;
  readonly onSendTest?: (() => Promise<unknown> | void) | undefined;
  readonly onSendNow?:
    | ((opts: { force: boolean; confirmForce: boolean }) => Promise<string | void | undefined> | void)
    | undefined;
  readonly onRefresh?: () => Promise<void> | void;
}

type PreviewMode = 'light' | 'dark' | 'text';

const PREVIEW_TABS: readonly { readonly id: PreviewMode; readonly label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'text', label: 'Plain Text' },
];

function formatRunDate(iso: string): { readonly date: string; readonly time: string } {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { date: iso, time: '' };
  }
  return {
    date: parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    time: parsed.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
  };
}

function formatRunTrigger(kind: WeeklyDigestRunSummary['trigger_kind']): string {
  if (kind === 'manual_force') {
    return 'Manual force';
  }
  if (kind === 'manual') {
    return 'Manual';
  }
  return 'Scheduled';
}

function formatDigestDiagnosticWarning(code: string): string {
  switch (code) {
    case 'MISCONFIGURED_SITE_ORIGIN':
      return 'Set a public HTTPS SITE_ORIGIN before sending weekly emails.';
    case 'INVALID_FROM_EMAIL':
      return 'Set a valid sender email address (from_email) in Weekly Digest settings.';
    case 'MISSING_RESEND_API_KEY':
      return 'Configure a Resend API key in Worker secrets or Weekly Digest settings before sending via Resend.';
    case 'SEND_EMAIL_MULTI_RECIPIENT_WARNING':
      return 'Cloudflare Email Sending only delivers to verified destination addresses; switch to Resend for multiple subscribers.';
    case 'CRON_CADENCE_MISMATCH':
      return 'Cron trigger interval exceeds 90 minutes, which may delay scheduled delivery.';
    default:
      return code;
  }
}

function formatRunStatus(run: WeeklyDigestRunSummary): string {
  if (run.status === 'skipped_empty') {
    return 'Skipped · No new updates';
  }
  if (run.status === 'failed') {
    return `Failed · ${run.failed_count} failed`;
  }
  if (run.status === 'partial' || run.status === 'partial_complete') {
    return `Partial · ${run.sent_count}/${run.recipient_count} delivered`;
  }
  if (run.status === 'running') {
    return `Sending · ${run.sent_count}/${run.recipient_count}`;
  }
  return `Sent · ${run.sent_count} delivered`;
}

function WeeklyDigestHeader({
  diagnostics,
  disabled,
  onRefresh,
  onSendTest,
  onSendNow,
}: {
  readonly diagnostics: WeeklyDigestDiagnosticsData | null;
  readonly disabled: boolean;
  readonly onRefresh?: (() => Promise<void> | void) | undefined;
  readonly onSendTest?: (() => void) | undefined;
  readonly onSendNow?: (() => void) | undefined;
}) {
  const subscriberLabel = diagnostics?.subscriber_count === 1 ? 'subscriber' : 'subscribers';
  return (
    <header className={cx(styles, 'digest-header')}>
      <div className={cx(styles, 'digest-header-copy')}>
        <h2 className={cx(styles, 'digest-title')}>Weekly Family Updates Email</h2>
        {diagnostics && (
          <p className={cx(styles, 'digest-meta')}>
            {diagnostics.enabled ? 'Enabled' : 'Disabled'} &middot; {diagnostics.subscriber_count}{' '}
            {subscriberLabel} &middot; Delivery: {formatDigestDeliveryProvider(diagnostics.delivery_provider)}{' '}
            &middot; Schedule: {formatDigestCronStatus(diagnostics.cron_status)}
          </p>
        )}
      </div>
      <div className={cx(styles, 'digest-actions')}>
        {onRefresh && (
          <button
            type="button"
            className={cx(styles, 'digest-btn')}
            onClick={() => void onRefresh()}
            disabled={disabled}
          >
            Refresh Preview
          </button>
        )}
        {onSendTest && (
          <button type="button" className={cx(styles, 'digest-btn')} onClick={onSendTest} disabled={disabled}>
            Send Test Email
          </button>
        )}
        {onSendNow && (
          <button
            type="button"
            className={joinClasses(cx(styles, 'digest-btn'), cx(styles, 'digest-btn-primary'))}
            onClick={onSendNow}
            disabled={disabled}
          >
            Send This Week&apos;s Email
          </button>
        )}
      </div>
    </header>
  );
}

function WeeklyDigestPreviewPane({
  preview,
  mode,
  onSelectMode,
}: {
  readonly preview: WeeklyDigestPreviewData;
  readonly mode: PreviewMode;
  readonly onSelectMode: (mode: PreviewMode) => void;
}) {
  const previewTabsId = useId();
  return (
    <div className={cx(styles, 'digest-preview-col')}>
      <div className={cx(styles, 'digest-preview-bar')}>
        <p className={cx(styles, 'digest-subject')}>
          <strong className={cx(styles, 'digest-subject-label')}>Subject:</strong> {preview.subject}{' '}
          <span className={cx(styles, 'digest-subject-label')}>
            ({Math.ceil(preview.html_bytes / 1024)} KB HTML)
          </span>
        </p>
        <ArchivalTabs
          idPrefix={previewTabsId}
          ariaLabel="Email preview theme"
          tabs={PREVIEW_TABS}
          activeTabId={mode}
          onSelectTab={(id) => {
            if (id === 'light' || id === 'dark' || id === 'text') {
              onSelectMode(id);
            }
          }}
        />
      </div>

      <ArchivalTabPanel idPrefix={previewTabsId} tabId="light" activeTabId={mode}>
        <iframe
          title="Weekly email light preview"
          sandbox=""
          srcDoc={preview.html}
          className={cx(styles, 'digest-iframe')}
        />
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={previewTabsId} tabId="dark" activeTabId={mode}>
        <iframe
          title="Weekly email dark preview"
          sandbox=""
          srcDoc={preview.html}
          className={joinClasses(cx(styles, 'digest-iframe'), cx(styles, 'digest-iframe-dark'))}
        />
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={previewTabsId} tabId="text" activeTabId={mode}>
        <pre role="region" aria-label="Plain text email preview" className={cx(styles, 'digest-plain-pre')}>
          {preview.text}
        </pre>
      </ArchivalTabPanel>
    </div>
  );
}

function WeeklyDigestSidebar({
  runs,
  diagnostics,
  disabled,
  onConfirmForceSend,
}: {
  readonly runs: readonly WeeklyDigestRunSummary[];
  readonly diagnostics: WeeklyDigestDiagnosticsData | null;
  readonly disabled: boolean;
  readonly onConfirmForceSend?: (() => void) | undefined;
}) {
  const [forceConfirmOpen, setForceConfirmOpen] = useState(false);
  const subscriberCount = diagnostics?.subscriber_count ?? 0;
  const subscriberLabel = subscriberCount === 1 ? 'subscriber' : 'subscribers';

  return (
    <aside className={cx(styles, 'digest-sidebar')}>
      <div className={cx(styles, 'digest-side-card')} data-testid="weekly-digest-recent-runs">
        <h3 className={cx(styles, 'digest-side-heading')}>Recent Delivery Runs</h3>
        {runs.length === 0 ? (
          <p className={cx(styles, 'digest-empty-note')}>No delivery runs recorded yet.</p>
        ) : (
          <ul className={cx(styles, 'digest-runs-list')}>
            {runs.slice(0, 6).map((run) => {
              const formatted = formatRunDate(run.started_at);
              return (
                <li key={run.run_id} className={cx(styles, 'digest-run-row')}>
                  <div>
                    <p className={cx(styles, 'digest-run-date')}>{formatted.date}</p>
                    <p className={cx(styles, 'digest-run-sub')}>
                      {formatted.time ? `${formatted.time} · ` : ''}
                      {formatRunTrigger(run.trigger_kind)}
                    </p>
                  </div>
                  <span className={cx(styles, 'digest-run-status')}>{formatRunStatus(run)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className={cx(styles, 'digest-side-card')}>
        <h3 className={cx(styles, 'digest-side-heading')}>Member Discovery</h3>
        <p className={cx(styles, 'digest-discovery-copy')}>
          {diagnostics && !diagnostics.enabled
            ? 'Opt-in banner is currently hidden because weekly emails are disabled. When enabled, signed-in family members see:'
            : 'Opt-in banner shown to signed-in family members:'}
        </p>
        <div className={cx(styles, 'digest-discovery-preview')}>
          <p className={cx(styles, 'digest-discovery-text')}>
            Get a calm weekly email when new family stories or photos are added.
          </p>
          <span className={cx(styles, 'digest-discovery-pill')} aria-hidden="true">
            Subscribe to Weekly Updates
          </span>
        </div>
      </div>

      {onConfirmForceSend && (
        <div className={cx(styles, 'digest-side-card')}>
          <h3 className={cx(styles, 'digest-side-heading')}>Manual Override</h3>
          {!forceConfirmOpen ? (
            <button
              type="button"
              className={cx(styles, 'digest-btn')}
              disabled={disabled}
              onClick={() => setForceConfirmOpen(true)}
            >
              Force Re-send This Week
            </button>
          ) : (
            <div className={cx(styles, 'digest-force-box')} role="group" aria-label="Confirm force send">
              <p className={cx(styles, 'digest-empty-note')}>
                Bypass the once-per-week limit and send any edits made since the last scheduled digest to all{' '}
                {subscriberCount} active {subscriberLabel} (skipped if there are no newer edits).
              </p>
              <div className={cx(styles, 'digest-force-actions')}>
                <button
                  type="button"
                  className={joinClasses(cx(styles, 'digest-btn'), cx(styles, 'digest-btn-primary'))}
                  disabled={disabled}
                  onClick={() => {
                    setForceConfirmOpen(false);
                    onConfirmForceSend();
                  }}
                >
                  Send Now
                </button>
                <button
                  type="button"
                  className={cx(styles, 'digest-btn')}
                  disabled={disabled}
                  onClick={() => setForceConfirmOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

function WeeklyDigestSendConfirmBanner({
  diagnostics,
  disabled,
  onConfirm,
  onCancel,
}: {
  readonly diagnostics: WeeklyDigestDiagnosticsData | null;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const subscriberCount = diagnostics?.subscriber_count ?? 0;
  const subscriberLabel = subscriberCount === 1 ? 'subscriber' : 'subscribers';
  const subscriberButtonLabel = subscriberCount === 1 ? 'Subscriber' : 'Subscribers';
  const disabledNote =
    diagnostics && !diagnostics.enabled
      ? ' and still send even while automatic weekly delivery is disabled'
      : '';

  return (
    <div className={cx(styles, 'digest-force-box')} role="group" aria-label="Confirm weekly send">
      <p className={cx(styles, 'digest-empty-note')}>
        Send this week&apos;s update to {subscriberCount} active {subscriberLabel} now? Manual sends have a
        10-minute cooldown{disabledNote}.
      </p>
      <div className={cx(styles, 'digest-force-actions')}>
        <button
          type="button"
          className={joinClasses(cx(styles, 'digest-btn'), cx(styles, 'digest-btn-primary'))}
          disabled={disabled}
          onClick={onConfirm}
        >
          Send to {subscriberCount} {subscriberButtonLabel}
        </button>
        <button type="button" className={cx(styles, 'digest-btn')} disabled={disabled} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function WeeklyDigestDiagnosticsAlert({ warnings }: { readonly warnings: readonly string[] }) {
  if (warnings.length === 0) {
    return null;
  }
  return (
    <div role="alert" aria-label="Delivery diagnostics warnings" className={cx(styles, 'digest-alert')}>
      <strong>Configuration checks needed:</strong>
      <ul className={cx(styles, 'digest-alert-list')}>
        {warnings.map((w) => (
          <li key={w}>{formatDigestDiagnosticWarning(w)}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Admin Editorial Desk panel for `kinloom-weekly-digest`.
 * Pure presentational component with injectable actions (zero direct `/api/` fetch calls),
 * Light / Dark / Plain-Text preview tabs, Recent Delivery Runs, and force-send confirmation.
 */
export function WeeklyDigestPanel({
  preview,
  diagnostics,
  runs = [],
  loading = false,
  error = null,
  onSendTest,
  onSendNow,
  onRefresh,
}: WeeklyDigestPanelProps) {
  const [mode, setMode] = useState<PreviewMode>('light');
  const [busy, setBusy] = useState(false);
  const [sendNowConfirmOpen, setSendNowConfirmOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function runAction(
    action: () => Promise<string | void | undefined | unknown> | void,
    defaultMessage: string
  ) {
    setBusy(true);
    setStatusMessage(null);
    setActionError(null);
    try {
      const result = await action();
      setStatusMessage(typeof result === 'string' && result.trim() ? result : defaultMessage);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  const combinedError = actionError ?? error;
  const isDisabled = loading || busy;

  return (
    <section
      aria-label="Weekly Family Updates Email"
      className={cx(styles, 'digest-card')}
      data-testid="weekly-digest-panel"
    >
      <WeeklyDigestHeader
        diagnostics={diagnostics}
        disabled={isDisabled}
        onRefresh={onRefresh}
        onSendTest={
          onSendTest ? () => void runAction(onSendTest, 'Test email sent to your admin address.') : undefined
        }
        onSendNow={onSendNow ? () => setSendNowConfirmOpen(true) : undefined}
      />

      {sendNowConfirmOpen && onSendNow && (
        <WeeklyDigestSendConfirmBanner
          diagnostics={diagnostics}
          disabled={isDisabled}
          onConfirm={() => {
            setSendNowConfirmOpen(false);
            void runAction(
              () => onSendNow({ force: false, confirmForce: false }),
              'Weekly family update processed.'
            );
          }}
          onCancel={() => setSendNowConfirmOpen(false)}
        />
      )}

      {statusMessage && (
        <div role="status" aria-live="polite" className={cx(styles, 'digest-status')}>
          {statusMessage}
        </div>
      )}

      {combinedError && (
        <div role="alert" className={cx(styles, 'digest-alert')}>
          {combinedError}
        </div>
      )}

      {diagnostics && <WeeklyDigestDiagnosticsAlert warnings={diagnostics.warnings} />}

      <div className={cx(styles, 'digest-workspace')}>
        {preview ? (
          <WeeklyDigestPreviewPane preview={preview} mode={mode} onSelectMode={setMode} />
        ) : (
          <p className={cx(styles, 'digest-empty-note')}>
            {loading ? 'Loading weekly email preview…' : 'No preview available yet.'}
          </p>
        )}

        <WeeklyDigestSidebar
          runs={runs}
          diagnostics={diagnostics}
          disabled={isDisabled}
          onConfirmForceSend={
            onSendNow
              ? () =>
                  void runAction(
                    () => onSendNow({ force: true, confirmForce: true }),
                    'Forced weekly family update processed.'
                  )
              : undefined
          }
        />
      </div>
    </section>
  );
}
