import type { ArchiveDataSource } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildGuestPreviewUrl,
  deriveGateDisplayState,
  extractOgPreviewRequest,
  formatGuestPassCaption,
  resolveDestinationPreviewDisplay,
  resolveFallbackNextPath,
  resolveGateLeadCopy,
  resolveGuestEntryButtonLabel,
  resolveInviteRouteContext,
  resolveInviteSecondarySignInCopy,
  resolvePrivateGateDestinationCopy,
} from './privateArchiveGateHelpers.js';

describe('privateArchiveGateHelpers', () => {
  it('resolves zero-oracle route-class destination copy across all supported archive paths', () => {
    expect(resolvePrivateGateDestinationCopy('/', 'Example Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy(undefined, 'Example Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy('/person/sidney-jones', 'Example Archive')).toBe(
      "Sign in to view this family member's page in Example Archive"
    );
    expect(resolvePrivateGateDestinationCopy('/person/sidney-jones', '   ')).toBe(
      "Sign in to view this family member's page"
    );
    expect(resolvePrivateGateDestinationCopy('/stories/winter-letters', 'Example Archive')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/story/winter-letters', 'Example Archive')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/stories', 'Example Archive')).toBe(
      'Sign in to read family stories'
    );
    expect(resolvePrivateGateDestinationCopy('/changes', 'Example Archive')).toBe(
      'Sign in to view Revision History'
    );
    expect(resolvePrivateGateDestinationCopy('/changes/rev-1', 'Example Archive')).toBe(
      'Sign in to view Revision History'
    );
    expect(resolvePrivateGateDestinationCopy('/place/exeter', 'Example Archive')).toBe(
      'Sign in to view this family place'
    );
    expect(resolvePrivateGateDestinationCopy('/places', 'Example Archive')).toBe(
      'Sign in to explore family places'
    );
    expect(resolvePrivateGateDestinationCopy('/tree', 'Example Archive')).toBe(
      'Sign in to explore the family tree'
    );
    expect(resolvePrivateGateDestinationCopy('/tree/sidney-jones', 'Example Archive')).toBe(
      'Sign in to explore the family tree'
    );
    expect(resolvePrivateGateDestinationCopy('/time', 'Example Archive')).toBe(
      'Sign in to explore the Historical Snapshot'
    );
    expect(resolvePrivateGateDestinationCopy('/time/1890', 'Example Archive')).toBe(
      'Sign in to explore the Historical Snapshot'
    );
    expect(resolvePrivateGateDestinationCopy('/map', 'Example Archive')).toBe(
      'Sign in to explore the family map'
    );
    expect(resolvePrivateGateDestinationCopy('/map/north', 'Example Archive')).toBe(
      'Sign in to explore the family map'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship', 'Example Archive')).toBe(
      'Sign in to explore family relationships'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship/a/b', 'Example Archive')).toBe(
      'Sign in to explore family relationships'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence', 'Example Archive')).toBe(
      'Sign in to review family sources and evidence'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence/src-1', 'Example Archive')).toBe(
      'Sign in to review family sources and evidence'
    );
    expect(resolvePrivateGateDestinationCopy('/admin', 'Example Archive')).toBe(
      'Sign in to open archive administration'
    );
    expect(resolvePrivateGateDestinationCopy('/admin/plugins', 'Example Archive')).toBe(
      'Sign in to open archive administration'
    );
    expect(resolvePrivateGateDestinationCopy('/people', 'Example Archive')).toBe(
      'Sign in to explore family members'
    );
    expect(resolvePrivateGateDestinationCopy('/books', 'Example Archive')).toBe(
      'Sign in to open the family book'
    );
    expect(resolvePrivateGateDestinationCopy('/recipes', 'Example Archive')).toBe(
      'Sign in to explore family recipes'
    );
    expect(resolvePrivateGateDestinationCopy('/recipes/sunday-sourdough', 'Example Archive')).toBe(
      'Sign in to view this family recipe'
    );
    expect(resolvePrivateGateDestinationCopy('/people', 'Example Archive', 'invite')).toBe(
      'A relative shared the family directory with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/books', 'Example Archive', 'invite')).toBe(
      'A relative shared the family book with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/recipes', 'Example Archive', 'invite')).toBe(
      'A relative shared family recipes with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/recipes/sunday-sourdough', 'Example Archive', 'invite')).toBe(
      'A relative shared a family recipe with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/unknown-route', 'Example Archive')).toBeNull();
  });

  it('resolves gate lead copy for all invite and auth-provider combinations', () => {
    expect(resolveGateLeadCopy(true, true, true)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(true, true, false)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(true, false, true)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(false, true, true)).toContain(
      'invited family email link or your Google account'
    );
    expect(resolveGateLeadCopy(false, true, false)).toContain('invited Google account');
    expect(resolveGateLeadCopy(false, false, true)).toContain('Enter your invited family email address');
    expect(resolveGateLeadCopy(false, false, false)).toContain('does not have email or Google sign-in');
  });

  it('resolves secondary invite sign-in copy for all four provider combinations', () => {
    expect(resolveInviteSecondarySignInCopy(true, true)).toBe(
      'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
    );
    expect(resolveInviteSecondarySignInCopy(true, false)).toBe(
      'New Google accounts enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
    );
    expect(resolveInviteSecondarySignInCopy(false, true)).toBe(
      'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
    );
    expect(resolveInviteSecondarySignInCopy(false, false)).toBeNull();
  });

  it('formats guest pass captions and builds guest preview URLs with fallback paths', () => {
    expect(formatGuestPassCaption(false, '2026-12-31T00:00:00.000Z')).toBe(
      'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.'
    );
    expect(formatGuestPassCaption(true, null)).toBe(
      'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.'
    );
    expect(formatGuestPassCaption(true, '2026-12-31T00:00:00.000Z')).toContain(
      'Read-only guest access. This invite link expires'
    );

    const fallbackSource = {} as ArchiveDataSource;
    expect(buildGuestPreviewUrl(fallbackSource, 'tok 1', '/')).toBe('/api/auth/invite/tok%201');
    expect(buildGuestPreviewUrl(fallbackSource, 'tok 1', '/places')).toBe(
      '/api/auth/invite/tok%201?next=%2Fplaces'
    );
    const customSource = {
      getInviteGuestPreviewUrl: (token: string, nextPath: string) => `/custom/${token}?to=${nextPath}`,
    } as ArchiveDataSource;
    expect(buildGuestPreviewUrl(customSource, 'abc', '/map')).toBe('/custom/abc?to=/map');
  });

  it('resolves invite route context and private gate presentation states', () => {
    expect(resolveInviteRouteContext('tok-123', '/places')).toEqual({
      resolvedInviteToken: 'tok-123',
      resolvedNextPath: '/places',
    });
    expect(resolveInviteRouteContext(undefined, undefined)).toEqual({
      resolvedInviteToken: null,
      resolvedNextPath: undefined,
    });

    expect(resolveGuestEntryButtonLabel('/')).toBe('Browse as read-only guest');
    expect(resolveGuestEntryButtonLabel('/places')).toBe('View shared page as guest');

    const activeDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'active', label: 'Family', expires_at: '2026-12-31T00:00:00.000Z' },
      resolvedNextPath: '/places',
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: true,
      hasMagicLink: true,
    });
    expect(activeDisplay.isActiveInvite).toBe(true);
    expect(activeDisplay.inviteNotice).toBeNull();
    expect(activeDisplay.kickerText).toBe('Family Invitation');
    expect(activeDisplay.headingText).toBe('You’ve been invited to Example Archive');
    expect(activeDisplay.headingAriaLabel).toBe('You’ve been invited to Example Archive');
    expect(activeDisplay.guestButtonLabel).toBe('View shared page as guest');
    expect(activeDisplay.leadCopy).toBe('A relative shared family places with you.');
    expect(activeDisplay.secondarySignInCopy).toBe(
      'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
    );

    const expiredDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'expired', label: null, expires_at: null },
      resolvedNextPath: undefined,
      fallbackNextPath: '/places',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: false,
      hasMagicLink: true,
    });
    expect(expiredDisplay.isActiveInvite).toBe(false);
    expect(expiredDisplay.inviteNotice?.feedback.code).toBe('INVITE_EXPIRED');
    expect(expiredDisplay.inviteNotice?.canRetry).toBe(false);
    expect(expiredDisplay.kickerText).toBe('Private Family Archive');
    expect(expiredDisplay.headingText).toBe('Example Archive');
    expect(expiredDisplay.headingAriaLabel).toBeUndefined();
    expect(expiredDisplay.leadCopy).toBe('Sign in to explore family places');
    expect(expiredDisplay.inviterBadgeText).toBeNull();
    expect(expiredDisplay.destinationPreview).toBeNull();
    expect(expiredDisplay.secondarySignInCopy).toBeNull();

    const revokedDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'revoked', label: null, expires_at: null },
      resolvedNextPath: undefined,
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: false,
      hasMagicLink: true,
    });
    expect(revokedDisplay.inviteNotice?.feedback.code).toBe('INVITE_REVOKED');
    expect(revokedDisplay.inviteNotice?.canRetry).toBe(false);

    const notFoundDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'not_found', label: null, expires_at: null },
      resolvedNextPath: undefined,
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: false,
      hasMagicLink: true,
    });
    expect(notFoundDisplay.inviteNotice?.feedback.code).toBe('INVITE_INVALID');
    expect(notFoundDisplay.inviteNotice?.canRetry).toBe(false);

    const errorDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: null,
      invitePreviewError: new Error('offline'),
      resolvedNextPath: undefined,
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: true,
      hasMagicLink: true,
    });
    expect(errorDisplay.isActiveInvite).toBe(false);
    expect(errorDisplay.inviteNotice?.feedback.code).toBe('NETWORK_ERROR');
    expect(errorDisplay.inviteNotice?.feedback.tone).toBe('error');
    expect(errorDisplay.inviteNotice?.canRetry).toBe(true);

    const recipeDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: {
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00.000Z',
        destination: { kind: 'recipe', title: "Grandma's Sunday Sourdough" },
      },
      resolvedNextPath: '/recipes/grandmas-sunday-sourdough',
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: true,
      hasMagicLink: true,
    });
    expect(recipeDisplay.inviterBadgeText).toBe('Shared by Clara Alder');
    expect(recipeDisplay.destinationPreview).toEqual({
      kindLabel: 'Family Recipe',
      title: "Grandma's Sunday Sourdough",
    });
    expect(recipeDisplay.leadCopy).toBe('A relative shared a family recipe with you.');

    const livingDisplay = deriveGateDisplayState({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: {
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00.000Z',
        destination: null,
      },
      resolvedNextPath: '/person/living-relative',
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: true,
      hasMagicLink: true,
    });
    expect(livingDisplay.inviterBadgeText).toBe('Shared by Clara Alder');
    expect(livingDisplay.destinationPreview).toBeNull();
    expect(livingDisplay.leadCopy).toBe("A relative shared a family member's page with you.");
  });

  it('maps optional description and relative /og/ imageUrl in resolveDestinationPreviewDisplay', () => {
    expect(
      resolveDestinationPreviewDisplay(true, {
        status: 'active',
        destination: {
          kind: 'story',
          title: '  Harvest Summer  ',
          description: '  Documented in Arthur Alder’s field journal.  ',
          imageUrl: '  /og/story/harvest-summer.png?og=v1.sig123  ',
        },
      })
    ).toEqual({
      kindLabel: 'Family Story',
      title: 'Harvest Summer',
      description: 'Documented in Arthur Alder’s field journal.',
      imageUrl: '/og/story/harvest-summer.png?og=v1.sig123',
    });

    for (const unsafeImageUrl of [
      'https://cdn.example.com/og/person.png',
      '/og/../api/auth/logout',
      '/og/person/../../secret.png',
      '/og/./person/per_arthur.png',
      '/og/person\\..\\secret.png',
      '/og//cdn.example.com/person.png',
    ]) {
      expect(
        resolveDestinationPreviewDisplay(true, {
          status: 'active',
          destination: {
            kind: 'person',
            title: 'Arthur Alder',
            description: '   ',
            imageUrl: unsafeImageUrl,
          },
        })
      ).toEqual({
        kindLabel: 'Family Member',
        title: 'Arthur Alder',
      });
    }

    expect(
      resolveDestinationPreviewDisplay(false, {
        status: 'expired',
        destination: {
          kind: 'person',
          title: 'Arthur Alder',
          description: 'Should not show',
          imageUrl: '/og/person/per_arthur.png?og=v1.sig123',
        },
      })
    ).toBeNull();

    // Direct ?og= preview displays when !isActiveInvite and ogDestination is supplied
    expect(
      resolveDestinationPreviewDisplay(false, null, {
        kind: 'person',
        title: 'Arthur Alder (1898–1974)',
        description: 'Shipwright in Portland, Oregon.',
        imageUrl: '/og/person/per_arthur.png?og=v1.sig123',
      })
    ).toEqual({
      kindLabel: 'Family Member',
      title: 'Arthur Alder (1898–1974)',
      description: 'Shipwright in Portland, Oregon.',
      imageUrl: '/og/person/per_arthur.png?og=v1.sig123',
    });
  });

  it('extracts clean target path and ?og= key in extractOgPreviewRequest and strips auth errors in resolveFallbackNextPath', () => {
    expect(extractOgPreviewRequest('/person/arthur-alder?og=v1.sig123')).toEqual({
      path: '/person/arthur-alder',
      og: 'v1.sig123',
    });
    expect(extractOgPreviewRequest('/tree?focus=arthur-alder&og=v1.sig123&auth_error=expired')).toEqual({
      path: '/tree?focus=arthur-alder',
      og: 'v1.sig123',
    });
    expect(extractOgPreviewRequest('/person/arthur-alder')).toBeNull();
    expect(extractOgPreviewRequest('/?og=v1.sig123')).toBeNull();
    expect(extractOgPreviewRequest('https://evil.example/person/arthur-alder?og=v1.sig123')).toBeNull();
    expect(extractOgPreviewRequest('/invite/tok_123?og=v1.sig123')).toBeNull();

    expect(resolveFallbackNextPath('/person/arthur-alder?og=v1.sig123&auth_error=expired')).toBe(
      '/person/arthur-alder?og=v1.sig123'
    );
    expect(resolveFallbackNextPath('https://evil.example/person/arthur-alder')).toBe('/');
    expect(resolveFallbackNextPath('//evil.example/person/arthur-alder')).toBe('/');
  });
});
