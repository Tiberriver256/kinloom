import { useState } from 'react';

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
  readonly delivery_provider: 'resend' | 'cloudflare_email';
  readonly subscriber_count: number;
  readonly cron_status: 'active' | 'awaiting_first_tick';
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

  async function handleSendTest() {
    if (!onSendTest) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      await onSendTest();
      setStatusMessage('Test email sent to your admin address.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSendNow() {
    if (!onSendNow) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      await onSendNow({ force: false, confirmForce: false });
      setStatusMessage('Weekly family update queued for delivery.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Weekly Family Updates Email" style={{ display: 'grid', gap: '16px' }}>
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
          {diagnostics ? (
            <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
              {diagnostics.enabled ? 'Enabled' : 'Disabled'} &middot; {diagnostics.subscriber_count}{' '}
              {diagnostics.subscriber_count === 1 ? 'subscriber' : 'subscribers'} &middot; Provider:{' '}
              {diagnostics.delivery_provider} &middot; Cron: {diagnostics.cron_status}
            </p>
          ) : null}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {onRefresh ? (
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading || busy}
              style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 14px' }}
            >
              Refresh Preview
            </button>
          ) : null}
          {onSendTest ? (
            <button
              type="button"
              onClick={() => void handleSendTest()}
              disabled={loading || busy}
              style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 14px' }}
            >
              Send Test Email
            </button>
          ) : null}
          {onSendNow ? (
            <button
              type="button"
              onClick={() => void handleSendNow()}
              disabled={loading || busy}
              style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 16px' }}
            >
              Send This Week&apos;s Email
            </button>
          ) : null}
        </div>
      </header>

      {statusMessage ? (
        <div role="status" aria-live="polite" style={{ padding: '10px 12px' }}>
          {statusMessage}
        </div>
      ) : null}

      {diagnostics && diagnostics.warnings.length > 0 ? (
        <div role="alert" aria-label="Delivery diagnostics warnings">
          <strong>Configuration checks needed:</strong>
          <ul>
            {diagnostics.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {preview ? (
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
            <div role="tablist" aria-label="Email preview theme" style={{ display: 'flex', gap: '6px' }}>
              {(['light', 'dark', 'text'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab}
                  onClick={() => setMode(tab)}
                  style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 12px' }}
                >
                  {tab === 'light' ? 'Light' : tab === 'dark' ? 'Dark' : 'Plain Text'}
                </button>
              ))}
            </div>
          </div>

          {mode === 'text' ? (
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
          ) : (
            <iframe
              title={`Weekly email ${mode} preview`}
              sandbox=""
              srcDoc={preview.html}
              style={{
                width: '100%',
                minHeight: '420px',
                border: '1px solid var(--border-decorative, #eae1ce)',
                borderRadius: 'var(--radius-md, 4px)',
                background: mode === 'dark' ? '#171614' : '#f5efe2',
                colorScheme: mode,
              }}
            />
          )}
        </div>
      ) : (
        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
          {loading ? 'Loading weekly email preview…' : 'No preview available yet.'}
        </p>
      )}
    </section>
  );
}
