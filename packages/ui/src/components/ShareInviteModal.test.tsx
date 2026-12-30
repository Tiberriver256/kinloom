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
import {
  appendOgPreviewKey,
  buildPlainUrl,
  isOgPreviewablePath,
  stripOgQueryParamFromPath,
} from './share/useShareInviteState.js';
import {
  buildMailtoUrl,
  buildNarrativeAudioShareUrl,
  buildNarrativeAudioTargetPath,
  buildPodcastShowcaseUrl,
  buildShareCopy,
  buildSmsUrl,
  canNativeSharePngFiles,
  copyToClipboard,
  formatKinshipShareSubject,
  isCoarsePointerMobile,
  middleTruncateUrl,
  type ShareContentKind,
  shareOrCopyLink,
  triggerNativeShare,
} from './shareHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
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
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      pageTitle: 'Living Relative Name',
      isLiving: true,
      isPrivate: true,
      includeInvite: true,
      url: 'https://alder.example.com/invite/inv_123?next=%2Fperson%2Fliving',
    });
    expect(livingCopy.modalTitle).toBe('Share this page');
    expect(livingCopy.modalSubtitle).toContain('read-only guest');
    expect(livingCopy.modalSubtitle).toContain('enroll as editors');
    expect(livingCopy.modalSubtitle).not.toContain('in one tap');
    expect(livingCopy.emailBody).toContain('Open as a guest right away — no account or password needed.');
    expect(livingCopy.emailBody).not.toContain('in one tap');
    expect(livingCopy.messageText).not.toContain('Living Relative Name');
    expect(livingCopy.emailSubject).not.toContain('Living Relative Name');

    const archivePrivate = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'archive',
      isPrivate: true,
      includeInvite: true,
      url: 'https://alder.example.com/invite/inv_1',
    });
    expect(archivePrivate.modalTitle).toContain('Invite family');
    expect(archivePrivate.modalSubtitle).toContain('read-only guest');
    expect(archivePrivate.modalSubtitle).not.toContain('in one tap');
    expect(archivePrivate.messageText).toContain('Thought you’d enjoy');
    expect(archivePrivate.messageText).toContain('Open it as a guest right away');
    expect(archivePrivate.messageText).not.toContain('in one tap');

    const archivePublic = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'archive',
      isPrivate: false,
      includeInvite: false,
      url: 'https://alder.example.com/',
    });
    expect(archivePublic.modalTitle).toContain('Share Alder Family Archive');

    const pagePublic = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      pageTitle: 'Arthur Alder',
      isPrivate: false,
      includeInvite: false,
      url: 'https://alder.example.com/person/arthur-alder',
    });
    expect(pagePublic.modalTitle).toBe('Share this page');
    expect(pagePublic.modalSubtitle).toBe('Send a direct link so family can view this page.');
    expect(pagePublic.modalSubject).toBe('Arthur Alder');
    expect(pagePublic.messageText).toContain('Thought you’d like');

    expect(middleTruncateUrl('https://alder.example/', 44)).toBe('https://alder.example/');
    expect(middleTruncateUrl('https://alder.example/very/long/path', 8)).toBe(
      'https://alder.example/very/long/path'
    );
    const truncated = middleTruncateUrl(
      'https://alder.example/invite/inv_personal_998877665544?next=%2Fperson%2Farthur-alder',
      44
    );
    expect(truncated).toContain('…');
    expect(truncated).not.toContain('...');
    expect(truncated.startsWith('https://alder.example/')).toBe(true);
    expect(truncated.endsWith('arthur-alder')).toBe(true);

    const mailto = buildMailtoUrl('Our Alder Family Archive', 'Hi Dave,\nCheck this out');
    expect(mailto).toContain('subject=Our%20Alder%20Family%20Archive');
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
      await triggerNativeShare({
        title: 'Alder Family Archive',
        url: 'https://alder.example.com/invite/inv_1',
      })
    ).toBe('cancelled');

    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });
    expect(
      await triggerNativeShare({
        title: 'Alder Family Archive',
        url: 'https://alder.example.com/invite/inv_1',
      })
    ).toBe('unsupported');

    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    expect(
      await triggerNativeShare({
        title: 'Alder Family Archive',
        url: 'https://alder.example.com/invite/inv_1',
      })
    ).toBe('unsupported');

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    expect(await copyToClipboard('https://alder.example.com')).toBe(true);

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const origExec = document.execCommand;
    try {
      document.execCommand = vi.fn().mockReturnValue(true);
      expect(await copyToClipboard('https://alder.example.com')).toBe(true);

      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = undefined as unknown as typeof document.execCommand;
      expect(await copyToClipboard('https://alder.example.com')).toBe(false);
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
        expires_at: '2099-01-01T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://alder.example.com/invite/inv_personal_99',
      share_url: 'https://alder.example.com/invite/inv_personal_99?next=%2Fperson%2Farthur-alder',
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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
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
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(getOrCreatePersonalShareInvite).toHaveBeenCalledWith({ next: '/person/arthur-alder' });
    expect(document.body.textContent).toContain(
      'Grants access to the full private archive, including living family records. Share only with trusted relatives.'
    );

    const shareBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-native-cta"]');
    expect(shareBtn?.textContent).toBe('Share Invite…');
    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://alder.example.com/invite/inv_personal_99?next=%2Fperson%2Farthur-alder',
      })
    );
    expect(document.body.textContent).toContain('Shared.');

    const radioGroup = document.body.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Recipient link type"]'
    );
    const radios = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const guestPassRadio = radios.find((r) => r.textContent?.includes('Family Guest Pass'));
    const memberLinkRadio = radios.find((r) => r.textContent?.includes('Member-Only Link'));
    expect(guestPassRadio?.getAttribute('aria-checked')).toBe('true');
    expect(memberLinkRadio?.getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain('Opens the whole private archive as a read-only guest');
    expect(document.body.textContent).not.toContain('in one tap');

    act(() => {
      memberLinkRadio?.click();
    });
    expect(memberLinkRadio?.getAttribute('aria-checked')).toBe('true');
    expect(shareBtn?.textContent).toBe('Share Link…');
    expect(document.body.textContent).toContain(
      'Direct link to this page. Recipients must sign in with an enrolled family account.'
    );

    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(/\/person\/arthur-alder$/),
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
      'https://alder.example.com/invite/inv_desktop_long_token_998877?next=%2Fperson%2Farthur-alder';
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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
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
            <ShareInviteModal open={true} onClose={() => {}} mode="page" targetPath="/person/arthur-alder" />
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
          expires_at: '2099-01-01T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://alder.example.com/invite/inv_desktop_long_token_998877',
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
      if (attempt === 3) {
        throw Object.assign(new Error('Active invite limit reached.'), { code: 'RATE_LIMITED', status: 429 });
      }
      if (attempt === 4) {
        throw { status: 429 };
      }
      if (attempt === 5) {
        throw { code: 'CSRF_ORIGIN_MISMATCH' };
      }
      if (attempt === 6) {
        throw new Error('Invalid personal share invite response');
      }
      return {
        invite: {
          token: 'inv_desktop_1',
          label: 'Shared by Micah',
          created_by: 'micah@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: new Date(Date.now() + 12 * 3_600_000).toISOString(),
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://alder.example.com/invite/inv_desktop_1',
        share_url: 'https://alder.example.com/invite/inv_desktop_1',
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
    expect(document.body.textContent).toContain(
      'We couldn’t reach the family archive. Check your internet connection and try again.'
    );
    expect(document.body.textContent).not.toContain('Network offline');

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      'You reached the limit of 25 active invite links. Ask an archive administrator to revoke older links before creating a new one.'
    );

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      'You reached the limit of 25 active invite links. Ask an archive administrator to revoke older links before creating a new one.'
    );

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      'Your browser blocked this request for security. Reload this page and try again.'
    );

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      'We couldn’t prepare a private family link right now. Please try again.'
    );
    expect(document.body.textContent).not.toContain('Invalid personal share invite response');

    await act(async () => {
      [...document.body.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Try Again'))
        ?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Active for 1 day (until');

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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Alder" />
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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Alder" />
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
    expect(document.body.textContent).toContain('Message copied.');
    expect(document.body.textContent).not.toContain('Invite message copied');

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
            invite_url: 'https://alder.example.com/invite/inv_http_1',
            share_url: 'https://alder.example.com/invite/inv_http_1?next=%2Ftree',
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
              expires_at: '2099-01-01T00:00:00Z',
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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <SharePageButton pageTitle="Arthur Alder" />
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
        expires_at: '2099-01-01T00:00:00Z',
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
      (r) => r.textContent?.includes('Member-Only Link')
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

  it('prefetches signed ?og= key for deceased person in private mode, emits it synchronously on Has an Account Copy Link & Send by Text or Email, and omits it for living or public', async () => {
    const signedOgKey = 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });

    const getOrCreatePersonalShareInvite = vi.fn(async () => ({
      invite: {
        token: 'inv_og_deceased_1',
        label: 'Shared by Alex',
        created_by: 'alex@example.com',
        created_at: '2026-11-29T00:00:00Z',
        expires_at: '2099-01-01T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://alder.example.com/invite/inv_og_deceased_1',
      share_url: 'https://alder.example.com/invite/inv_og_deceased_1?next=%2Fperson%2Farthur-alder',
      reused: false,
    }));

    let resolveOgKey: ((res: { key: string | null; query_param: 'og' }) => void) | null = null;
    const mintOgPreviewKey = vi.fn(
      () =>
        new Promise<{ key: string | null; query_param: 'og' }>((resolve) => {
          resolveOgKey = resolve;
        })
    );

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const origin = window.location.origin;

    // 1. Deceased person in private mode prefetches ?og= key and strips any stale ?og= from targetPath
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder?og=v1.stale&tab=bio']}>
          <ArchiveProvider
            key="private-deceased-og"
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
              mintOgPreviewKey,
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
              targetPath="/person/arthur-alder?og=v1.stale&tab=bio"
              pageTitle="Arthur Alder"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(getOrCreatePersonalShareInvite).toHaveBeenCalledWith({ next: '/person/arthur-alder?tab=bio' });
    expect(mintOgPreviewKey).toHaveBeenCalledWith(
      { path: '/person/arthur-alder?tab=bio' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    // Switch to "Member-Only Link" while OG prefetch is still pending -> preparing guard prevents copying bare URL
    const memberRadio = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((r) =>
      r.textContent?.includes('Member-Only Link')
    );
    act(() => {
      memberRadio?.click();
    });
    const pendingNativeBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-native-cta"]'
    );
    const pendingCopyBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-copy-link-btn"]'
    );
    expect(pendingNativeBtn?.disabled).toBe(true);
    expect(pendingCopyBtn?.disabled).toBe(true);

    // Resolve prefetched OG key -> both Send by Text or Email and Copy Link emit ?og=<key> synchronously inside click
    await act(async () => {
      resolveOgKey?.({ key: signedOgKey, query_param: 'og' });
      await Promise.resolve();
    });

    const expectedSignedUrl = `${origin}/person/arthur-alder?tab=bio&og=${signedOgKey}`;
    expect(pendingNativeBtn?.disabled).toBe(false);
    expect(pendingCopyBtn?.disabled).toBe(false);

    // Synchronous invocation check: assert clipboardSpy and shareMock fire before any microtask flush
    await act(async () => {
      pendingCopyBtn?.click();
      expect(clipboardSpy).toHaveBeenCalledWith(expectedSignedUrl);
      await Promise.resolve();
    });

    await act(async () => {
      pendingNativeBtn?.click();
      expect(shareMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expectedSignedUrl,
        })
      );
      await Promise.resolve();
    });

    // 2. Living person in private mode NEVER calls mintOgPreviewKey and emits bare URL with NO ?og=
    mintOgPreviewKey.mockClear();
    clipboardSpy.mockClear();
    shareMock.mockClear();
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/jordan-alder']}>
          <ArchiveProvider
            key="private-living-no-og"
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
              mintOgPreviewKey,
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
              targetPath="/person/jordan-alder"
              pageTitle="Jordan Alder"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(mintOgPreviewKey).not.toHaveBeenCalled();

    const livingMemberRadio = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (r) => r.textContent?.includes('Member-Only Link')
    );
    act(() => {
      livingMemberRadio?.click();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]')?.click();
      expect(clipboardSpy).toHaveBeenCalledWith(`${origin}/person/jordan-alder`);
      await Promise.resolve();
    });

    // 3. Public mode NEVER calls mintOgPreviewKey and emits bare URL without ?og=
    mintOgPreviewKey.mockClear();
    clipboardSpy.mockClear();
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            key="public-no-og"
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              mintOgPreviewKey,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(mintOgPreviewKey).not.toHaveBeenCalled();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]')?.click();
      expect(clipboardSpy).toHaveBeenCalledWith(`${origin}/person/arthur-alder`);
      await Promise.resolve();
    });

    // 4. Failed OG key prefetch falls back gracefully to bare URL without blocking sharing
    const failingMint = vi.fn().mockRejectedValue(new Error('forbidden'));
    clipboardSpy.mockClear();
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            key="private-og-error-fallback"
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              mintOgPreviewKey: failingMint,
            }}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'alex@example.com',
              displayName: 'Alex Garcia',
              role: 'viewer',
            }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
              canManageSite: false,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(failingMint).toHaveBeenCalledTimes(1);
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]')?.click();
      expect(clipboardSpy).toHaveBeenCalledWith(`${origin}/person/arthur-alder`);
      await Promise.resolve();
    });

    // 5. HttpWikiDataSource.mintOgPreviewKey valid/null/invalid responses & pure helper edge cases
    const validDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(JSON.stringify({ key: signedOgKey, query_param: 'og' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(await validDs.mintOgPreviewKey({ path: '/person/arthur-alder' })).toEqual({
      key: signedOgKey,
      query_param: 'og',
    });

    const nullKeyDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(JSON.stringify({ key: null, query_param: 'og' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(await nullKeyDs.mintOgPreviewKey({ path: '/time' })).toEqual({
      key: null,
      query_param: 'og',
    });

    const badDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(JSON.stringify({ key: 123 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    await expect(badDs.mintOgPreviewKey({ path: '/person/arthur-alder' })).rejects.toThrow(
      'Invalid OG preview key value'
    );

    const missingFieldDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    await expect(missingFieldDs.mintOgPreviewKey({ path: '/person/arthur-alder' })).rejects.toThrow(
      'Invalid OG preview key response'
    );

    expect(isOgPreviewablePath('/person/arthur-alder')).toBe(true);
    expect(isOgPreviewablePath('/place/harbor-ohio/')).toBe(true);
    expect(isOgPreviewablePath('/tree')).toBe(true);
    expect(isOgPreviewablePath('/map?person=arthur-alder')).toBe(true);
    expect(isOgPreviewablePath('/kinship')).toBe(true);
    expect(isOgPreviewablePath('/stories')).toBe(true);
    expect(isOgPreviewablePath('/stories/harbor-crossing')).toBe(true);
    expect(isOgPreviewablePath('/recipes')).toBe(true);
    expect(isOgPreviewablePath('/recipes/cardamom-rolls/')).toBe(true);
    expect(isOgPreviewablePath('/books')).toBe(true);
    expect(isOgPreviewablePath('/time')).toBe(true);
    expect(isOgPreviewablePath('/time?year=1920')).toBe(true);
    expect(isOgPreviewablePath('/evidence')).toBe(true);
    expect(isOgPreviewablePath('/evidence?tab=photos')).toBe(true);
    expect(isOgPreviewablePath('/evidence/src_census_1850')).toBe(true);
    expect(isOgPreviewablePath('/evidence/src_census_1850?page=2')).toBe(true);
    expect(isOgPreviewablePath('/evidence/src%3Acensus%3A1850/?page=3&q=alder')).toBe(true);
    expect(isOgPreviewablePath('/places')).toBe(true);
    expect(isOgPreviewablePath('/')).toBe(false);
    expect(isOgPreviewablePath('/unknown')).toBe(false);
    expect(isOgPreviewablePath('/person/a/b')).toBe(false);
    expect(isOgPreviewablePath('/evidence/a/b')).toBe(false);
    expect(isOgPreviewablePath('/evidence/..')).toBe(false);
    expect(isOgPreviewablePath('//person/arthur-alder')).toBe(false);
    expect(isOgPreviewablePath('/person//arthur-alder')).toBe(false);
    expect(isOgPreviewablePath('/recipes/..')).toBe(false);
    expect(isOgPreviewablePath('/tree/../person/arthur-alder')).toBe(false);
    expect(isOgPreviewablePath(undefined)).toBe(false);
    expect(stripOgQueryParamFromPath('/person/arthur-alder?og=v1.x&tab=bio')).toBe(
      '/person/arthur-alder?tab=bio'
    );
    expect(appendOgPreviewKey('/person/arthur-alder', signedOgKey)).toBe(
      `/person/arthur-alder?og=${signedOgKey}`
    );
    expect(appendOgPreviewKey('/person/arthur-alder', null)).toBe('/person/arthur-alder');

    // 6. Private-archive reading document /evidence/<sourceId>?page=2 mints a signed ?og= preview key
    const readingOgMint = vi.fn(async () => ({ key: signedOgKey, query_param: 'og' as const }));
    clipboardSpy.mockClear();
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/evidence/src_census_1850?page=2']}>
          <ArchiveProvider
            key="private-evidence-reading-og"
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              mintOgPreviewKey: readingOgMint,
            }}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'alex@example.com',
              displayName: 'Alex Garcia',
              role: 'viewer',
            }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
              canManageSite: false,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/evidence/src_census_1850?page=2"
              pageTitle="1850 U.S. Federal Census"
              isLiving={false}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readingOgMint).toHaveBeenCalledWith(
      { path: '/evidence/src_census_1850?page=2' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]')?.click();
      expect(clipboardSpy).toHaveBeenCalledWith(
        `${origin}/evidence/src_census_1850?page=2&og=${signedOgKey}`
      );
      await Promise.resolve();
    });
  });

  it('returns honest account-required copy when private without an invite and preserves living-person redaction', () => {
    const privateArchivePlain = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'archive',
      isPrivate: true,
      includeInvite: false,
      url: 'https://archive.example.com/',
    });
    expect(privateArchivePlain.modalTitle).toBe('Share Alder Family Archive');
    expect(privateArchivePlain.modalTitle).not.toContain('Invite family');
    expect(privateArchivePlain.modalSubtitle).toContain('sign in with an existing family account');
    expect(privateArchivePlain.modalSubtitle).not.toContain('one tap');
    expect(privateArchivePlain.messageText).toContain('sign in with your family account');
    expect(privateArchivePlain.emailBody).toContain('sign in with an existing family account');

    const privatePagePlain = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      pageTitle: 'Sidney Jones',
      isLiving: false,
      isPrivate: true,
      includeInvite: false,
      url: 'https://archive.example.com/person/sidney-jones',
    });
    expect(privatePagePlain.modalTitle).toBe('Share this page');
    expect(privatePagePlain.modalSubject).toBe('Sidney Jones');
    expect(privatePagePlain.modalSubtitle).toContain('sign in with an existing family account');
    expect(privatePagePlain.messageText).toContain('sign in with your family account');
    expect(privatePagePlain.emailBody).toContain('sign in with an existing family account');

    const privateLivingPlain = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      pageTitle: 'Living Relative Name',
      isLiving: true,
      isPrivate: true,
      includeInvite: false,
      url: 'https://archive.example.com/person/living-relative',
    });
    expect(privateLivingPlain.modalTitle).toBe('Share this page');
    expect(privateLivingPlain.modalTitle).not.toContain('Living Relative Name');
    expect(privateLivingPlain.modalSubtitle).not.toContain('Living Relative Name');
    expect(privateLivingPlain.modalSubtitle).toContain('sign in with an existing family account');
    expect(privateLivingPlain.emailSubject).not.toContain('Living Relative Name');
    expect(privateLivingPlain.messageText).not.toContain('Living Relative Name');
    expect(privateLivingPlain.emailBody).not.toContain('Living Relative Name');
  });

  it('displays the Existing members only notice when canCreateInvites is false on a private archive without minting invites or leaking living names', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    const getOrCreatePersonalShareInvite = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/living-relative']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
            }}
            session={{
              authenticated: false,
              principal_kind: 'invite_viewer',
              role: 'viewer',
              inviteLabel: 'Shared by Alex Garcia',
            }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canCreateInvites: false,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              targetPath="/person/living-relative"
              pageTitle="Living Relative Name"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(getOrCreatePersonalShareInvite).not.toHaveBeenCalled();
    const notice = document.body.querySelector('[data-testid="share-account-required-notice"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain('Existing members only');
    expect(notice?.textContent).toContain('sign in with an existing family account');
    expect(document.body.querySelector('[role="radiogroup"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Invite family');
    expect(document.body.textContent).not.toContain('one tap');
    expect(document.body.textContent).not.toContain('Living Relative Name');

    const copyMsgBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Copy Message')
    );
    await act(async () => {
      copyMsgBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Message copied.');
    expect(document.body.textContent).not.toContain('Invite message copied');
  });

  it('preserves window.location.search when targetPath is omitted in page mode and mints ?og= key for filtered routes', async () => {
    const prevPath = `${window.location.pathname}${window.location.search}`;
    window.history.pushState({}, '', '/tree?focus=per_arthur_alder&branch=alder');
    try {
      const signedOgKey = 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      const mintOgPreviewKey = vi.fn(async () => ({ key: signedOgKey, query_param: 'og' as const }));
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/tree?focus=per_arthur_alder&branch=alder']}>
            <ArchiveProvider
              siteConfig={siteConfig}
              initialBundle={privateBundle}
              dataSource={{
                loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
                loadReadings: async () => null,
                mintOgPreviewKey,
              }}
              session={{ authenticated: true, principal_kind: 'user', role: 'viewer' }}
              capabilities={{
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: true,
                hasTalk: true,
                canManageSite: false,
                canCreateInvites: false,
              }}
            >
              <ShareInviteModal open={true} onClose={() => {}} mode="page" pageTitle="Family Tree" />
            </ArchiveProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
      });

      expect(mintOgPreviewKey).toHaveBeenCalledWith(
        { path: '/tree?focus=per_arthur_alder&branch=alder' },
        expect.anything()
      );

      await act(async () => {
        root.unmount();
      });
      container.remove();
    } finally {
      window.history.pushState({}, '', prevPath || '/');
    }
  });

  it('disables QR toggle while preparing, updates QR matrix on access toggle, and renders QR in native share mode', async () => {
    let resolveInvite!: (value: {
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
    }) => void;
    const getOrCreatePersonalShareInvite = vi.fn(
      () =>
        new Promise<{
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
        }>((resolve) => {
          resolveInvite = resolve;
        })
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
            }}
            session={{ authenticated: true, principal_kind: 'user', role: 'editor' }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canCreateInvites: true,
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
    });

    // While invite is preparing, QR toggle must be disabled
    const qrToggle = document.body.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    expect(qrToggle).not.toBeNull();
    expect(qrToggle?.disabled).toBe(true);

    // Resolve invite
    await act(async () => {
      resolveInvite({
        invite: {
          token: 'inv_qr_1',
          label: 'Family invite',
          created_by: 'alex@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2099-01-01T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example.org/invite/inv_qr_1',
        share_url: 'https://archive.example.org/invite/inv_qr_1?next=%2Fperson%2Farthur-alder',
        reused: false,
      });
      await Promise.resolve();
    });

    expect(qrToggle?.disabled).toBe(false);

    // Expand QR disclosure for guest pass invite
    await act(async () => {
      qrToggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    const invitePath = document.body
      .querySelector('svg[role="img"][aria-label="QR code for family invite link"] path')
      ?.getAttribute('d');
    expect(invitePath).toBeTruthy();
    expect(document.body.querySelector('[data-testid="qr-privacy-note"]')?.textContent).toContain(
      'Keep this QR code private'
    );

    // Switch ShareAccessToggle to plain link only (second radio option)
    const radios = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.length).toBe(2);
    await act(async () => {
      radios[1]?.click();
    });

    const plainPath = document.body
      .querySelector('svg[role="img"][aria-label="QR code for archive link"] path')
      ?.getAttribute('d');
    expect(plainPath).toBeTruthy();
    expect(plainPath).not.toBe(invitePath);
    expect(document.body.querySelector('[data-testid="qr-privacy-note"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });

    // Also verify NativeShareActions renders QrCodeDisclosure
    Object.defineProperty(navigator, 'share', {
      value: vi.fn().mockResolvedValue(undefined),
      configurable: true,
    });
    const nativeRoot = createRoot(container);
    await act(async () => {
      nativeRoot.render(
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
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
    });

    const nativeQrToggle = document.body.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    expect(nativeQrToggle).not.toBeNull();
    expect(nativeQrToggle?.disabled).toBe(false);
    await act(async () => {
      nativeQrToggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    expect(document.body.querySelector('svg[role="img"]')).not.toBeNull();

    await act(async () => {
      nativeRoot.unmount();
    });
    container.remove();
  });

  it('supports /podcast OG previews, episode preview strip, timestamp toggling, and fail-closed living gating', async () => {
    expect(isOgPreviewablePath('/podcast')).toBe(true);
    expect(isOgPreviewablePath('/podcast?audio=clara-alder-biography&t=134')).toBe(true);
    expect(isOgPreviewablePath('/person/clara-alder?audio=clara-alder-biography&t=134')).toBe(true);
    expect(isOgPreviewablePath('/kinloom/person/clara-alder', '/kinloom/')).toBe(true);

    const mintOgPreviewKey = vi.fn(async (input: { path: string }) => ({
      key: input.path.includes('t=134') ? 'og_with_ts' : 'og_no_ts',
      query_param: 'og' as const,
      expires_at: '2099-01-01T00:00:00Z',
    }));
    const getOrCreatePersonalShareInvite = vi.fn(async (input?: { next?: string }) => {
      const nextParam = input?.next ? `?next=${encodeURIComponent(input.next)}` : '';
      return {
        invite: {
          token: 'inv_audio_30d',
          label: 'Shared by Editor',
          created_by: 'editor@example.com',
          created_at: '2026-12-01T00:00:00Z',
          expires_at: '2099-01-01T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://alder.example.com/invite/inv_audio_30d',
        share_url: `https://alder.example.com/invite/inv_audio_30d${nextParam}`,
        reused: false,
      };
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/podcast']}>
            <ArchiveProvider
              siteConfig={siteConfig}
              initialBundle={privateBundle}
              session={{
                authenticated: true,
                principal_kind: 'user',
                role: 'editor',
                email: 'editor@example.com',
              }}
              capabilities={{
                canEdit: true,
                canUploadMedia: true,
                hasRevisionHistory: true,
                hasTalk: true,
                canManageSite: false,
              }}
              dataSource={{
                loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
                loadReadings: async () => null,
                getOrCreatePersonalShareInvite,
                mintOgPreviewKey,
              }}
            >
              <ShareInviteModal
                open={true}
                onClose={() => {}}
                mode="page"
                targetPath="/person/clara-alder?audio=clara-alder-biography&t=134"
                pageTitle="Life of Clara Alder"
                isLiving={false}
                audioPreview={{
                  title: 'Life of Clara Alder',
                  subtitle: 'Alder Family Archive Podcast',
                  durationSeconds: 185,
                }}
              />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });

      await act(async () => {
        await Promise.resolve();
      });

      const modal = document.body.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(modal).not.toBeNull();
      expect(modal?.querySelector('[data-testid="share-audio-preview"]')?.textContent).toContain(
        'Life of Clara Alder'
      );
      expect(modal?.querySelector('[data-testid="share-audio-preview"]')?.textContent).toContain('3:05');
      expect(modal?.textContent).toContain('Start at current time (2:14)');
      expect(modal?.textContent).toContain('Includes episode preview card');

      expect(getOrCreatePersonalShareInvite).toHaveBeenCalledTimes(1);
      expect(mintOgPreviewKey).toHaveBeenCalledWith(
        { path: '/person/clara-alder?audio=clara-alder-biography&t=134' },
        expect.anything()
      );

      const linkPreviewWithTs =
        modal?.querySelector<HTMLElement>('.share-link-text')?.getAttribute('title') ?? '';
      expect(linkPreviewWithTs).toContain('inv_audio_30d');
      expect(linkPreviewWithTs).toContain('t%3D134');

      // Uncheck timestamp toggle: removes ?t=134 and re-mints preview key for base episode URL
      const toggle = modal?.querySelector<HTMLInputElement>('[data-testid="share-audio-timestamp-toggle"]');
      expect(toggle?.checked).toBe(true);
      await act(async () => {
        toggle?.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(toggle?.checked).toBe(false);
      expect(mintOgPreviewKey).toHaveBeenLastCalledWith(
        { path: '/person/clara-alder?audio=clara-alder-biography' },
        expect.anything()
      );

      const linkPreviewWithoutTs =
        modal?.querySelector<HTMLElement>('.share-link-text')?.getAttribute('title') ?? '';
      expect(linkPreviewWithoutTs).not.toContain('t%3D134');

      // Switch to Existing members only (plain link) to verify signed ?og= preview key is attached
      const radios = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      await act(async () => {
        radios[1]?.click();
      });
      const directPreviewUrl =
        modal?.querySelector<HTMLElement>('.share-link-text')?.getAttribute('title') ?? '';
      expect(directPreviewUrl).toContain('audio=clara-alder-biography');
      expect(directPreviewUrl).toContain('og=og_no_ts');

      // Living subject fails closed: hides episode preview and skips mintOgPreviewKey
      mintOgPreviewKey.mockClear();
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/person/jordan-alder']}>
            <ArchiveProvider
              siteConfig={siteConfig}
              initialBundle={privateBundle}
              session={{
                authenticated: true,
                principal_kind: 'user',
                role: 'editor',
                email: 'editor@example.com',
              }}
              dataSource={{
                loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
                loadReadings: async () => null,
                getOrCreatePersonalShareInvite,
                mintOgPreviewKey,
              }}
            >
              <ShareInviteModal
                open={true}
                onClose={() => {}}
                mode="page"
                targetPath="/person/jordan-alder?audio=jordan-story&t=45"
                pageTitle="Jordan Alder"
                isLiving={true}
                audioPreview={{
                  title: 'Jordan Alder Story',
                  subtitle: 'Alder Family Archive Podcast',
                  durationSeconds: 90,
                }}
              />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.querySelector('[data-testid="share-audio-preview"]')).toBeNull();
      expect(document.body.textContent).not.toContain('Includes episode preview card');
      expect(mintOgPreviewKey).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('builds kind-matched single-line headings and non-duplicating subtitles across every ShareContentKind', () => {
    const cases: readonly {
      readonly kind: ShareContentKind;
      readonly expectedTitle: string;
      readonly expectedPublicAction: string;
      readonly allowReadingVerb: boolean;
    }[] = [
      {
        kind: 'portrait',
        expectedTitle: 'Share portrait',
        expectedPublicAction: 'view this portrait',
        allowReadingVerb: false,
      },
      {
        kind: 'photo',
        expectedTitle: 'Share photo',
        expectedPublicAction: 'view this photo',
        allowReadingVerb: false,
      },
      {
        kind: 'document',
        expectedTitle: 'Share document',
        expectedPublicAction: 'inspect this document',
        allowReadingVerb: false,
      },
      {
        kind: 'kinship',
        expectedTitle: 'Share kinship connection',
        expectedPublicAction: 'view this relationship path',
        allowReadingVerb: false,
      },
      {
        kind: 'map',
        expectedTitle: 'Share migration map',
        expectedPublicAction: 'explore this map',
        allowReadingVerb: false,
      },
      {
        kind: 'tree',
        expectedTitle: 'Share family tree',
        expectedPublicAction: 'explore this family tree',
        allowReadingVerb: false,
      },
      {
        kind: 'fan',
        expectedTitle: 'Share ancestor fan chart',
        expectedPublicAction: 'explore this ancestor fan chart',
        allowReadingVerb: false,
      },
      {
        kind: 'book',
        expectedTitle: 'Share family book',
        expectedPublicAction: 'read this family book',
        allowReadingVerb: true,
      },
      {
        kind: 'person',
        expectedTitle: 'Share profile',
        expectedPublicAction: 'view this profile',
        allowReadingVerb: false,
      },
      {
        kind: 'place',
        expectedTitle: 'Share place',
        expectedPublicAction: 'explore this place',
        allowReadingVerb: false,
      },
      {
        kind: 'story',
        expectedTitle: 'Share story',
        expectedPublicAction: 'read this story',
        allowReadingVerb: true,
      },
      {
        kind: 'recipe',
        expectedTitle: 'Share recipe',
        expectedPublicAction: 'view this recipe',
        allowReadingVerb: false,
      },
      {
        kind: 'episode',
        expectedTitle: 'Share episode',
        expectedPublicAction: 'listen to this episode',
        allowReadingVerb: false,
      },
      {
        kind: 'podcast',
        expectedTitle: 'Share podcast',
        expectedPublicAction: 'listen to this podcast',
        allowReadingVerb: false,
      },
      {
        kind: 'page',
        expectedTitle: 'Share this page',
        expectedPublicAction: 'view this page',
        allowReadingVerb: false,
      },
    ];

    const longSubject =
      'Portrait of President Abraham Lincoln by Alexander Gardner, Washington, D.C., November 8, 1863 (Library of Congress, LC-DIG-ppmsca-19212)';

    for (const entry of cases) {
      const pub = buildShareCopy({
        archiveTitle: 'Alder Family Archive',
        mode: 'page',
        kind: entry.kind,
        pageTitle: longSubject,
        isPrivate: false,
        includeInvite: false,
        url: 'https://alder.example.com/item',
      });
      expect(pub.modalTitle).toBe(entry.expectedTitle);
      expect(pub.modalSubtitle).toBe(`Send a direct link so family can ${entry.expectedPublicAction}.`);
      expect(pub.modalTitle).not.toContain(longSubject);
      expect(pub.modalSubtitle).not.toContain(longSubject);
      expect(pub.modalSubject).toBe(longSubject);
      if (!entry.allowReadingVerb) {
        expect(pub.modalSubtitle).not.toContain('read');
      }

      const privInvite = buildShareCopy({
        archiveTitle: 'Alder Family Archive',
        mode: 'page',
        kind: entry.kind,
        pageTitle: longSubject,
        isPrivate: true,
        includeInvite: true,
        url: 'https://alder.example.com/invite/inv_1',
      });
      expect(privInvite.modalTitle).toBe(entry.expectedTitle);
      expect(privInvite.modalSubtitle).not.toContain(longSubject);
      expect(privInvite.modalSubtitle).toContain('read-only guest');
      expect(privInvite.modalSubject).toBe(longSubject);

      const privPlain = buildShareCopy({
        archiveTitle: 'Alder Family Archive',
        mode: 'page',
        kind: entry.kind,
        pageTitle: longSubject,
        isPrivate: true,
        includeInvite: false,
        url: 'https://alder.example.com/item',
      });
      expect(privPlain.modalTitle).toBe(entry.expectedTitle);
      expect(privPlain.modalSubtitle).not.toContain(longSubject);
      expect(privPlain.modalSubtitle).toContain('sign in with an existing family account');
      expect(privPlain.modalSubject).toBe(longSubject);

      const living = buildShareCopy({
        archiveTitle: 'Alder Family Archive',
        mode: 'page',
        kind: entry.kind,
        pageTitle: 'Living Relative Name',
        isLiving: true,
        isPrivate: true,
        includeInvite: true,
        url: 'https://alder.example.com/invite/inv_living',
      });
      expect(living.modalTitle).toBe('Share this page');
      expect(living.modalSubject).toBeNull();
      expect(living.modalSubtitle).not.toContain('Living Relative Name');
      expect(living.messageText).not.toContain('Living Relative Name');
      expect(living.emailSubject).not.toContain('Living Relative Name');
    }

    expect(formatKinshipShareSubject('Abraham Lincoln (1744)', 'Abraham Lincoln', 'Grandparent of')).toBe(
      'Abraham Lincoln (1744) & Abraham Lincoln (Grandparent)'
    );
    expect(formatKinshipShareSubject('Elias Alder', 'Clara Mercer', '1st cousins')).toBe(
      'Elias Alder & Clara Mercer (1st cousins)'
    );
    expect(formatKinshipShareSubject('Elias Alder', 'Clara Mercer')).toBe('Elias Alder & Clara Mercer');
  });

  it('renders a long portrait caption once in ShareInviteModal and omits subject for living targets', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const longCaption =
      'Portrait of President Abraham Lincoln by Alexander Gardner, Washington, D.C., November 8, 1863 (Library of Congress, LC-DIG-ppmsca-19212)';

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/arthur-alder?item=med_portrait']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              shareKind="portrait"
              targetPath="/person/arthur-alder?item=med_portrait"
              pageTitle={longCaption}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    const modal = document.body.querySelector('[data-testid="share-invite-modal"]');
    expect(modal?.querySelector('h2')?.textContent).toBe('Share portrait');
    expect(modal?.textContent).toContain('Send a direct link so family can view this portrait.');
    const subjectEl = modal?.querySelector<HTMLElement>('[data-testid="share-modal-subject"]');
    expect(subjectEl?.textContent).toBe(longCaption);
    expect(subjectEl?.getAttribute('title')).toBe(longCaption);
    // Caption must appear only once in modal text (not duplicated across heading and subtitle)
    expect(modal?.textContent?.split(longCaption).length).toBe(2);

    // Living person target omits the subject element completely
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/living-relative']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={publicBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: publicBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              shareKind="person"
              targetPath="/person/living-relative"
              pageTitle="Living Relative Name"
              isLiving={true}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    expect(document.body.querySelector('[data-testid="share-modal-subject"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-invite-modal"] h2')?.textContent).toBe(
      'Share this page'
    );
    expect(document.body.textContent).not.toContain('Living Relative Name');
  });

  it('renders Send by Email composer in NativeShareActions when navigator.share is available (mobile and macOS Safari)', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });

    const sendPersonalShareInviteEmail = vi.fn().mockResolvedValue({
      email_sent: true,
      recipient_email: 'relative@alder.example.com',
      share_url: 'https://alder.example.com/invite/inv_native_1',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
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
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getSession: async () => ({
                session: {
                  authenticated: true,
                  principal_kind: 'user',
                  email: 'editor@alder.example.com',
                  display_name: 'Zhang Wei',
                  role: 'editor',
                },
                capabilities: {
                  canEdit: true,
                  canUploadMedia: true,
                  hasRevisionHistory: true,
                  hasTalk: true,
                  canManageSite: false,
                  canCreateInvites: true,
                  canSendEmail: true,
                },
                authProviders: { magicLink: true, google: false },
              }),
              getOrCreatePersonalShareInvite: async () => ({
                invite: {
                  token: 'inv_native_1',
                  label: 'Shared by Zhang Wei',
                  created_by: 'editor@alder.example.com',
                  created_at: '2026-11-29T00:00:00Z',
                  expires_at: '2099-01-01T00:00:00Z',
                  revoked_at: null,
                  uses: 0,
                  last_used_at: null,
                },
                invite_url: 'https://alder.example.com/invite/inv_native_1',
                share_url: 'https://alder.example.com/invite/inv_native_1?next=%2Fperson%2Farthur-alder',
                reused: false,
              }),
              sendPersonalShareInviteEmail,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              shareKind="person"
              targetPath="/person/arthur-alder"
              pageTitle="Arthur Alder"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Native share button AND Send by Email toggle are both present
    expect(document.body.querySelector('[data-testid="share-native-cta"]')).not.toBeNull();
    const toggleBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="share-send-email-toggle"]'
    );
    expect(toggleBtn).not.toBeNull();
  });

  it('deduplicates private-archive access rules in ShareInviteModal with ShareAccessToggle and share-account-notice', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    // Pure helper checks with hasAccessDetails: true omit redundant subtitle
    const conciseArchiveViewer = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'archive',
      isPrivate: true,
      includeInvite: false,
      hasAccessDetails: true,
      url: 'https://alder.example.com/',
    });
    expect(conciseArchiveViewer.modalSubtitle).toBe('');
    expect(conciseArchiveViewer.objectPhrase).toBe('this archive');

    const conciseEpisodeInvite = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      kind: 'episode',
      pageTitle: 'Life of Arthur Alder',
      isPrivate: true,
      includeInvite: true,
      hasAccessDetails: true,
      url: 'https://alder.example.com/invite/inv_ep?next=%2Fperson%2Farthur-alder',
    });
    expect(conciseEpisodeInvite.modalTitle).toBe('Share episode');
    expect(conciseEpisodeInvite.modalSubtitle).toBe('');
    expect(conciseEpisodeInvite.objectPhrase).toBe('this episode');

    const conciseLivingEpisode = buildShareCopy({
      archiveTitle: 'Alder Family Archive',
      mode: 'page',
      kind: 'episode',
      pageTitle: 'Living Relative Name',
      isLiving: true,
      isPrivate: true,
      includeInvite: true,
      hasAccessDetails: true,
      url: 'https://alder.example.com/invite/inv_ep_living',
    });
    expect(conciseLivingEpisode.modalTitle).toBe('Share this page');
    expect(conciseLivingEpisode.modalSubtitle).toBe('');
    expect(conciseLivingEpisode.objectPhrase).toBe('this page');

    // 1. Private-archive page mode with ShareAccessToggle for an episode
    const getOrCreatePersonalShareInvite = vi.fn().mockResolvedValue({
      invite: {
        token: 'inv_ep_1',
        label: 'Shared by Alex',
        created_by: 'alex@example.com',
        created_at: '2026-11-29T00:00:00Z',
        expires_at: '2099-01-01T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://alder.example.com/invite/inv_ep_1',
      share_url: 'https://alder.example.com/invite/inv_ep_1?next=%2Fperson%2Farthur-alder%3Faudio%3Dlife',
      reused: false,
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
        <MemoryRouter initialEntries={['/person/arthur-alder']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
            }}
            session={{ authenticated: true, principal_kind: 'user', role: 'editor' }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canCreateInvites: true,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              shareKind="episode"
              targetPath="/person/arthur-alder?audio=life"
              pageTitle="Life of Arthur Alder"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const modal = document.body.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
    expect(modal?.querySelector('h2')?.textContent).toBe('Share episode');
    const modalTextGuestPass = modal?.textContent ?? '';
    expect(modalTextGuestPass).toContain(
      'Opens the whole private archive as a read-only guest without an account, and lets relatives sign in to enroll as editors.'
    );
    expect(modalTextGuestPass).toContain(
      'Grants access to the full private archive, including living family records.'
    );

    // Copy Message with guest pass announces "Invite message copied."
    const copyMsgBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Copy Message')
    );
    await act(async () => {
      copyMsgBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Invite message copied.');

    // Switch to Member-Only Link: sign-in rule appears once and references "this episode"
    const memberRadio = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((r) =>
      r.textContent?.includes('Member-Only Link')
    );
    await act(async () => {
      memberRadio?.click();
      await Promise.resolve();
    });
    const modalTextMember = modal?.textContent ?? '';
    expect(modalTextMember).toContain(
      'Direct link to this episode. Recipients must sign in with an enrolled family account.'
    );
    expect(modalTextMember.split('sign in').length - 1).toBe(1);
    expect(modalTextMember).not.toContain('regular page link');

    await act(async () => {
      copyMsgBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Message copied.');

    // 2. Private-archive viewer mode with share-account-notice: sign-in rule appears once
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/podcast']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite,
            }}
            session={{
              authenticated: false,
              principal_kind: 'invite_viewer',
              role: 'viewer',
              inviteLabel: 'Shared by Alex Garcia',
            }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canCreateInvites: false,
            }}
          >
            <ShareInviteModal
              open={true}
              onClose={() => {}}
              mode="page"
              shareKind="podcast"
              targetPath="/podcast"
              pageTitle="Family Podcast"
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const viewerModal = document.body.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
    expect(viewerModal?.querySelector('h2')?.textContent).toBe('Share podcast');
    const viewerText = viewerModal?.textContent ?? '';
    expect(viewerText).not.toContain('Recipients must sign in');
    expect(viewerText.split('sign in with an existing family account').length - 1).toBe(1);
  });

  it('covers buildNarrativeAudioShareUrl, buildPodcastShowcaseUrl, and shareOrCopyLink outcomes', async () => {
    expect(
      buildNarrativeAudioShareUrl({
        track: { narrativeId: 'nar_1', narrativeSlug: 'winter-story', personSlug: 'arthur-alder' },
        currentTimeSeconds: 42.9,
        origin: 'https://alder.example.com',
        pathname: '/',
      })
    ).toBe('https://alder.example.com/person/arthur-alder?audio=winter-story&t=42');
    expect(
      buildNarrativeAudioShareUrl({
        track: { narrativeId: 'nar_2', narrativeSlug: null, personSlug: null },
        currentTimeSeconds: -5,
        origin: '   ',
        pathname: '/stories/winter',
        canonicalPath: '/podcast/winter',
        baseUrl: '/kinloom/',
      })
    ).toBe('https://archive.example.org/kinloom/podcast/winter?audio=nar_2&t=0');
    expect(
      buildNarrativeAudioShareUrl({
        track: { narrativeId: 'nar_3', narrativeSlug: null, personSlug: null },
        currentTimeSeconds: 0,
        origin: 'https://alder.example.com',
        pathname: '',
      })
    ).toBe('https://alder.example.com/?audio=nar_3&t=0');

    expect(buildPodcastShowcaseUrl({ origin: 'https://alder.example.com', baseUrl: '/kinloom/' })).toBe(
      'https://alder.example.com/kinloom/podcast'
    );
    expect(buildPodcastShowcaseUrl({ origin: '  ' })).toBe('https://archive.example.org/podcast');
    expect(
      buildNarrativeAudioTargetPath({
        track: { narrativeId: 'nar_1', narrativeSlug: 'winter-story', personSlug: 'arthur-alder' },
        currentTimeSeconds: 18,
      })
    ).toBe('/person/arthur-alder?audio=winter-story&t=18');
    expect(
      buildNarrativeAudioTargetPath({
        track: { narrativeId: 'nar_2', narrativeSlug: null, personSlug: null },
        currentTimeSeconds: 0,
        canonicalPath: '/podcast/winter?token=secret&og=v1.sig',
      })
    ).toBe('/podcast/winter?audio=nar_2&t=0');
    expect(
      buildNarrativeAudioTargetPath({
        track: { narrativeId: 'nar_3', narrativeSlug: null, personSlug: null },
        currentTimeSeconds: -1,
        pathname: '',
      })
    ).toBe('/?audio=nar_3&t=0');

    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn().mockReturnValue(true),
    });
    expect(canNativeSharePngFiles()).toBe(true);
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: vi.fn(() => {
        throw new Error('unsupported');
      }),
    });
    expect(canNativeSharePngFiles()).toBe(false);
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    expect(canNativeSharePngFiles()).toBe(false);
    expect(await shareOrCopyLink({ title: 'Audio', url: 'https://alder.example.com/podcast' })).toBe(
      'shared'
    );

    const abortErr = new Error('cancelled');
    abortErr.name = 'AbortError';
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn().mockRejectedValue(abortErr),
    });
    expect(await shareOrCopyLink({ title: 'Audio', url: 'https://alder.example.com/podcast' })).toBe(
      'cancelled'
    );

    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    expect(await shareOrCopyLink({ title: 'Audio', url: 'https://alder.example.com/podcast' })).toBe(
      'copied'
    );

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const origExec = document.execCommand;
    document.execCommand = undefined as unknown as typeof document.execCommand;
    try {
      expect(await shareOrCopyLink({ title: 'Audio', url: 'https://alder.example.com/podcast' })).toBe(
        'failed'
      );
    } finally {
      document.execCommand = origExec;
    }

    // Non-expiring invite (expires_at: null) shows fallback window note
    const noExpiryRoot = document.createElement('div');
    document.body.append(noExpiryRoot);
    const root2 = createRoot(noExpiryRoot);
    cleanups.push(() => {
      act(() => root2.unmount());
      noExpiryRoot.remove();
    });
    await act(async () => {
      root2.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={{
              loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
              loadReadings: async () => null,
              getOrCreatePersonalShareInvite: async () => ({
                invite: {
                  token: 'inv_no_exp_1',
                  label: 'Shared by Micah',
                  created_by: 'micah@example.com',
                  created_at: '2026-11-29T00:00:00Z',
                  expires_at: null,
                  revoked_at: null,
                  uses: 0,
                  last_used_at: null,
                },
                invite_url: 'https://alder.example.com/invite/inv_no_exp_1',
                share_url: 'https://alder.example.com/invite/inv_no_exp_1',
                reused: true,
              }),
            }}
            session={{ authenticated: true, principal_kind: 'user', role: 'editor' }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: false,
              canCreateInvites: true,
            }}
          >
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(
      'Stays active for 7 to 30 days and can be reused until an archive administrator revokes it.'
    );
  });

  it('renders inline inside the mount container when portalToBody is false', async () => {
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
            <ShareInviteModal open={true} onClose={() => {}} mode="archive" portalToBody={false} />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="share-invite-modal"]')).not.toBeNull();
  });
});
