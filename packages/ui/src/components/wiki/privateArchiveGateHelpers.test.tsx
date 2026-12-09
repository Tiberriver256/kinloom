import type { ArchiveDataSource, InvitePreviewResponse } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGuestPreviewUrl,
  dismissInviteBannerForGuestPreview,
  formatGuestPassCaption,
  resolveGateLeadCopy,
  resolveInviteRouteContext,
  resolvePrivateGateDestinationCopy,
  useInvitePreview,
} from './privateArchiveGateHelpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(el: React.ReactElement): { rerender: (next: React.ReactElement) => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(el);
  });
  return {
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
  };
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    act(() => {
      root?.unmount();
    });
  }
  document.body.innerHTML = '';
});

function InvitePreviewHarness({
  token,
  ds,
  onState,
}: {
  readonly token: string | null;
  readonly ds: ArchiveDataSource;
  readonly onState: (state: { invitePreview: InvitePreviewResponse | null; inviteLoading: boolean }) => void;
}) {
  const state = useInvitePreview(token, ds);
  onState(state);
  return null;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('privateArchiveGateHelpers', () => {
  it('resolves destination copy across all archive route classes without leaking slugs', () => {
    expect(resolvePrivateGateDestinationCopy('/', 'Mercer Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy('/person/sidney-mercer', 'Mercer Archive')).toBe(
      "Sign in to view this family member's page in Mercer Archive"
    );
    expect(resolvePrivateGateDestinationCopy('/person/sidney-mercer', '   ')).toBe(
      "Sign in to view this family member's page"
    );
    expect(resolvePrivateGateDestinationCopy('/stories/winter-1880', 'Mercer Archive')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/story/winter-1880', 'Mercer Archive')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/stories', 'Mercer Archive')).toBe(
      'Sign in to read family stories'
    );
    expect(resolvePrivateGateDestinationCopy('/changes', 'Mercer Archive')).toBe(
      'Sign in to view Recent Changes'
    );
    expect(resolvePrivateGateDestinationCopy('/changes/42', 'Mercer Archive')).toBe(
      'Sign in to view Recent Changes'
    );
    expect(resolvePrivateGateDestinationCopy('/place/kent-county', 'Mercer Archive')).toBe(
      'Sign in to view this family place'
    );
    expect(resolvePrivateGateDestinationCopy('/places', 'Mercer Archive')).toBe(
      'Sign in to explore family places'
    );
    expect(resolvePrivateGateDestinationCopy('/tree', 'Mercer Archive')).toBe(
      'Sign in to explore the family tree'
    );
    expect(resolvePrivateGateDestinationCopy('/tree/focus', 'Mercer Archive')).toBe(
      'Sign in to explore the family tree'
    );
    expect(resolvePrivateGateDestinationCopy('/time', 'Mercer Archive')).toBe(
      'Sign in to explore the family timeline'
    );
    expect(resolvePrivateGateDestinationCopy('/map', 'Mercer Archive')).toBe(
      'Sign in to explore the family map'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship', 'Mercer Archive')).toBe(
      'Sign in to explore family relationships'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence', 'Mercer Archive')).toBe(
      'Sign in to review family sources and evidence'
    );
    expect(resolvePrivateGateDestinationCopy('/admin', 'Mercer Archive')).toBe(
      'Sign in to open archive administration'
    );
    expect(resolvePrivateGateDestinationCopy('/unknown-route', 'Mercer Archive')).toBeNull();
  });

  it('resolves gate lead copy, guest pass captions, guest preview URLs, and invite route context', () => {
    expect(resolveGateLeadCopy(true, true, true)).toContain('Google or your email');
    expect(resolveGateLeadCopy(true, true, false)).toContain('your Google account below');
    expect(resolveGateLeadCopy(true, false, true)).toContain('one-click sign-in link');
    expect(resolveGateLeadCopy(false, true, true)).toContain(
      'invited family email link or your Google account'
    );
    expect(resolveGateLeadCopy(false, true, false)).toContain('invited Google account');
    expect(resolveGateLeadCopy(false, false, true)).toContain('invited family email address');

    expect(formatGuestPassCaption(false, '2026-12-31T00:00:00Z')).toBe('Temporary guest pass');
    expect(formatGuestPassCaption(true, null)).toBe('Temporary guest pass');
    expect(formatGuestPassCaption(true, '2026-12-31T00:00:00Z')).toContain('Temporary guest pass — expires ');

    const minimalDataSource = {} as ArchiveDataSource;
    expect(buildGuestPreviewUrl(minimalDataSource, 'tok 1', '/')).toBe('/api/auth/invite/tok%201');
    expect(buildGuestPreviewUrl(minimalDataSource, 'tok 1', '/places')).toBe(
      '/api/auth/invite/tok%201?next=%2Fplaces'
    );

    const customDataSource = {
      getInviteGuestPreviewUrl: (token: string, nextPath: string) => `/custom/${token}?to=${nextPath}`,
    } as ArchiveDataSource;
    expect(buildGuestPreviewUrl(customDataSource, 'abc', '/tree')).toBe('/custom/abc?to=/tree');

    expect(resolveInviteRouteContext('tok_123', '/evidence')).toEqual({
      resolvedInviteToken: 'tok_123',
      resolvedNextPath: '/evidence',
    });

    dismissInviteBannerForGuestPreview('Family Reunion');
    dismissInviteBannerForGuestPreview(null);
  });

  it('loads invite preview states for null token, missing previewInvite, success, and error', async () => {
    const baseDs = {} as ArchiveDataSource;
    let latest: { invitePreview: InvitePreviewResponse | null; inviteLoading: boolean } = {
      invitePreview: null,
      inviteLoading: false,
    };
    const onState = (s: { invitePreview: InvitePreviewResponse | null; inviteLoading: boolean }) => {
      latest = s;
    };

    const { rerender } = mount(<InvitePreviewHarness token={null} ds={baseDs} onState={onState} />);
    expect(latest.invitePreview).toBeNull();
    expect(latest.inviteLoading).toBe(false);

    // Missing previewInvite falls back to active
    rerender(<InvitePreviewHarness token="tok_fallback" ds={baseDs} onState={onState} />);
    await flushMicrotasks();
    expect(latest.inviteLoading).toBe(false);
    expect(latest.invitePreview).toEqual({ status: 'active', label: null, expires_at: null });

    // Successful previewInvite
    const activePreview: InvitePreviewResponse = {
      status: 'active',
      label: 'Mercer Reunion',
      expires_at: '2026-12-31T00:00:00Z',
    };
    const okDs = {
      previewInvite: vi.fn().mockResolvedValue(activePreview),
    } as unknown as ArchiveDataSource;
    rerender(<InvitePreviewHarness token="tok_ok" ds={okDs} onState={onState} />);
    await flushMicrotasks();
    expect(latest.invitePreview).toEqual(activePreview);

    // Failing previewInvite falls back to not_found
    const errDs = {
      previewInvite: vi.fn().mockRejectedValue(new Error('network')),
    } as unknown as ArchiveDataSource;
    rerender(<InvitePreviewHarness token="tok_err" ds={errDs} onState={onState} />);
    await flushMicrotasks();
    expect(latest.invitePreview?.status).toBe('not_found');
  });
});
