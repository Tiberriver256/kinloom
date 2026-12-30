/** @vitest-environment jsdom */
import {
  type ArchiveAuthProviders,
  type ArchiveDataSource,
  type InvitePreviewResponse,
  parseKinloomConfig,
} from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { StaticDemoDataSource } from '../../adapters/staticDemoDataSource.js';
import { ArchiveDataProvider } from '../../context/ArchiveDataContext.js';
import { PrivateArchiveGate } from './PrivateArchiveGate.js';
import { SignInModal } from './SignInModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Stories, photographs, and records preserved for the Alder family.',
  },
});

function createSelfHostedDataSource(
  authProviders: ArchiveAuthProviders,
  invitePreview?: InvitePreviewResponse
): ArchiveDataSource {
  return {
    loadArchive: vi.fn(async () => {
      throw new Error('Unauthorized');
    }),
    loadReadings: vi.fn(async () => null),
    getSession: vi.fn(async () => ({
      session: { authenticated: false, principal_kind: 'anonymous' as const },
      capabilities: {
        canEdit: false,
        canUploadMedia: false,
        hasRevisionHistory: false,
        hasTalk: false,
        canManageSite: false,
        canReadArchive: false,
        hasReadings: false,
        hasMediaChecklist: false,
      },
      authProviders,
    })),
    requestMagicLink: vi.fn(async () => ({ sent: true })),
    getGoogleSignInUrl: (nextPath: string) => `/api/auth/google/start?next=${encodeURIComponent(nextPath)}`,
    previewInvite: vi.fn(
      async () => invitePreview ?? { status: 'not_found' as const, label: null, expires_at: null }
    ),
  };
}

