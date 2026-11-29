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
  buildMailtoUrl,
  buildShareCopy,
  buildSmsUrl,
  copyToClipboard,
  isCoarsePointerMobile,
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

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('shareHelpers & ShareInviteModal (#129)', () => {
  it('redacts living-person names in share copy, handles archive/public modes, and encodes mailto/sms safely', () => {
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

    // Tier 1: navigator.clipboard.writeText succeeds
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    expect(await copyToClipboard('https://stout.family')).toBe(true);

    // Tier 2: clipboard rejects -> execCommand fallback
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const origExec = document.execCommand;
    document.execCommand = vi.fn().mockReturnValue(true);
    expect(await copyToClipboard('https://stout.family')).toBe(true);

    // Tier 3: both unavailable -> returns false
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = undefined as unknown as typeof document.execCommand;
    expect(await copyToClipboard('https://stout.family')).toBe(false);
    document.execCommand = origExec;
  });

  it('pre-mints personal invite on open, triggers navigator.share synchronously, handles living cue, and toggles plain link', async () => {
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

    // Toggle "They already have an account" -> shares plain URL without invite token
    const checkbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    act(() => {
      checkbox?.click();
    });
    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: expect.stringMatching(/\/person\/arthur-stout$/),
      })
    );

    // Escape closes modal
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders desktop fallback controls, handles invite error retry and manual copy fallback, and 1-tap public SharePageButton', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const origExec = document.execCommand;
    document.execCommand = undefined as unknown as typeof document.execCommand;

    let failFirst = true;
    const getOrCreatePersonalShareInvite = vi.fn(async () => {
      if (failFirst) {
        failFirst = false;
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

    expect(document.body.textContent).toContain('Network offline');
    const retryBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Try Again')
    );
    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });

    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('input[aria-label="Shareable link"]')).not.toBeNull();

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

    // Also cover Copy Message & backdrop dismiss in desktop mode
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
    expect(document.body.textContent).toContain('Invite message copied');

    const backdropDismiss = document.body.querySelector<HTMLButtonElement>('button[tabindex="-1"]');
    act(() => {
      backdropDismiss?.click();
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('handles native share NotAllowedError fallback to clipboard and iOS sms separator', async () => {
    const origUa = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    expect(buildSmsUrl('Hi Dave')).toBe('sms:&body=Hi%20Dave');
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUa });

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

    // Coarse-pointer mobile without navigator.share renders Send by Text (sms:) fallback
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

    // InvitesSection native Share button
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

    // SharePageButton on public mobile when navigator.share rejects -> opens ShareInviteModal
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
    // Click native CTA when both share & clipboard fail -> reveals manual copy input
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="share-native-cta"]')?.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('input[aria-label="Shareable link"]')).not.toBeNull();
  });
});
