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
    expect(container.textContent).toContain('MISCONFIGURED_SITE_ORIGIN');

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
