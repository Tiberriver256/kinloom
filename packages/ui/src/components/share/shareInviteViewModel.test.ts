import { describe, expect, it, vi } from 'vitest';
import {
  buildShareEmailComposerProps,
  deriveShareCardMetadata,
  deriveShareInviteCapabilities,
  deriveShareModalFlags,
  resolveAudioTimestampTarget,
  resolvePreviewCaptionMode,
  resolvePreviewCardMode,
  type ShareEmailComposerState,
} from './shareInviteViewModel.js';
import { buildPlainUrl, readBrowserShareEnvironment } from './shareUrlHelpers.js';

describe('shareInviteViewModel', () => {
  describe('deriveShareInviteCapabilities', () => {
    const baseParams = {
      mode: 'page' as const,
      targetPath: '/person/arthur-alder',
      currentPathWithSearch: '/person/fallback?tab=bio',
      baseUrl: '/',
      isLiving: false,
      buildMode: 'private',
      session: { authenticated: true, principal_kind: 'user', role: 'editor' },
      canCreateInvites: undefined,
      emailConfigured: true,
      hasGetOrCreatePersonalShareInvite: true,
      hasMintOgPreviewKey: true,
      hasSendPersonalShareInviteEmail: true,
    };

    it('enables invite minting, OG preview key, and email for authenticated private editors', () => {
      expect(deriveShareInviteCapabilities(baseParams)).toEqual({
        isPrivate: true,
        effectiveTargetPath: '/person/arthur-alder',
        canMintInvite: true,
        canMintOgPreviewKey: true,
        canSendShareEmail: true,
      });
    });

    it('disables invite minting and OG preview keys on public archives while allowing admin email when configured', () => {
      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          buildMode: 'public',
          session: { authenticated: true, principal_kind: 'user', role: 'admin' },
        })
      ).toEqual({
        isPrivate: false,
        effectiveTargetPath: '/person/arthur-alder',
        canMintInvite: false,
        canMintOgPreviewKey: false,
        canSendShareEmail: true,
      });
    });

    it('falls back to currentPathWithSearch in page mode and clears effectiveTargetPath in archive mode', () => {
      const pageFallback = deriveShareInviteCapabilities({
        ...baseParams,
        targetPath: undefined,
        currentPathWithSearch: '/person/arthur-alder?tab=timeline',
      });
      expect(pageFallback.effectiveTargetPath).toBe('/person/arthur-alder?tab=timeline');
      expect(pageFallback.canMintOgPreviewKey).toBe(true);

      const archiveMode = deriveShareInviteCapabilities({
        ...baseParams,
        mode: 'archive',
      });
      expect(archiveMode.effectiveTargetPath).toBeUndefined();
      expect(archiveMode.canMintOgPreviewKey).toBe(false);
    });

    it('respects explicit canCreateInvites override over session principal_kind', () => {
      const denied = deriveShareInviteCapabilities({
        ...baseParams,
        canCreateInvites: false,
      });
      expect(denied.canMintInvite).toBe(false);

      const granted = deriveShareInviteCapabilities({
        ...baseParams,
        session: { authenticated: true, principal_kind: 'guest', role: 'viewer' },
        canCreateInvites: true,
      });
      expect(granted.canMintInvite).toBe(true);
    });

    it('blocks OG preview key minting for living people and non-previewable routes', () => {
      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          isLiving: true,
        }).canMintOgPreviewKey
      ).toBe(false);

      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          targetPath: '/admin',
        }).canMintOgPreviewKey
      ).toBe(false);
    });

    it('gates direct share email to authenticated admin/editor users when email is configured', () => {
      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          session: { authenticated: true, principal_kind: 'user', role: 'viewer' },
        }).canSendShareEmail
      ).toBe(false);

      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          session: { authenticated: true, principal_kind: 'guest', role: 'editor' },
        }).canSendShareEmail
      ).toBe(false);

      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          emailConfigured: false,
        }).canSendShareEmail
      ).toBe(false);

      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          hasSendPersonalShareInviteEmail: false,
        }).canSendShareEmail
      ).toBe(false);

      expect(
        deriveShareInviteCapabilities({
          ...baseParams,
          session: null,
        })
      ).toMatchObject({
        canMintInvite: false,
        canMintOgPreviewKey: false,
        canSendShareEmail: false,
      });
    });

    it('requires corresponding dataSource capability flags to mint invites or OG keys', () => {
      const result = deriveShareInviteCapabilities({
        ...baseParams,
        hasGetOrCreatePersonalShareInvite: false,
        hasMintOgPreviewKey: false,
      });
      expect(result.canMintInvite).toBe(false);
      expect(result.canMintOgPreviewKey).toBe(false);
    });
  });

  describe('resolveAudioTimestampTarget', () => {
    it('returns disabled toggle and undefined target in archive mode', () => {
      expect(resolveAudioTimestampTarget('archive', '/podcast?audio=ep-1&t=95', true)).toEqual({
        showTimestampToggle: false,
        timestampSeconds: 0,
        toggledTargetPath: undefined,
      });
    });

    it('preserves or strips ?t= based on includeTimestamp when audio timestamp is positive', () => {
      expect(resolveAudioTimestampTarget('page', '/podcast?audio=ep-1&t=95', true)).toEqual({
        showTimestampToggle: true,
        timestampSeconds: 95,
        toggledTargetPath: '/podcast?audio=ep-1&t=95',
      });

      expect(resolveAudioTimestampTarget('page', '/podcast?audio=ep-1&t=95', false)).toEqual({
        showTimestampToggle: true,
        timestampSeconds: 95,
        toggledTargetPath: '/podcast?audio=ep-1',
      });
    });

    it('falls back to currentPathWithSearch when targetPath is omitted', () => {
      expect(
        resolveAudioTimestampTarget('page', undefined, false, '/person/arthur-alder?audio=story-1&t=42')
      ).toEqual({
        showTimestampToggle: true,
        timestampSeconds: 42,
        toggledTargetPath: '/person/arthur-alder?audio=story-1',
      });
    });

    it('hides timestamp toggle when audio param is absent or t is zero', () => {
      expect(resolveAudioTimestampTarget('page', '/person/arthur-alder', false)).toEqual({
        showTimestampToggle: false,
        timestampSeconds: 0,
        toggledTargetPath: '/person/arthur-alder',
      });

      expect(resolveAudioTimestampTarget('page', '/podcast?audio=ep-1&t=0', false)).toEqual({
        showTimestampToggle: false,
        timestampSeconds: 0,
        toggledTargetPath: '/podcast?audio=ep-1&t=0',
      });
    });
  });

  describe('resolvePreviewCardMode', () => {
    it('keeps page mode for public archives and private invites', () => {
      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: false,
          canMintInvite: false,
          plainLinkOnly: false,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('page');

      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: true,
          canMintInvite: true,
          plainLinkOnly: false,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('page');
    });

    it('falls back to archive card on private direct links when OG key is unavailable or failed', () => {
      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: true,
          canMintInvite: true,
          plainLinkOnly: true,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('archive');

      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: true,
          canMintInvite: false,
          plainLinkOnly: false,
          canMintOgPreviewKey: true,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('archive');
    });

    it('retains page mode on private direct links while OG key is pending or minted', () => {
      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: true,
          canMintInvite: false,
          plainLinkOnly: false,
          canMintOgPreviewKey: true,
          ogKeySettled: false,
          ogPreviewKey: null,
        })
      ).toBe('page');

      expect(
        resolvePreviewCardMode({
          mode: 'page',
          isPrivate: true,
          canMintInvite: false,
          plainLinkOnly: false,
          canMintOgPreviewKey: true,
          ogKeySettled: true,
          ogPreviewKey: 'v1.signed-key',
        })
      ).toBe('page');
    });
  });

  describe('resolvePreviewCaptionMode', () => {
    it('prioritizes living over private-invite and private-generic', () => {
      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: true,
          isPrivate: true,
          includeInvite: true,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('living');
    });

    it('returns private-invite for private archive links with an active invite', () => {
      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: false,
          isPrivate: true,
          includeInvite: true,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('private-invite');
    });

    it('returns private-generic for private page direct links without a minted OG preview key', () => {
      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: false,
          isPrivate: true,
          includeInvite: false,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('private-generic');

      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: false,
          isPrivate: true,
          includeInvite: false,
          canMintOgPreviewKey: true,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('private-generic');
    });

    it('returns default for private page direct links with a minted OG key, archive mode, or public archives', () => {
      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: false,
          isPrivate: true,
          includeInvite: false,
          canMintOgPreviewKey: true,
          ogKeySettled: true,
          ogPreviewKey: 'v1.signed-key',
        })
      ).toBe('default');

      expect(
        resolvePreviewCaptionMode({
          mode: 'archive',
          isLiving: false,
          isPrivate: true,
          includeInvite: false,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('default');

      expect(
        resolvePreviewCaptionMode({
          mode: 'page',
          isLiving: false,
          isPrivate: false,
          includeInvite: false,
          canMintOgPreviewKey: false,
          ogKeySettled: true,
          ogPreviewKey: null,
        })
      ).toBe('default');
    });
  });

  describe('deriveShareCardMetadata', () => {
    const baseMeta = {
      mode: 'page' as const,
      targetPath: '/person/arthur-alder',
      baseUrl: '/',
      dynamicOg: true,
      prerenderedStaticOg: false,
      pageTitle: 'Arthur Alder',
      archiveTitle: 'Alder Family Archive',
      isLiving: false,
      isPrivate: false,
      canMintInvite: false,
      plainLinkOnly: false,
      canMintOgPreviewKey: false,
      ogKeySettled: true,
      ogPreviewKey: null,
    };

    it('derives page OG card metadata and default copy feedback on public archives', () => {
      expect(deriveShareCardMetadata(baseMeta)).toEqual({
        ogImagePath: '/og/person/arthur-alder.png',
        showEpisodePreviewCardHint: false,
        downloadFilename: 'arthur-alder-card.png',
        altText: 'Archival link preview card for Arthur Alder',
        captionMode: 'default',
        copyMessageFeedback: 'Message copied.',
      });
    });

    it('supports prerendered static OG when dynamicOg is disabled and returns null when neither is enabled', () => {
      expect(
        deriveShareCardMetadata({
          ...baseMeta,
          dynamicOg: false,
          prerenderedStaticOg: true,
        }).ogImagePath
      ).toBe('/og/person/arthur-alder.png');

      expect(
        deriveShareCardMetadata({
          ...baseMeta,
          dynamicOg: false,
          prerenderedStaticOg: false,
        }).ogImagePath
      ).toBeNull();
    });

    it('redacts living person details and hides episode preview hint', () => {
      expect(
        deriveShareCardMetadata({
          ...baseMeta,
          targetPath: '/person/sidney-jones?audio=ep-1',
          pageTitle: 'Sidney Jones',
          isLiving: true,
          canMintOgPreviewKey: true,
        })
      ).toEqual({
        ogImagePath: '/og/site.png',
        showEpisodePreviewCardHint: false,
        downloadFilename: 'alder-family-archive-card.png',
        altText: 'Archive link preview card for Alder Family Archive (living family details hidden)',
        captionMode: 'living',
        copyMessageFeedback: 'Message copied.',
      });
    });

    it('shows episode preview hint for audio episode routes or when OG preview key minting is enabled', () => {
      expect(
        deriveShareCardMetadata({
          ...baseMeta,
          targetPath: '/podcast?audio=ep-1',
          pageTitle: 'Episode 1',
        }).showEpisodePreviewCardHint
      ).toBe(true);

      const privateInvite = deriveShareCardMetadata({
        ...baseMeta,
        isPrivate: true,
        canMintInvite: true,
        canMintOgPreviewKey: true,
      });
      expect(privateInvite.showEpisodePreviewCardHint).toBe(true);
      expect(privateInvite.captionMode).toBe('private-invite');
      expect(privateInvite.copyMessageFeedback).toBe('Invite message copied.');
    });

    it('falls back to archive OG card metadata on private direct links without an OG key', () => {
      const result = deriveShareCardMetadata({
        ...baseMeta,
        isPrivate: true,
        canMintInvite: true,
        plainLinkOnly: true,
        canMintOgPreviewKey: false,
      });
      expect(result.ogImagePath).toBe('/og/site.png');
      expect(result.downloadFilename).toBe('alder-family-archive-card.png');
      expect(result.captionMode).toBe('private-generic');
      expect(result.copyMessageFeedback).toBe('Message copied.');
    });
  });

  describe('deriveShareModalFlags', () => {
    const baseFlags = {
      isPrivate: true,
      isLiving: false,
      mode: 'page' as const,
      targetPath: '/person/arthur-alder',
      baseUrl: '/',
      canMintInvite: true,
      canMintOgPreviewKey: false,
      plainLinkOnly: false,
      inviteShareUrl: 'https://archive.example.com/invite/tok-123?next=%2Fperson%2Farthur-alder',
      loadingInvite: false,
      inviteError: null,
      ogPreviewKey: null,
      ogKeySettled: true,
      viewportWidth: 1024,
      nativeShareAvailable: false,
      isCoarsePointerMobile: false,
      location: { origin: 'https://archive.example.com', pathname: '/person/arthur-alder' },
    };

    it('computes ready private invite flags with privacy cue and access toggle', () => {
      const flags = deriveShareModalFlags(baseFlags);
      expect(flags).toMatchObject({
        includeInvite: true,
        effectiveUrl: 'https://archive.example.com/invite/tok-123?next=%2Fperson%2Farthur-alder',
        nativeShareAvailable: false,
        showSmsFallback: false,
        linkReady: true,
        isPreparing: false,
        hasInviteError: false,
        showPrivacyCue: true,
        showAccountRequiredNotice: false,
        showAccessToggle: true,
      });
      expect(flags.linkPreviewText.length).toBeLessThanOrEqual(44);
    });

    it('uses tighter 32-char URL truncation on narrow viewports (<480px) and enables SMS fallback on coarse mobile without native share', () => {
      const narrow = deriveShareModalFlags({
        ...baseFlags,
        viewportWidth: 360,
        nativeShareAvailable: false,
        isCoarsePointerMobile: true,
      });
      expect(narrow.linkPreviewText.length).toBeLessThanOrEqual(32);
      expect(narrow.showSmsFallback).toBe(true);

      const withNativeShare = deriveShareModalFlags({
        ...baseFlags,
        viewportWidth: 360,
        nativeShareAvailable: true,
        isCoarsePointerMobile: true,
      });
      expect(withNativeShare.showSmsFallback).toBe(false);
    });

    it('marks invite as preparing while loading or awaiting invite URL without error', () => {
      const loading = deriveShareModalFlags({
        ...baseFlags,
        inviteShareUrl: null,
        loadingInvite: true,
      });
      expect(loading.isPreparing).toBe(true);
      expect(loading.linkReady).toBe(false);
      expect(loading.linkPreviewText).toBe('Preparing link…');

      const errored = deriveShareModalFlags({
        ...baseFlags,
        inviteShareUrl: null,
        loadingInvite: false,
        inviteError: 'Rate limited',
      });
      expect(errored.isPreparing).toBe(false);
      expect(errored.linkReady).toBe(false);
      expect(errored.hasInviteError).toBe(true);
    });

    it('appends ogPreviewKey on direct links and waits for ogKeySettled when minting OG key', () => {
      const pendingDirect = deriveShareModalFlags({
        ...baseFlags,
        plainLinkOnly: true,
        canMintOgPreviewKey: true,
        ogKeySettled: false,
        ogPreviewKey: null,
      });
      expect(pendingDirect.includeInvite).toBe(false);
      expect(pendingDirect.isPreparing).toBe(true);
      expect(pendingDirect.linkReady).toBe(false);
      expect(pendingDirect.linkPreviewText).toBe('Preparing link…');

      const settledDirect = deriveShareModalFlags({
        ...baseFlags,
        plainLinkOnly: true,
        canMintOgPreviewKey: true,
        ogKeySettled: true,
        ogPreviewKey: 'v1.preview-key',
      });
      expect(settledDirect.isPreparing).toBe(false);
      expect(settledDirect.linkReady).toBe(true);
      expect(settledDirect.effectiveUrl).toBe(
        'https://archive.example.com/person/arthur-alder?og=v1.preview-key'
      );
    });

    it('shows account-required notice when private archive user cannot mint invites and handles archive mode without location', () => {
      const viewerFlags = deriveShareModalFlags({
        ...baseFlags,
        mode: 'archive',
        baseUrl: '/kinloom/',
        canMintInvite: false,
        inviteShareUrl: null,
        location: null,
      });
      expect(viewerFlags.includeInvite).toBe(false);
      expect(viewerFlags.showAccountRequiredNotice).toBe(true);
      expect(viewerFlags.showPrivacyCue).toBe(false);
      expect(viewerFlags.showAccessToggle).toBe(false);
      expect(viewerFlags.effectiveUrl).toBe('/kinloom/');
    });
  });

  describe('buildShareEmailComposerProps', () => {
    function makeState(overrides?: Partial<ShareEmailComposerState>): ShareEmailComposerState {
      return {
        emailComposerOpen: true,
        emailRecipient: 'alex@example.com',
        emailPersonalNote: 'Check out this profile.',
        isSendingEmail: false,
        emailNotice: { tone: 'success', message: 'Sent.' },
        toggleEmailComposer: vi.fn(),
        setEmailRecipient: vi.fn(),
        setEmailPersonalNote: vi.fn(),
        handleSendShareEmail: vi.fn(),
        ...overrides,
      };
    }

    it('returns undefined when canSendShareEmail is false', () => {
      const result = buildShareEmailComposerProps({
        canSendShareEmail: false,
        state: makeState(),
        linkReady: true,
        isPreparing: false,
        includeInvite: true,
        nativeShareAvailable: false,
        pageTitle: 'Arthur Alder',
        isLiving: false,
      });
      expect(result).toBeUndefined();
    });

    it('maps state fields, computes disabled flag, and forwards submit context', () => {
      const state = makeState();
      const props = buildShareEmailComposerProps({
        canSendShareEmail: true,
        state,
        linkReady: true,
        isPreparing: false,
        includeInvite: true,
        nativeShareAvailable: true,
        pageTitle: 'Arthur Alder',
        isLiving: false,
      });
      expect(props).toBeDefined();
      expect(props?.open).toBe(true);
      expect(props?.includeInvite).toBe(true);
      expect(props?.recipientEmail).toBe('alex@example.com');
      expect(props?.personalNote).toBe('Check out this profile.');
      expect(props?.isSending).toBe(false);
      expect(props?.disabled).toBe(false);
      expect(props?.notice).toEqual({ tone: 'success', message: 'Sent.' });
      expect(props?.onToggle).toBe(state.toggleEmailComposer);
      expect(props?.onRecipientEmailChange).toBe(state.setEmailRecipient);
      expect(props?.onPersonalNoteChange).toBe(state.setEmailPersonalNote);

      props?.onSubmit();
      expect(state.handleSendShareEmail).toHaveBeenCalledWith({
        includeInvite: true,
        nativeShareAvailable: true,
        pageTitle: 'Arthur Alder',
        isLiving: false,
      });
    });

    it('disables submission when link is not ready or still preparing', () => {
      const notReady = buildShareEmailComposerProps({
        canSendShareEmail: true,
        state: makeState(),
        linkReady: false,
        isPreparing: false,
        includeInvite: false,
        nativeShareAvailable: false,
        isLiving: false,
      });
      expect(notReady?.disabled).toBe(true);

      const preparing = buildShareEmailComposerProps({
        canSendShareEmail: true,
        state: makeState(),
        linkReady: true,
        isPreparing: true,
        includeInvite: false,
        nativeShareAvailable: false,
        isLiving: false,
      });
      expect(preparing?.disabled).toBe(true);
    });
  });

  describe('readBrowserShareEnvironment and buildPlainUrl SSR fallbacks', () => {
    it('returns empty SSR environment when window is undefined and reads fields when provided', () => {
      expect(readBrowserShareEnvironment()).toEqual({
        location: null,
        pathWithSearch: undefined,
        viewportWidth: undefined,
      });

      const fakeWindow = {
        location: { origin: 'https://archive.example.com', pathname: '/person/ada', search: '?tab=bio' },
        innerWidth: 1024,
      } as unknown as Pick<Window, 'location' | 'innerWidth'>;
      expect(readBrowserShareEnvironment(fakeWindow)).toEqual({
        location: { origin: 'https://archive.example.com', pathname: '/person/ada' },
        pathWithSearch: '/person/ada?tab=bio',
        viewportWidth: 1024,
      });
    });

    it('falls back cleanly in buildPlainUrl when window is absent and targetPath omits a leading slash', () => {
      expect(buildPlainUrl('/person/ada', '/family/')).toBe('/family/person/ada');
      expect(buildPlainUrl('relative-path', '/family/')).toBe('/family/');
    });
  });
});
