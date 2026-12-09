/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpWikiDataSource } from '../adapters/httpWikiDataSource.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { InvitesSection } from '../pages/admin/InvitesSection.js';
import { ShareInviteModal } from './ShareInviteModal.js';
import { SharePageButton } from './SharePageButton.js';
import { buildPlainUrl } from './share/useShareInviteState.js';
import {
  buildMailtoUrl,
  buildShareCopy,
  buildSmsUrl,
  copyToClipboard,
  isCoarsePointerMobile,
  middleTruncateUrl,
  triggerNativeShare,
} from './shareHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Stout Family Archive',
    familyName: 'Stout Family',
    gedcomSourceName: 'SHARE_TEST',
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

const { bundle: publicBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const cleanups: Array<() => void> = [];

interface PropertySnapshot {
  readonly target: object;
  readonly prop: PropertyKey;
  readonly existed: boolean;
  readonly descriptor: PropertyDescriptor | undefined;
}

function captureSnapshot(target: object, prop: PropertyKey): PropertySnapshot {
  const existed = Object.hasOwn(target, prop);
  return {
    target,
    prop,
    existed,
    descriptor: existed ? Object.getOwnPropertyDescriptor(target, prop) : undefined,
  };
}

function restoreSnapshot(snapshot: PropertySnapshot): void {
  if (snapshot.existed && snapshot.descriptor) {
    Object.defineProperty(snapshot.target, snapshot.prop, snapshot.descriptor);
  } else if (Object.hasOwn(snapshot.target, snapshot.prop)) {
    Reflect.deleteProperty(snapshot.target, snapshot.prop);
  }
}

const BROWSER_GLOBAL_SNAPSHOTS: readonly PropertySnapshot[] = [
  captureSnapshot(navigator, 'share'),
  captureSnapshot(navigator, 'canShare'),
  captureSnapshot(navigator, 'clipboard'),
  captureSnapshot(navigator, 'userAgent'),
  captureSnapshot(document, 'execCommand'),
  captureSnapshot(window, 'matchMedia'),
];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const snapshot of BROWSER_GLOBAL_SNAPSHOTS) {
    restoreSnapshot(snapshot);
  }
});

