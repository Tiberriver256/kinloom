import type { ArchiveDataSource } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildGuestPreviewUrl,
  formatGuestPassCaption,
  resolveGateLeadCopy,
  resolveInviteRouteContext,
  resolvePrivateGateDestinationCopy,
  resolvePrivateGatePresentation,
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
      'Sign in to view Recent Changes'
    );
    expect(resolvePrivateGateDestinationCopy('/changes/rev-1', 'Example Archive')).toBe(
      'Sign in to view Recent Changes'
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
      'Sign in to explore the family timeline'
    );
    expect(resolvePrivateGateDestinationCopy('/time/1890', 'Example Archive')).toBe(
      'Sign in to explore the family timeline'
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
    expect(resolvePrivateGateDestinationCopy('/unknown-route', 'Example Archive')).toBeNull();
  });

  it('resolves gate lead copy for all invite and auth-provider combinations', () => {
    expect(resolveGateLeadCopy(true, true, true)).toContain('Google or your email');
    expect(resolveGateLeadCopy(true, true, false)).toContain('Google account below');
    expect(resolveGateLeadCopy(true, false, true)).toContain('Enter your email below');
    expect(resolveGateLeadCopy(false, true, true)).toContain(
      'invited family email link or your Google account'
    );
    expect(resolveGateLeadCopy(false, true, false)).toContain('invited Google account');
    expect(resolveGateLeadCopy(false, false, true)).toContain('Enter your invited family email address');
  });

  it('formats guest pass captions and builds guest preview URLs with fallback paths', () => {
    expect(formatGuestPassCaption(false, '2026-12-31T00:00:00.000Z')).toBe('Temporary guest pass');
    expect(formatGuestPassCaption(true, null)).toBe('Temporary guest pass');
    expect(formatGuestPassCaption(true, '2026-12-31T00:00:00.000Z')).toContain(
      'Temporary guest pass — expires'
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

    const activePresentation = resolvePrivateGatePresentation({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'active', label: 'Family', expires_at: '2026-12-31T00:00:00.000Z' },
      resolvedNextPath: '/places',
      fallbackNextPath: '/',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: true,
      hasMagicLink: true,
    });
    expect(activePresentation.isActiveInvite).toBe(true);
    expect(activePresentation.isExpiredInvite).toBe(false);
    expect(activePresentation.documentTitle).toBe('Invitation');
    expect(activePresentation.kicker).toBe('Family Invitation');
    expect(activePresentation.headingText).toBe('You’ve been invited to Example Archive');
    expect(activePresentation.headingAriaLabel).toBe('You’ve been invited to Example Archive');

    const expiredPresentation = resolvePrivateGatePresentation({
      resolvedInviteToken: 'tok-123',
      inviteLoading: false,
      invitePreview: { status: 'expired', label: null, expires_at: null },
      resolvedNextPath: undefined,
      fallbackNextPath: '/places',
      siteTitle: 'Example Archive',
      canSignInWithGoogle: false,
      hasMagicLink: true,
    });
    expect(expiredPresentation.isActiveInvite).toBe(false);
    expect(expiredPresentation.isExpiredInvite).toBe(true);
    expect(expiredPresentation.documentTitle).toBe('Sign In');
    expect(expiredPresentation.kicker).toBe('Private Family Archive');
    expect(expiredPresentation.headingText).toBe('Example Archive');
    expect(expiredPresentation.headingAriaLabel).toBeUndefined();
    expect(expiredPresentation.leadCopy).toBe('Sign in to explore family places');
  });
});
