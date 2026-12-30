// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { WeeklyDigestOptInBanner } from '../components/WeeklyDigestOptInBanner.js';
import { WeeklyDigestPanel } from '../pages/admin/WeeklyDigestPanel.js';

function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('WeeklyDigestPanel & WeeklyDigestOptInBanner (P2b.5)', () => {
  it('switches between Light, Dark, and Plain Text preview tabs and triggers test/send actions', async () => {
    const onSendTest = vi.fn(async () => {});
    const onSendNow = vi.fn(async () => {});
    const { container, unmount } = mount(
      <WeeklyDigestPanel
        preview={{
          subject: 'Weekly Archive Updates — Dec 1–6',
          html: '<html lang="en"><body><p>Hello family</p></body></html>',
          text: 'Hello family\nhttps://archive.example.org',
          html_bytes: 2048,
          trimmed_count: 0,
        }}
        diagnostics={{
          enabled: true,
          delivery_provider: 'resend',
          subscriber_count: 8,
          cron_status: 'active',
          warnings: ['MISCONFIGURED_SITE_ORIGIN'],
        }}
        onSendTest={onSendTest}
        onSendNow={onSendNow}
      />
    );

    expect(container.textContent).toContain('Weekly Archive Updates — Dec 1–6');
    expect(container.textContent).toContain('8 subscribers');
    expect(container.textContent).toContain('Delivery: Resend');
    expect(container.textContent).toContain('Schedule: Active');
    expect(container.textContent).not.toContain('Provider: resend');
    expect(container.textContent).not.toContain('Cron: active');
    expect(container.textContent).toContain('Set a public HTTPS SITE_ORIGIN before sending weekly emails.');

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((t) => t.textContent)).toEqual(['Light', 'Dark', 'Plain Text']);

    const textTab = tabs[2];
    await act(async () => {
      textTab?.click();
    });
    expect(container.querySelector('pre')?.textContent).toContain('https://archive.example.org');

    const sendTestBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Send Test Email'
    );
    await act(async () => {
      sendTestBtn?.click();
    });
    expect(onSendTest).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Test email sent');

    unmount();
  });

  it('formats Cloudflare Email and awaiting_first_tick in plain language', () => {
    const { container, unmount } = mount(
      <WeeklyDigestPanel
        preview={null}
        diagnostics={{
          enabled: true,
          delivery_provider: 'cloudflare_email',
          subscriber_count: 1,
          cron_status: 'awaiting_first_tick',
          warnings: [],
        }}
      />
    );

    expect(container.textContent).toContain('1 subscriber');
    expect(container.textContent).toContain('Delivery: Cloudflare Email');
    expect(container.textContent).toContain('Schedule: Waiting for first scheduled run');
    expect(container.textContent).not.toContain('cloudflare_email');
    expect(container.textContent).not.toContain('awaiting_first_tick');

    unmount();
  });

  it('translates diagnostic warning codes, confirms Send This Week with disabled-mode notice, and renders all run statuses', async () => {
    const onSendNow = vi.fn(async () => 'No new archive edits since the last digest — skipped.');
    const onRefresh = vi.fn(async () => {});
    const onSendTestErr = vi.fn(async () => {
      throw new Error('SMTP offline');
    });
    const { container, unmount } = mount(
      <WeeklyDigestPanel
        preview={null}
        diagnostics={{
          enabled: false,
          delivery_provider: 'resend',
          subscriber_count: 1,
          cron_status: 'active',
          warnings: [
            'MISCONFIGURED_SITE_ORIGIN',
            'INVALID_FROM_EMAIL',
            'MISSING_RESEND_API_KEY',
            'SEND_EMAIL_MULTI_RECIPIENT_WARNING',
            'CRON_CADENCE_MISMATCH',
            'CUSTOM_UNKNOWN_CODE',
          ],
        }}
        runs={[
          {
            run_id: 'r1',
            week_key: '2026-W47',
            triggered_by: 'admin@example.com',
            window_start: '2026-11-18T00:00:00Z',
            window_end: '2026-11-25T00:00:00Z',
            started_at: 'not-a-date',
            completed_at: '2026-11-25T00:01:00Z',
            trigger_kind: 'manual_force',
            status: 'skipped_empty',
            batch_count: 0,
            recipient_count: 1,
            sent_count: 0,
            failed_count: 0,
            subject: 'Weekly Digest',
            error_summary: null,
          },
          {
            run_id: 'r2',
            week_key: '2026-W47',
            triggered_by: 'admin@example.com',
            window_start: '2026-11-17T00:00:00Z',
            window_end: '2026-11-24T00:00:00Z',
            started_at: '2026-11-24T12:00:00Z',
            completed_at: '2026-11-24T12:01:00Z',
            trigger_kind: 'manual',
            status: 'failed',
            batch_count: 1,
            recipient_count: 2,
            sent_count: 0,
            failed_count: 2,
            subject: 'Weekly Digest',
            error_summary: 'SMTP offline',
          },
          {
            run_id: 'r3',
            week_key: '2026-W47',
            triggered_by: null,
            window_start: '2026-11-16T00:00:00Z',
            window_end: '2026-11-23T00:00:00Z',
            started_at: '2026-11-23T12:00:00Z',
            completed_at: '2026-11-23T12:01:00Z',
            trigger_kind: 'scheduled',
            status: 'partial',
            batch_count: 1,
            recipient_count: 2,
            sent_count: 1,
            failed_count: 1,
            subject: 'Weekly Digest',
            error_summary: null,
          },
          {
            run_id: 'r4',
            week_key: '2026-W47',
            triggered_by: null,
            window_start: '2026-11-15T00:00:00Z',
            window_end: '2026-11-22T00:00:00Z',
            started_at: '2026-11-22T12:00:00Z',
            completed_at: null,
            trigger_kind: 'scheduled',
            status: 'running',
            batch_count: 1,
            recipient_count: 2,
            sent_count: 1,
            failed_count: 0,
            subject: 'Weekly Digest',
            error_summary: null,
          },
          {
            run_id: 'r5',
            week_key: '2026-W47',
            triggered_by: null,
            window_start: '2026-11-14T00:00:00Z',
            window_end: '2026-11-21T00:00:00Z',
            started_at: '2026-11-21T12:00:00Z',
            completed_at: '2026-11-21T12:01:00Z',
            trigger_kind: 'scheduled',
            status: 'sent',
            batch_count: 1,
            recipient_count: 2,
            sent_count: 2,
            failed_count: 0,
            subject: 'Weekly Digest',
            error_summary: null,
          },
        ]}
        onRefresh={onRefresh}
        onSendTest={onSendTestErr}
        onSendNow={onSendNow}
      />
    );

    expect(container.textContent).toContain('Set a public HTTPS SITE_ORIGIN');
    expect(container.textContent).toContain('Set a valid sender email address');
    expect(container.textContent).toContain('Configure a Resend API key');
    expect(container.textContent).toContain('verified destination addresses');
    expect(container.textContent).toContain('exceeds 90 minutes');
    expect(container.textContent).toContain('CUSTOM_UNKNOWN_CODE');
    expect(container.textContent).toContain(
      'Opt-in banner is currently hidden because weekly emails are disabled'
    );
    expect(container.textContent).toContain('Skipped · No new updates');
    expect(container.textContent).toContain('Failed · 2 failed');
    expect(container.textContent).toContain('Partial · 1/2 delivered');
    expect(container.textContent).toContain('Sending · 1/2');
    expect(container.textContent).toContain('Sent · 2 delivered');
    expect(container.textContent).toContain('Manual force');

    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === "Send This Week's Email"
    );
    await act(async () => {
      sendBtn?.click();
    });
    expect(container.textContent).toContain('still send even while automatic weekly delivery is disabled');
    expect(container.textContent).toContain('Send to 1 Subscriber');

    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel'
    );
    await act(async () => {
      cancelBtn?.click();
    });
    expect(container.textContent).not.toContain('Send to 1 Subscriber');

    await act(async () => {
      sendBtn?.click();
    });
    const confirmSendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Send to 1 Subscriber'
    );
    await act(async () => {
      confirmSendBtn?.click();
    });
    expect(onSendNow).toHaveBeenCalledWith({ force: false, confirmForce: false });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('skipped');

    const refreshBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Refresh Preview'
    );
    await act(async () => {
      refreshBtn?.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const testErrBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Send Test Email'
    );
    await act(async () => {
      testErrBtn?.click();
    });
    expect(container.textContent).toContain('SMTP offline');

    const forceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Force Re-send This Week'
    );
    await act(async () => {
      forceBtn?.click();
    });
    const cancelForceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel'
    );
    await act(async () => {
      cancelForceBtn?.click();
    });
    const forceBtnAgain = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Force Re-send This Week'
    );
    await act(async () => {
      forceBtnAgain?.click();
    });
    const confirmForceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Send Now'
    );
    await act(async () => {
      confirmForceBtn?.click();
    });
    expect(onSendNow).toHaveBeenCalledWith({ force: true, confirmForce: true });

    unmount();
  });

  it('hides WeeklyDigestOptInBanner when disabled and toggles subscription when enabled', async () => {
    const onToggle = vi.fn(async () => {});
    const disabled = mount(
      <WeeklyDigestOptInBanner enabled={false} subscribed={false} onToggleSubscription={onToggle} />
    );
    expect(disabled.container.innerHTML).toBe('');
    disabled.unmount();

    const active = mount(
      <WeeklyDigestOptInBanner enabled subscribed={false} onToggleSubscription={onToggle} />
    );
    const btn = active.container.querySelector('button');
    expect(btn?.textContent).toBe('Subscribe to Weekly Updates');
    await act(async () => {
      btn?.click();
    });
    expect(onToggle).toHaveBeenCalledWith(true);
    active.unmount();
  });
});