describe('shareHelpers & ShareInviteModal (#129)', () => {
  it('redacts living-person names in share copy, middle-truncates long URLs with Unicode ellipsis, and encodes mailto/sms safely', () => {
    const livingCopy = buildShareCopy({
      archiveTitle: 'Stout Family Archive',
      mode: 'page',
      pageTitle: 'Living Relative Name',
      isLiving: true,
      isPrivate: true,
      includeInvite: true,
      url: 'https://stout.family/invite/inv_123?next=%2Fperson%2Fliving',
    });
    expect(livingCopy.modalTitle).toBe('Share this page');
    expect(livingCopy.modalSubtitle).toContain('open it in one tap without an account or password');
    expect(livingCopy.emailBody).toContain('Open as a guest in one tap — no account or password needed.');
    expect(livingCopy.messageText).not.toContain('Living Relative Name');
    expect(livingCopy.emailSubject).not.toContain('Living Relative Name');

    const archivePrivate = buildShareCopy({
      archiveTitle: 'Stout Family Archive',
      mode: 'archive',
      isPrivate: true,
      includeInvite: true,
      url: 'https://stout.family/invite/inv_1',
    });
    expect(archivePrivate.modalTitle).toContain('Invite family');
    expect(archivePrivate.modalSubtitle).toContain('open the archive in one tap');
    expect(archivePrivate.messageText).toContain('Thought you’d enjoy');
    expect(archivePrivate.messageText).toContain('Open it as a guest in one tap');

    const archivePublic = buildShareCopy({
      archiveTitle: 'Stout Family Archive',
      mode: 'archive',
      isPrivate: false,
      includeInvite: false,
      url: 'https://stout.family/',
    });
    expect(archivePublic.modalTitle).toContain('Share Stout Family Archive');

    const pagePublic = buildShareCopy({
      archiveTitle: 'Stout Family Archive',
      mode: 'page',
      pageTitle: 'Arthur Stout',
      isPrivate: false,
      includeInvite: false,
      url: 'https://stout.family/person/arthur-stout',
    });
    expect(pagePublic.modalTitle).toBe('Share Arthur Stout');
    expect(pagePublic.messageText).toContain('Thought you’d like');

    expect(middleTruncateUrl('https://stout.family/', 44)).toBe('https://stout.family/');
    expect(middleTruncateUrl('https://stout.family/very/long/path', 8)).toBe(
      'https://stout.family/very/long/path'
    );
    const truncated = middleTruncateUrl(
      'https://stout.family/invite/inv_personal_998877665544?next=%2Fperson%2Farthur-stout',
      44
    );
    expect(truncated).toContain('…');
    expect(truncated).not.toContain('...');
    expect(truncated.startsWith('https://stout.family/')).toBe(true);
    expect(truncated.endsWith('arthur-stout')).toBe(true);

    const mailto = buildMailtoUrl('Our Stout Family Archive', 'Hi Dave,\nCheck this out');
    expect(mailto).toContain('subject=Our%20Stout%20Family%20Archive');
    expect(mailto).not.toContain('+');

    const sms = buildSmsUrl('Hi Dave check this out');
    expect(sms).toContain('body=Hi%20Dave%20check%20this%20out');
    expect(typeof isCoarsePointerMobile()).toBe('boolean');
  });

  it('handles AbortError, unsupported navigator.share, canShare=false, and 3-tier copyToClipboard', async () => {
    const abortErr = new Error('cancelled');
    abortErr.name = 'AbortError';
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(abortErr),
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn().mockReturnValue(true),
    });
    expect(
      await triggerNativeShare({ title: 'Stout Family Archive', url: 'https://stout.family/invite/inv_1' })
    ).toBe('cancelled');

    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });
    expect(
      await triggerNativeShare({ title: 'Stout Family Archive', url: 'https://stout.family/invite/inv_1' })
    ).toBe('unsupported');

    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    expect(
      await triggerNativeShare({ title: 'Stout Family Archive', url: 'https://stout.family/invite/inv_1' })
    ).toBe('unsupported');

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    expect(await copyToClipboard('https://stout.family')).toBe(true);

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const origExec = document.execCommand;
    try {
      document.execCommand = vi.fn().mockReturnValue(true);
      expect(await copyToClipboard('https://stout.family')).toBe(true);

      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = undefined as unknown as typeof document.execCommand;
      expect(await copyToClipboard('https://stout.family')).toBe(false);
    } finally {
      document.execCommand = origExec;
    }
  });

  it('pre-mints personal invite on open, triggers navigator.share synchronously, handles living cue, and toggles recipient link radiogroup via click and keyboard', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    const getOrCreatePersonalShareInvite = vi.fn(async () => ({
      invite: {
        token: 'inv_personal_99',
        label: 'Shared by Micah',
        created_by: 'micah@example.com',
        created_at: '2026-11-29T00:00:00Z',
        expires_at: '2026-12-29T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://stout.family/invite/inv_personal_99',
      share_url: 'https://stout.family/invite/inv_personal_99?next=%2Fperson%2Farthur-stout',
      reused: false,
    }));

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite,
    };

    const onClose = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-stout']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@example.com',
              displayName: 'Micah',
              role: 'editor',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={onClose}
              mode="page"
              targetPath="/person/arthur-stout"
              pageTitle="Arthur Stout"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(getOrCreatePersonalShareInvite).toHaveBeenCalledWith({ next: '/person/arthur-stout' });
    expect(document.body.textContent).toContain('Includes private details for living family');

    const shareBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-native-cta"]');
    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://stout.family/invite/inv_personal_99?next=%2Fperson%2Farthur-stout',
      })
    );
    expect(document.body.textContent).toContain('Shared.');

    const radioGroup = document.body.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Recipient link type"]'
    );
    const radios = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const guestPassRadio = radios.find((r) => r.textContent?.includes('Family Guest Pass'));
    const memberLinkRadio = radios.find((r) => r.textContent?.includes('Has an Account'));
    expect(guestPassRadio?.getAttribute('aria-checked')).toBe('true');
    expect(memberLinkRadio?.getAttribute('aria-checked')).toBe('false');

    act(() => {
      memberLinkRadio?.click();
    });
    expect(memberLinkRadio?.getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).toContain(
      'Sends a regular page link — they’ll sign in with their existing account.'
    );

    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(/\/person\/arthur-stout$/),
      })
    );

    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(guestPassRadio?.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(guestPassRadio);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders desktop fallback controls, middle-truncated translate=no link with full title, pending mailto guard, and Link/Message Copied button states', async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    const fullShareUrl =
      'https://stout.family/invite/inv_desktop_long_token_998877?next=%2Fperson%2Farthur-stout';
    let resolveMint:
      | ((v: {
          invite: {
            token: string;
            label: string;
            created_by: string;
            created_at: string;
            expires_at: string;
            revoked_at: null;
            uses: number;
            last_used_at: null;
          };
          invite_url: string;
          share_url: string;
          reused: boolean;
        }) => void)
      | null = null;

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: () =>
        new Promise((resolve) => {
          resolveMint = resolve;
        }),
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      vi.useRealTimers();
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-stout']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'micah@example.com',
              displayName: 'Micah',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="page" targetPath="/person/arthur-stout" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    // While preparing link, clicking Open Email App prevents default navigation and primary CTA is disabled
    expect(document.body.textContent).toContain('Preparing link…');
    const pendingCopyBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-copy-link-btn"]'
    );
    expect(pendingCopyBtn?.disabled).toBe(true);
    expect(pendingCopyBtn?.getAttribute('aria-busy')).toBe('true');

    const pendingMailLink = [...document.body.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Open Email App')
    );
    const mailClickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => {
      pendingMailLink?.dispatchEvent(mailClickEv);
    });
    expect(mailClickEv.defaultPrevented).toBe(true);

    await act(async () => {
      resolveMint?.({
        invite: {
          token: 'inv_desktop_long_token_998877',
          label: 'Shared by Micah',
          created_by: 'micah@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2026-12-29T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://stout.family/invite/inv_desktop_long_token_998877',
        share_url: fullShareUrl,
        reused: true,
      });
      await Promise.resolve();
    });

    const linkSpan = document.body.querySelector<HTMLSpanElement>('[translate="no"]');
    expect(linkSpan?.getAttribute('title')).toBe(fullShareUrl);
    expect(linkSpan?.textContent).toContain('…');

    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(clipboardSpy).toHaveBeenCalledWith(fullShareUrl);
    expect(copyBtn?.textContent).toContain('Link Copied');
    expect(copyBtn?.querySelector('svg')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(2300);
    });
    expect(copyBtn?.textContent).toBe('Copy Link');

    // Trigger copy again, then unmount while timer is active to exercise clearCopiedTimer cleanup
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    act(() => {
      root.unmount();
    });
    vi.useRealTimers();
  });

  it('handles non-Error invite rejection retry and manual copy fallback, and 1-tap public SharePageButton', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const origExec = document.execCommand;
    document.execCommand = undefined as unknown as typeof document.execCommand;

    let attempt = 0;
    const getOrCreatePersonalShareInvite = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw 'non-error-rejection';
      }
      if (attempt === 2) {
        throw new Error('Network offline');
      }
      return {
        invite: {
          token: 'inv_desktop_1',
          label: 'Shared by Micah',
          created_by: 'micah@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2026-12-29T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://stout.family/invite/inv_desktop_1',
        share_url: 'https://stout.family/invite/inv_desktop_1',
        reused: true,
      };
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      document.execCommand = origExec;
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
              email: 'micah@example.com',
              displayName: 'Micah',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain('We couldn’t prepare a private family link right now.');
    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Network offline');

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });

    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    const manualInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Shareable link"]');
    expect(manualInput).not.toBeNull();
    act(() => {
      manualInput?.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    });

    // SharePageButton on public archive opens modal on desktop (no navigator.share)
    const pubContainer = document.createElement('div');
    document.body.append(pubContainer);
    const pubRoot = createRoot(pubContainer);
    cleanups.push(() => {
      act(() => pubRoot.unmount());
      pubContainer.remove();
    });
    await act(async () => {
      pubRoot.render(
        <MemoryRouter initialEntries={['/person/arthur-stout']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Stout" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    act(() => {
      pubContainer.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]')?.click();
    });
    expect(document.body.querySelector('[data-testid="share-invite-modal"]')).not.toBeNull();
  });

  it('supports 1-tap public mobile SharePageButton and Copy Message + backdrop dismiss', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      window.matchMedia = origMatchMedia;
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-stout']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Stout" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]')?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalled();

    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal open={true} onClose={onClose} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    const copyMsgBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Copy Message')
    );
    await act(async () => {
      copyMsgBtn?.click();
      await Promise.resolve();
    });
    expect(copyMsgBtn?.textContent).toContain('Message Copied');
    expect(document.body.textContent).toContain('Invite message copied');

    const backdropDismiss = document.body.querySelector<HTMLButtonElement>('button[tabindex="-1"]');
    act(() => {
      backdropDismiss?.click();
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('handles native share NotAllowedError fallback to clipboard (with Link Copied button state) and iOS sms separator', async () => {
    const origUa = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    try {
      expect(buildSmsUrl('Hi Dave')).toBe('sms:&body=Hi%20Dave');
    } finally {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUa });
    }

    const notAllowed = new Error('NotAllowedError');
    notAllowed.name = 'NotAllowedError';
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(notAllowed),
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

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
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal open={false} onClose={() => {}} mode="archive" />
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const shareBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-native-cta"]');
    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Link copied');
    expect(document.body.querySelector('[data-testid="share-copy-link-btn"]')?.textContent).toContain(
      'Link Copied'
    );
  });

  it('covers HttpWikiDataSource.getOrCreatePersonalShareInvite valid/invalid responses and mobile SMS fallback link', async () => {
    const validDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            invite: { token: 'inv_http_1', label: 'Shared by Micah' },
            invite_url: 'https://stout.family/invite/inv_http_1',
            share_url: 'https://stout.family/invite/inv_http_1?next=%2Ftree',
            reused: false,
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        ),
    });
    const res = await validDs.getOrCreatePersonalShareInvite({ next: '/tree' });
    expect(res.share_url).toContain('inv_http_1');

    const badDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(JSON.stringify({ wrong: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    await expect(badDs.getOrCreatePersonalShareInvite()).rejects.toThrow(
      'Invalid personal share invite response'
    );

    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      window.matchMedia = origMatchMedia;
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Send by Text');
  });

  it('covers InvitesSection progressive Share button, SharePageButton fallback to modal, and nativeShare manual copy fallback', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const origMatchMedia = window.matchMedia;
    const origExec = document.execCommand;
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      window.matchMedia = origMatchMedia;
      document.execCommand = origExec;
    });

    await act(async () => {
      root.render(
        <InvitesSection
          invites={[
            {
              token: 'inv_admin_share_1',
              label: 'Uncle Dave',
              created_by: 'micah@example.com',
              created_at: '2026-11-29T00:00:00Z',
              expires_at: '2026-12-29T00:00:00Z',
              revoked_at: null,
              uses: 0,
              last_used_at: null,
            },
          ]}
          inviteLabel=""
          inviteDays="30"
          busyKey={null}
          copiedKey={null}
          pendingConfirm={null}
          createdInviteUrl={null}
          onInviteLabelChange={() => {}}
          onInviteDaysChange={() => {}}
          onCreateInvite={async (e) => {
            e.preventDefault();
          }}
          onRevokeInvite={async () => {}}
          onCopyText={() => {}}
          onDismissCreatedInvite={() => {}}
          onSetPendingConfirm={() => {}}
        />
      );
      await Promise.resolve();
    });
    const adminShareBtn = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent === 'Share'
    );
    expect(adminShareBtn).toBeDefined();
    await act(async () => {
      adminShareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalledWith({
      title: 'Uncle Dave',
      url: expect.stringMatching(/\/invite\/inv_admin_share_1$/),
    });

    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('blocked')),
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = undefined as unknown as typeof document.execCommand;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-stout']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Stout" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]')?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="share-invite-modal"]')).not.toBeNull();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-native-cta"]')?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('input[aria-label="Shareable link"]')).not.toBeNull();
  });

  it('renders archival link preview card for deceased ancestor and redaction notice for living relative', async () => {
    const { bundle: richBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [
        {
          id: 'per_arthur_stout',
          slug: 'arthur-stout',
          full_name: 'Arthur Stout',
          given_name: 'Arthur',
          surname: 'Stout',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1878',
          death_edtf: '1949',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'stout',
          has_primary_source: true,
          portrait_url: '/media/arthur-portrait.jpg',
          thumb_url: null,
        },
        {
          id: 'per_carol_living',
          slug: 'carol-living',
          full_name: 'Carol Living',
          given_name: 'Carol',
          surname: 'Living',
          alt_names: [],
          sex: 'F',
          birth_edtf: '1988-05-12',
          death_edtf: '',
          is_living: true,
          lineage_group: 'descendant',
          branch: 'stout',
          has_primary_source: false,
          portrait_url: null,
          thumb_url: null,
        },
      ],
      places: [
        {
          id: 'plc_bedford_ma',
          slug: 'bedford-ma',
          name: 'Bedford',
          full_name: 'Bedford, Massachusetts',
          place_type: 'town',
          parent_id: null,
          lat: 42.4906,
          lng: -71.276,
          summary: 'Historic town in Middlesex County.',
          photo_url: null,
        },
      ],
      events: [],
      sources: [],
      kinship: [],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: richBundle, etag: '"r2"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: async ({ next } = {}) => ({
        invite: {
          token: 'inv_preview_test_1',
          label: 'Shared by Father-in-Law',
          created_by: 'grandpa@stout.family',
          created_at: '2026-06-01T12:00:00Z',
          expires_at: '2026-07-01T12:00:00Z',
          uses: 0,
          last_used_at: null,
          revoked_at: null,
        },
        invite_url: 'https://stout.family/invite/inv_preview_test_1',
        share_url: `https://stout.family/invite/inv_preview_test_1?next=${encodeURIComponent(next ?? '/')}`,
        reused: false,
      }),
    };

    // 1. Deceased ancestor preview card shows name, lifespan, portrait, and sharer attribution
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={richBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              email: 'grandpa@stout.family',
              displayName: 'Father-in-Law',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
            }}
            dataSource={dataSource}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-stout"
              pageTitle="Arthur Stout"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const previewEl = document.body.querySelector('[data-testid="share-link-preview"]');
    expect(previewEl).not.toBeNull();
    expect(previewEl?.textContent).toContain('Arthur Stout');
    expect(previewEl?.textContent).toContain('1878–1949');
    expect(previewEl?.textContent).toContain('Shared by Father-in-Law · Private Invite');
    expect(previewEl?.querySelector('img')?.getAttribute('src')).toBe('/media/arthur-portrait.jpg');
    expect(document.body.querySelector('[data-testid="share-living-redaction-notice"]')).toBeNull();

    // 2. Living relative preview hides personal details and shows redaction notice
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={richBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              email: 'grandpa@stout.family',
              displayName: 'Father-in-Law',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
            }}
            dataSource={dataSource}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/carol-living"
              pageTitle="Carol Living"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const livingPreviewEl = document.body.querySelector('[data-testid="share-link-preview"]');
    expect(livingPreviewEl?.textContent).toContain('Stout Family Archive');
    expect(livingPreviewEl?.textContent).not.toContain('Carol Living');
    expect(livingPreviewEl?.textContent).not.toContain('1988');
    expect(livingPreviewEl?.querySelector('img')).toBeNull();
    const notice = document.body.querySelector('[data-testid="share-living-redaction-notice"]');
    expect(notice?.textContent).toContain('generic archive cover');

    // 3. Place preview shows place name and summary
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={richBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              email: 'grandpa@stout.family',
              displayName: 'Father-in-Law',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
            }}
            dataSource={dataSource}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/place/bedford-ma"
              pageTitle="Bedford, Massachusetts"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const placePreviewEl = document.body.querySelector('[data-testid="share-link-preview"]');
    expect(placePreviewEl?.textContent).toContain('Bedford, Massachusetts');
    expect(placePreviewEl?.textContent).toContain('Historic town in Middlesex County.');

    // 4. Generic non-entity page with pageTitle and malformed URI segment falls back cleanly
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={richBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              email: 'grandpa@stout.family',
              displayName: '',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
            }}
            dataSource={dataSource}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/%E0%A4%A"
              pageTitle="Family Timeline"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const timelinePreviewEl = document.body.querySelector('[data-testid="share-link-preview"]');
    expect(timelinePreviewEl?.textContent).toContain('Family Timeline');
    expect(timelinePreviewEl?.textContent).toContain('Private Invite');

    // 5. Public archive mode, null bundle, bare place without summary, and blank person name with thumb_url fallback
    const edgeBundle: ArchiveBundle = {
      ...richBundle,
      people: [
        {
          ...richBundle.people[0]!,
          id: 'per_blank_thumb',
          slug: 'blank-thumb',
          full_name: '   ',
          portrait_url: null,
          thumb_url: '/media/arthur-thumb.jpg',
        },
      ],
      places: [
        {
          ...richBundle.places[0]!,
          id: 'plc_bare_ui',
          slug: 'bare-ui',
          name: '   ',
          full_name: '   ',
          summary: '',
          photo_url: null,
        },
      ],
    };
    const publicSiteConfig: KinloomSiteConfig = {
      ...siteConfig,
      site: { ...siteConfig.site, title: '', footerCredit: '' },
      ...(siteConfig.brand ? { brand: { ...siteConfig.brand, showFooterCredit: false } } : {}),
    };

    for (const props of [
      {
        bundle: null,
        mode: 'archive' as const,
        targetPath: undefined,
        pageTitle: undefined,
        isLiving: false,
      },
      {
        bundle: edgeBundle,
        mode: 'page' as const,
        targetPath: '/person/blank-thumb',
        pageTitle: '',
        isLiving: false,
      },
      {
        bundle: edgeBundle,
        mode: 'page' as const,
        targetPath: '/place/bare-ui',
        pageTitle: '',
        isLiving: false,
      },
      {
        bundle: edgeBundle,
        mode: 'page' as const,
        targetPath: '/person/blank-thumb',
        pageTitle: '',
        isLiving: true,
      },
    ]) {
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ArchiveProvider
              siteConfig={publicSiteConfig}
              initialBundle={props.bundle}
              session={{ authenticated: false, principal_kind: 'anonymous', role: 'viewer' }}
              capabilities={{
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
              }}
              dataSource={dataSource}
            >
              <ShareInviteModal
                open={true}
                onClose={() => {}}
                mode={props.mode}
                targetPath={props.targetPath}
                pageTitle={props.pageTitle}
                isLiving={props.isLiving}
              />
            </ArchiveProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
      });
      expect(document.body.querySelector('[data-testid="share-link-preview"]')).not.toBeNull();
    }
  });

  it('prepends normalized baseUrl in buildPlainUrl, ShareInviteModal, and SharePageButton without double-prepending', async () => {
    const origin = window.location.origin;

    expect(buildPlainUrl('/', '/')).toBe(`${origin}/`);
    expect(buildPlainUrl('/person/sidney-jones?tab=timeline', '/')).toBe(
      `${origin}/person/sidney-jones?tab=timeline`
    );
    expect(buildPlainUrl('/', '/kinloom/')).toBe(`${origin}/kinloom/`);
    expect(buildPlainUrl('/', '/kinloom')).toBe(`${origin}/kinloom/`);
    expect(buildPlainUrl('/', '/kinloom///')).toBe(`${origin}/kinloom/`);
    expect(buildPlainUrl('/', '///')).toBe(`${origin}/`);
    expect(buildPlainUrl('/person/sidney-jones', 'kinloom/')).toBe(`${origin}/kinloom/person/sidney-jones`);
    expect(buildPlainUrl('/person/sidney-jones?tab=timeline', '/kinloom/')).toBe(
      `${origin}/kinloom/person/sidney-jones?tab=timeline`
    );

    const prevPath = `${window.location.pathname}${window.location.search}`;
    window.history.pushState({}, '', '/kinloom/person/sidney-jones');
    try {
      expect(buildPlainUrl(undefined, '/kinloom/')).toBe(`${origin}/kinloom/person/sidney-jones`);
    } finally {
      window.history.pushState({}, '', prevPath || '/');
    }

    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      window.matchMedia = origMatchMedia;
    });

    // SharePageButton on mobile public archive with subpath baseUrl="/kinloom/"
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/sidney-jones?tab=timeline']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            baseUrl="/kinloom/"
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Sidney Jones" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]')?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: `${origin}/kinloom/person/sidney-jones?tab=timeline`,
      })
    );

    // SharePageButton on mobile public archive with root baseUrl="/"
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/sidney-jones?tab=timeline']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            baseUrl="/"
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Sidney Jones" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]')?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: `${origin}/person/sidney-jones?tab=timeline`,
      })
    );

    // ShareInviteModal on subpath baseUrl="/kinloom/" uses prefixed plainUrl while keeping app-relative next for invite minting
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });
    const getOrCreatePersonalShareInvite = vi.fn(async () => ({
      invite: {
        token: 'inv_subpath_1',
        label: 'Shared by Alex',
        created_by: 'alex@example.com',
        created_at: '2026-11-29T00:00:00Z',
        expires_at: '2026-12-29T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://archive.example.com/kinloom/invite/inv_subpath_1',
      share_url: 'https://archive.example.com/kinloom/invite/inv_subpath_1?next=%2Fperson%2Fsidney-jones',
      reused: false,
    }));

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/sidney-jones?tab=timeline']}>
          <ArchiveProvider
            key="private-subpath"
            siteConfig={siteConfig}
            baseUrl="/kinloom/"
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
            }}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'alex@example.com',
              displayName: 'Alex Garcia',
              role: 'editor',
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/sidney-jones?tab=timeline"
              pageTitle="Sidney Jones"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(getOrCreatePersonalShareInvite).toHaveBeenCalledWith({
      next: '/person/sidney-jones?tab=timeline',
    });

    const memberLinkRadio = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (r) => r.textContent?.includes('Has an Account')
    );
    act(() => {
      memberLinkRadio?.click();
    });
    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(clipboardSpy).toHaveBeenCalledWith(`${origin}/kinloom/person/sidney-jones?tab=timeline`);

    // Archive mode on subpath baseUrl="/kinloom/" resolves to ${origin}/kinloom/
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            key="public-subpath-archive"
            siteConfig={siteConfig}
            baseUrl="/kinloom/"
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    const archiveCopyBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-copy-link-btn"]'
    );
    await act(async () => {
      archiveCopyBtn?.click();
      await Promise.resolve();
    });
    expect(clipboardSpy).toHaveBeenLastCalledWith(`${origin}/kinloom/`);
  });
});
