import { useId, useState } from 'react';
import { ArchivalTabPanel, ArchivalTabs } from '../../components/ArchivalPrimitives.js';
import {
  formatDigestCronStatus,
  formatDigestDeliveryProvider,
  type WeeklyDigestCronStatus,
  type WeeklyDigestDeliveryProvider,
} from './adminCopy.js';

export interface WeeklyDigestPreviewData {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly html_bytes: number;
  readonly trimmed_count: number;
  readonly excluded_privacy_count?: number;
  readonly held_unreviewed_count?: number;
  readonly duplicate_warning_count?: number;
}

export interface WeeklyDigestDiagnosticsData {
  readonly enabled: boolean;
  readonly delivery_provider: WeeklyDigestDeliveryProvider;
  readonly subscriber_count: number;
  readonly cron_status: WeeklyDigestCronStatus;
  readonly warnings: readonly string[];
}

export interface WeeklyDigestPanelProps {
  readonly preview: WeeklyDigestPreviewData | null;
  readonly diagnostics: WeeklyDigestDiagnosticsData | null;
  readonly loading?: boolean;
  readonly onSendTest?: () => Promise<void> | void;
  readonly onSendNow?: (opts: { force: boolean; confirmForce: boolean }) => Promise<void> | void;
  readonly onRefresh?: () => Promise<void> | void;
}

type PreviewMode = 'light' | 'dark' | 'text';

const PREVIEW_TABS: readonly { readonly id: PreviewMode; readonly label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'text', label: 'Plain Text' },
];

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
    <header
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
      }}
    >
      <div>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-serif)' }}>Weekly Family Updates Email</h2>
        {diagnostics && (
          <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            {diagnostics.enabled ? 'Enabled' : 'Disabled'} &middot; {diagnostics.subscriber_count}{' '}
            {subscriberLabel} &middot; Delivery: {formatDigestDeliveryProvider(diagnostics.delivery_provider)}{' '}
            &middot; Schedule: {formatDigestCronStatus(diagnostics.cron_status)}
          </p>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {onRefresh && (
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={disabled}
            style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 14px' }}
          >
            Refresh Preview
          </button>
        )}
        {onSendTest && (
          <button
            type="button"
            onClick={onSendTest}
            disabled={disabled}
            style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 14px' }}
          >
            Send Test Email
          </button>
        )}
        {onSendNow && (
          <button
            type="button"
            onClick={onSendNow}
            disabled={disabled}
            style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 16px' }}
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
    <div style={{ display: 'grid', gap: '12px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <div>
          <strong>Subject:</strong> {preview.subject}{' '}
          <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
            ({Math.ceil(preview.html_bytes / 1024)} KB HTML)
          </span>
        </div>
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
          style={{
            width: '100%',
            minHeight: '420px',
            border: '1px solid var(--border-decorative, #eae1ce)',
            borderRadius: 'var(--radius-md, 4px)',
            background: '#f5efe2',
            colorScheme: 'light',
          }}
        />
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={previewTabsId} tabId="dark" activeTabId={mode}>
        <iframe
          title="Weekly email dark preview"
          sandbox=""
          srcDoc={preview.html}
          style={{
            width: '100%',
            minHeight: '420px',
            border: '1px solid var(--border-decorative, #eae1ce)',
            borderRadius: 'var(--radius-md, 4px)',
            background: '#171614',
            colorScheme: 'dark',
          }}
        />
      </ArchivalTabPanel>
      <ArchivalTabPanel idPrefix={previewTabsId} tabId="text" activeTabId={mode}>
        <pre
          role="region"
          aria-label="Plain text email preview"
          style={{
            whiteSpace: 'pre-wrap',
            padding: '16px',
            borderRadius: 'var(--radius-md, 4px)',
            background: 'var(--surface-linen, #eae1ce)',
            margin: 0,
          }}
        >
          {preview.text}
        </pre>
      </ArchivalTabPanel>
    </div>
  );
}

/**
 * Admin Editorial Desk panel for `kinloom-weekly-digest`.
 * Pure presentational component with injectable actions (zero direct `/api/` fetch calls)
 * and Light / Dark / Plain-Text preview tabs plus delivery diagnostics.
 */
export function WeeklyDigestPanel({
  preview,
  diagnostics,
  loading = false,
  onSendTest,
  onSendNow,
  onRefresh,
}: WeeklyDigestPanelProps) {
  const [mode, setMode] = useState<PreviewMode>('light');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function runAction(action: () => Promise<void> | void, message: string) {
    setBusy(true);
    setStatusMessage(null);
    try {
      await action();
      setStatusMessage(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Weekly Family Updates Email" style={{ display: 'grid', gap: '16px' }}>
      <WeeklyDigestHeader
        diagnostics={diagnostics}
        disabled={loading || busy}
        onRefresh={onRefresh}
        onSendTest={
          onSendTest ? () => void runAction(onSendTest, 'Test email sent to your admin address.') : undefined
        }
        onSendNow={
          onSendNow
            ? () =>
                void runAction(
                  () => onSendNow({ force: false, confirmForce: false }),
                  'Weekly family update queued for delivery.'
                )
            : undefined
        }
      />

      {statusMessage && (
        <div role="status" aria-live="polite" style={{ padding: '10px 12px' }}>
          {statusMessage}
        </div>
      )}

      {diagnostics && diagnostics.warnings.length > 0 && (
        <div role="alert" aria-label="Delivery diagnostics warnings">
          <strong>Configuration checks needed:</strong>
          <ul>
            {diagnostics.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {preview ? (
        <WeeklyDigestPreviewPane preview={preview} mode={mode} onSelectMode={setMode} />
      ) : (
        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
          {loading ? 'Loading weekly email preview…' : 'No preview available yet.'}
        </p>
      )}
    </section>
  );
}