async function renderWithProvider(
  element: React.ReactElement,
  dataSource: ArchiveDataSource,
  authProviders: ArchiveAuthProviders
): Promise<{ container: HTMLElement; unmount: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialAuthState={{
          session: { authenticated: false, principal_kind: 'anonymous' },
          capabilities: {
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: false,
            canReadArchive: false,
            hasReadings: false,
            hasMediaChecklist: false,
          },
          authProviders,
        }}
      >
        {element}
      </ArchiveDataProvider>
    );
  });

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('PrivateArchiveGate and SignInModal provider capability gating', () => {
  it('renders Google-only sign-in and invite helper without email form or orphan divider when magicLink is false and google is true', async () => {
    const providers: ArchiveAuthProviders = { google: true, magicLink: false };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate />,
      createSelfHostedDataSource(providers),
      providers
    );

    try {
      expect(container.querySelector('input[type="email"]')).toBeNull();
      expect(container.textContent).not.toContain('Send sign-in link');
      expect(container.querySelector('[class*="wiki-divider-label"]')).toBeNull();
      expect(container.textContent).toContain(
        'Sign in with your invited Google account to open this family archive.'
      );
      expect(container.textContent).toContain('Continue with Google');
      expect(container.textContent).toContain('Have a family invite link?');
    } finally {
      await unmount();
    }
  });

  it('hides email form and shows self-hosted guidance notice when neither magicLink nor google is configured', async () => {
    const providers: ArchiveAuthProviders = { google: false, magicLink: false };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate />,
      createSelfHostedDataSource(providers),
      providers
    );

    try {
      expect(container.querySelector('input[type="email"]')).toBeNull();
      expect(container.textContent).not.toContain('Continue with Google');
      expect(container.textContent).not.toContain('read-only archive preview');
      expect(container.textContent).toContain(
        'This private family archive does not have email or Google sign-in configured yet.'
      );
      expect(container.textContent).toContain(
        'Use a family invite link if you have one, or ask an archive administrator to configure email or Google sign-in.'
      );
      expect(container.textContent).toContain('Have a family invite link?');
    } finally {
      await unmount();
    }
  });

  it('hides secondary sign-in divider on active invite landing when no sign-in providers are configured', async () => {
    const providers: ArchiveAuthProviders = { google: false, magicLink: false };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate inviteToken="invite-tok-123" />,
      createSelfHostedDataSource(providers, {
        status: 'active',
        label: 'Alder Reunion',
        expires_at: '2026-12-31T00:00:00.000Z',
      }),
      providers
    );

    try {
      expect(container.textContent).toContain('Browse as read-only guest');
      expect(container.textContent).not.toContain('Want lasting access?');
      expect(container.querySelector('input[type="email"]')).toBeNull();
    } finally {
      await unmount();
    }
  });

  it('renders Google-only secondary sign-in copy on an active invite when magicLink is disabled', async () => {
    const providers: ArchiveAuthProviders = { google: true, magicLink: false };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate inviteToken="invite-tok-google" inviteNextPath="/stories/harvest-summer" />,
      createSelfHostedDataSource(providers, {
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00.000Z',
        destination: null,
      }),
      providers
    );

    try {
      expect(container.textContent).toContain('View shared page as guest');
      expect(container.textContent).toContain('Want lasting access?');
      expect(container.textContent).toContain(
        'New Google accounts enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
      );
      expect(container.textContent).not.toContain('any email address');
      expect(container.textContent).toContain('Sign in with Google');
      expect(container.querySelector('input[type="email"]')).toBeNull();
      // Without a destination preview, the archive description still renders.
      expect(container.textContent).toContain(SITE_CONFIG.site.description);
    } finally {
      await unmount();
    }
  });

  it('renders email-only secondary sign-in copy on an active invite when Google is disabled', async () => {
    const providers: ArchiveAuthProviders = { google: false, magicLink: true };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate inviteToken="invite-tok-email" inviteNextPath="/stories/harvest-summer" />,
      createSelfHostedDataSource(providers, {
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00.000Z',
        destination: null,
      }),
      providers
    );

    try {
      expect(container.textContent).toContain('View shared page as guest');
      expect(container.textContent).toContain('Want lasting access?');
      expect(container.textContent).toContain(
        'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
      );
      expect(container.textContent).not.toContain('Google');
      expect(container.querySelector('input[type="email"]')).not.toBeNull();
    } finally {
      await unmount();
    }
  });

  it('omits redundant archive description when an active invite renders a rich destination preview card', async () => {
    const providers: ArchiveAuthProviders = { google: true, magicLink: false };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate inviteToken="invite-tok-preview" inviteNextPath="/stories/harvest-summer" />,
      createSelfHostedDataSource(providers, {
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00.000Z',
        destination: {
          kind: 'story',
          title: 'Harvest Summer at Miller Creek, 1924',
          description:
            'Fourteen relatives gathered at the stone farmhouse after the July wheat harvest, documented in Arthur Alder’s field journal.',
          imageUrl: '/og/story/harvest-summer.png?og=v1.sig123',
        },
      }),
      providers
    );

    try {
      expect(container.querySelector('[class*="private-archive-gate-desc"]')).toBeNull();
      expect(container.textContent).not.toContain(SITE_CONFIG.site.description);
      expect(container.textContent).toContain('Harvest Summer at Miller Creek, 1924');
      expect(container.textContent).toContain('Fourteen relatives gathered at the stone farmhouse');
      expect(container.textContent).toContain('View shared page as guest');
      expect(container.textContent).toContain(
        'New Google accounts enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
      );
    } finally {
      await unmount();
    }
  });

  it('renders email form and Google divider when both magicLink and google are enabled', async () => {
    const providers: ArchiveAuthProviders = { google: true, magicLink: true };
    const { container, unmount } = await renderWithProvider(
      <PrivateArchiveGate />,
      createSelfHostedDataSource(providers),
      providers
    );

    try {
      expect(container.querySelector('input[type="email"]')).not.toBeNull();
      expect(container.textContent).toContain('Continue with Google');
      expect(container.textContent).toContain('or');
    } finally {
      await unmount();
    }
  });

  it('renders SignInModal cleanly for Google-only invite, unconfigured self-hosted, and real StaticDemoDataSource preview', async () => {
    const googleOnly: ArchiveAuthProviders = { google: true, magicLink: false };
    const modalGoogle = await renderWithProvider(
      <SignInModal open onClose={() => {}} inviteLabel="Cousin Pass" />,
      createSelfHostedDataSource(googleOnly),
      googleOnly
    );
    try {
      expect(modalGoogle.container.querySelector('input[type="email"]')).toBeNull();
      expect(modalGoogle.container.textContent).toContain('Continue with Google');
      expect(modalGoogle.container.textContent).toContain(
        'Sign in with Google to enroll as an editor (existing members keep their current role).'
      );
      expect(modalGoogle.container.textContent).not.toContain('email or Google');
    } finally {
      await modalGoogle.unmount();
    }

    const noProviders: ArchiveAuthProviders = { google: false, magicLink: false };
    // Real StaticDemoDataSource implements getSession() and must still be classified as read-only preview.
    const staticSource = new StaticDemoDataSource(
      '/',
      vi.fn(async () => new Response('{}', { status: 404 }))
    );
    const modalStatic = await renderWithProvider(
      <SignInModal open onClose={() => {}} />,
      staticSource,
      noProviders
    );
    try {
      expect(modalStatic.container.textContent).toContain('read-only archive preview');
      expect(modalStatic.container.textContent).not.toContain('ask an archive administrator to configure');
    } finally {
      await modalStatic.unmount();
    }

    const modalInviteNoProviders = await renderWithProvider(
      <SignInModal open onClose={() => {}} inviteLabel="Cousin Pass" />,
      createSelfHostedDataSource(noProviders),
      noProviders
    );
    try {
      expect(modalInviteNoProviders.container.textContent).toContain(
        'Ask an archive administrator to configure email or Google sign-in if you need a family editor account.'
      );
    } finally {
      await modalInviteNoProviders.unmount();
    }
  });
});
