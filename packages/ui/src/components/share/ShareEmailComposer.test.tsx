/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { ShareInviteModal } from '../ShareInviteModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'SHARE_EMAIL_TEST',
  },
});

const { bundle: privateBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const cleanups: Array<() => void> = [];
const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
  if (origShare) {
    Object.defineProperty(navigator, 'share', origShare);
  } else {
    Reflect.deleteProperty(navigator, 'share');
  }
});

function setFieldValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function makePersonalInviteResponse() {
  return {
    invite: {
      token: 'inv_share_1',
      label: 'Shared by Micah',
      created_by: 'micah@alder.example.com',
      created_at: '2026-06-01T00:00:00Z',
      expires_at: '2099-06-01T00:00:00Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    },
    invite_url: 'https://alder.example.com/invite/inv_share_1',
    share_url: 'https://alder.example.com/invite/inv_share_1?next=%2Fperson%2Farthur-alder',
    reused: false,
  };
}

describe('ShareInviteModal direct email delivery', () => {
  it('shows Send by Email on desktop when configured, sends invite email, and omits living person page_title', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });

    const sendPersonalShareInviteEmail = vi.fn(async (input) => ({
      email_sent: true,
      recipient_email: input.recipient_email,
    }));

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: vi.fn(async () => makePersonalInviteResponse()),
      sendPersonalShareInviteEmail,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'editor',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-alder"
              pageTitle="Living Relative Name"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const toggleBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-send-email-toggle"]'
    );
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      toggleBtn?.click();
    });
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');

    const recipientInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-email-recipient-input"]'
    );
    const noteInput = document.body.querySelector<HTMLTextAreaElement>(
      '[data-testid="share-email-note-input"]'
    );
    const form = document.body.querySelector<HTMLFormElement>('[data-testid="share-email-composer"]');
    expect(recipientInput).not.toBeNull();
    expect(noteInput).not.toBeNull();

    act(() => {
      if (recipientInput) setFieldValue(recipientInput, 'cousin@alder.example.com');
      if (noteInput) setFieldValue(noteInput, 'Take a look at this family page.');
    });

    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(sendPersonalShareInviteEmail).toHaveBeenCalledWith({
      recipient_email: 'cousin@alder.example.com',
      personal_note: 'Take a look at this family page.',
      next: '/person/arthur-alder',
      include_invite: true,
    });
    const notice = document.body.querySelector('[data-testid="share-email-notice"]');
    expect(notice?.textContent).toContain('Invite email sent to cousin@alder.example.com.');
    expect(recipientInput?.value).toBe('');
  });

  it('shows non-blocking warning on send failure and keeps Copy Link and Open Email App available', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });

    const sendPersonalShareInviteEmail = vi.fn(async () => {
      throw new Error('Too many invite emails sent. Please wait before sending more.');
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: vi.fn(async () => makePersonalInviteResponse()),
      sendPersonalShareInviteEmail,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-send-email-toggle"]')?.click();
    });
    const recipientInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-email-recipient-input"]'
    );
    const form = document.body.querySelector<HTMLFormElement>('[data-testid="share-email-composer"]');
    act(() => {
      if (recipientInput) setFieldValue(recipientInput, 'relative@alder.example.com');
    });
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const notice = document.body.querySelector('[data-testid="share-email-notice"]');
    expect(notice?.getAttribute('role')).toBe('alert');
    expect(notice?.textContent).toContain('Too many invite emails sent.');
    expect(notice?.textContent).toContain('Copy Link');
    expect(document.body.querySelector('[data-testid="share-copy-link-btn"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Open Email App');
  });

  it('hides Send by Email when email is unconfigured or user is a viewer', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: vi.fn(async () => makePersonalInviteResponse()),
      sendPersonalShareInviteEmail: vi.fn(async () => ({
        email_sent: true,
        recipient_email: 'x@example.com',
      })),
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    // Unconfigured email
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
              canSendEmail: false,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="share-send-email-toggle"]')).toBeNull();
    expect(document.body.textContent).toContain('Open Email App');

    // Viewer role even when email is configured
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'viewer@alder.example.com',
              displayName: 'Viewer Alder',
              role: 'viewer',
            }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
              canManageSite: false,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="share-send-email-toggle"]')).toBeNull();
  });

  it('uses plain email labels and success notice when includeInvite is false', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });

    let resolveSend:
      | ((value: { readonly email_sent: boolean; readonly recipient_email: string }) => void)
      | null = null;
    const sendPersonalShareInviteEmail = vi.fn(
      () =>
        new Promise<{ readonly email_sent: boolean; readonly recipient_email: string }>((resolve) => {
          resolveSend = resolve;
        })
    );

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: vi.fn(async () => makePersonalInviteResponse()),
      sendPersonalShareInviteEmail,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'editor',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const plainOnlyBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
      (btn) => btn.textContent?.includes('Member-Only Link')
    );
    expect(plainOnlyBtn).toBeDefined();
    act(() => {
      plainOnlyBtn?.click();
    });

    const emailToggleBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-send-email-toggle"]'
    );
    expect(emailToggleBtn?.textContent).toContain('Email Link…');
    act(() => {
      emailToggleBtn?.click();
    });
    expect(emailToggleBtn?.textContent).toContain('Hide Email Form');

    const submitBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-send-email-submit"]'
    );
    expect(submitBtn?.textContent).toBe('Send Email');
    expect(submitBtn?.disabled).toBe(true);
    expect(submitBtn?.getAttribute('aria-busy')).toBe('false');

    const recipientInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-email-recipient-input"]'
    );
    const form = document.body.querySelector<HTMLFormElement>('[data-testid="share-email-composer"]');
    act(() => {
      if (recipientInput) setFieldValue(recipientInput, 'cousin@alder.example.com');
    });

    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(submitBtn?.textContent).toBe('Sending Email…');
    expect(submitBtn?.getAttribute('aria-busy')).toBe('true');

    // Submitting a second time while in flight is ignored
    act(() => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(sendPersonalShareInviteEmail).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSend?.({ email_sent: true, recipient_email: 'cousin@alder.example.com' });
      await Promise.resolve();
    });

    expect(sendPersonalShareInviteEmail).toHaveBeenCalledWith({
      recipient_email: 'cousin@alder.example.com',
      next: '/person/arthur-alder',
      page_title: 'Arthur Alder',
      include_invite: false,
    });
    const notice = document.body.querySelector('[data-testid="share-email-notice"]');
    expect(notice?.textContent).toBe('Email sent to cousin@alder.example.com.');
  });

  it('references Copy Link or Send by Text or Email in mobile failure notices when navigator.share is defined', async () => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn(async () => undefined),
    });

    const sendPersonalShareInviteEmail = vi
      .fn()
      .mockResolvedValueOnce({
        email_sent: false,
        recipient_email: 'relative@alder.example.com',
      })
      .mockRejectedValueOnce(new Error('Email delivery failed.'));

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: vi.fn(async () => makePersonalInviteResponse()),
      sendPersonalShareInviteEmail,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-send-email-toggle"]')?.click();
    });
    const recipientInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-email-recipient-input"]'
    );
    const form = document.body.querySelector<HTMLFormElement>('[data-testid="share-email-composer"]');
    act(() => {
      if (recipientInput) setFieldValue(recipientInput, 'relative@alder.example.com');
    });

    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const firstNotice = document.body.querySelector('[data-testid="share-email-notice"]');
    expect(firstNotice?.getAttribute('role')).toBe('alert');
    expect(firstNotice?.textContent).toContain('Copy Link or Share Invite…');
    expect(firstNotice?.textContent).not.toContain('Open Email App');

    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const secondNotice = document.body.querySelector('[data-testid="share-email-notice"]');
    expect(secondNotice?.getAttribute('role')).toBe('alert');
    expect(secondNotice?.textContent).toContain('Email delivery failed.');
    expect(secondNotice?.textContent).toContain('Copy Link or Share Invite…');
    expect(secondNotice?.textContent).not.toContain('Open Email App');

    // Also verify plain-link mobile failure notice references Share Link…
    sendPersonalShareInviteEmail.mockResolvedValueOnce({
      email_sent: false,
      recipient_email: 'relative@alder.example.com',
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            key="plain-mobile-fail"
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@alder.example.com',
              displayName: 'Micah Alder',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
              canSendEmail: true,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    const memberRadio = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
      (btn) => btn.textContent?.includes('Member-Only Link')
    );
    act(() => {
      memberRadio?.click();
    });
    act(() => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-send-email-toggle"]')?.click();
    });
    const plainRecipientInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="share-email-recipient-input"]'
    );
    const plainForm = document.body.querySelector<HTMLFormElement>('[data-testid="share-email-composer"]');
    act(() => {
      if (plainRecipientInput) setFieldValue(plainRecipientInput, 'relative@alder.example.com');
    });
    await act(async () => {
      plainForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="share-email-notice"]')?.textContent).toContain(
      'Copy Link or Share Link…'
    );

    // Non-Error rejection falls back to generic warning and blank recipient submit is a no-op
    sendPersonalShareInviteEmail.mockRejectedValueOnce('raw-failure');
    await act(async () => {
      plainForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="share-email-notice"]')?.textContent).toContain(
      'We could not send that email right now.'
    );
    const callCountBeforeBlank = sendPersonalShareInviteEmail.mock.calls.length;
    act(() => {
      if (plainRecipientInput) setFieldValue(plainRecipientInput, '   ');
    });
    await act(async () => {
      plainForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(sendPersonalShareInviteEmail.mock.calls.length).toBe(callCountBeforeBlank);
  });
});
