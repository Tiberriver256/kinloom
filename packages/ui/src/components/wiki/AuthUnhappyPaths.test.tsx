/** @vitest-environment jsdom */
import type { ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, HttpWikiDataSource } from '../../adapters/httpWikiDataSource.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { KinloomApp } from '../../KinloomApp.js';
import { ShareAccessToggle } from '../share/ShareAccessToggle.js';
import { AuthEmailRequestForm, AuthInviteHelperPanel } from './AuthSignInForms.js';
import { AuthStatusBanner, getInviteStripDismissKey } from './AuthStatusBanner.js';
import {
  type AuthErrorCode,
  formatInviteExpiryDate,
  parseInviteInput,
  parseInviteRoutePath,
  resolveAuthFeedback,
  resolveClientAuthError,
  sanitizeUiNextPath,
  stripAuthErrorParams,
  validateEmailInput,
} from './authErrorCopy.js';
import { PrivateArchiveGate } from './PrivateArchiveGate.js';
import {
  buildGuestPreviewUrl,
  formatGuestPassCaption,
  resolveGateLeadCopy,
  resolveGuestEntryButtonLabel,
  resolvePrivateGateDestinationCopy,
} from './privateArchiveGateHelpers.js';
import { SignInModal } from './SignInModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    description: 'Stories, photographs, and records preserved for the Alder family.',
    gedcomSourceName: 'ALDER_AUTH_TEST',
  },
});

const { bundle: testBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const activeUnmounts = new Set<() => void>();

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for auth UI condition.`);
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

function renderIntoDom(element: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  let unmounted = false;
  const unmount = (): void => {
    if (unmounted) {
      return;
    }
    unmounted = true;
    activeUnmounts.delete(unmount);
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  activeUnmounts.add(unmount);
  return { container, unmount };
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeAuthDataSource(options: {
  google?: boolean;
  includeGoogleSignInUrl?: boolean;
  magicLink?: boolean;
  onRequestMagicLink?: (email: string) => Promise<{ sent: boolean }>;
}): ArchiveDataSource {
  const includeGoogleUrl = options.includeGoogleSignInUrl ?? options.google !== false;
  return {
    loadArchive: async () => ({ bundle: testBundle, etag: null, notModified: false }),
    loadReadings: async () => null,
    requestMagicLink: options.onRequestMagicLink ?? (async () => ({ sent: true })),
    ...(includeGoogleUrl
      ? {
          getGoogleSignInUrl: (nextPath?: string, opts?: { selectAccount?: boolean }) => {
            const params = new URLSearchParams();
            if (nextPath) {
              params.set('next', nextPath);
            }
            if (opts?.selectAccount) {
              params.set('select_account', '1');
            }
            const qs = params.toString();
            return `/api/auth/google/start${qs ? `?${qs}` : ''}`;
          },
        }
      : {}),
    getSession: async () => ({
      session: { authenticated: false, principal_kind: 'anonymous' },
      capabilities: {
        canEdit: false,
        canUploadMedia: false,
        hasRevisionHistory: false,
        hasTalk: false,
        canManageSite: false,
      },
      authProviders: {
        google: options.google ?? true,
        magicLink: options.magicLink ?? true,
      },
    }),
  };
}

afterEach(() => {
  for (const unmount of [...activeUnmounts]) {
    unmount();
  }
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
});

describe('authErrorCopy pure helpers', () => {
  it('maps every canonical error code to warm human copy without raw error codes', () => {
    const allCodes: AuthErrorCode[] = [
      'INVITE_REQUIRED',
      'GOOGLE_CANCELLED',
      'GOOGLE_AUTH_FAILED',
      'INVALID_OAUTH_STATE',
      'AUTH_PROVIDER_UNCONFIGURED',
      'MAGIC_LINK_EXPIRED',
      'MAGIC_LINK_USED',
      'MAGIC_LINK_INVALID',
      'TOKEN_INVALID_OR_EXPIRED',
      'INVITE_EXPIRED',
      'INVITE_REVOKED',
      'INVITE_INVALID',
      'INVITE_INVALID_OR_REVOKED',
      'RATE_LIMITED',
      'EMAIL_SENDER_UNCONFIGURED',
      'EMAIL_RECIPIENT_NOT_ALLOWED',
      'EMAIL_DELIVERY_FAILED',
      'VALIDATION_ERROR',
      'CSRF_ORIGIN_MISMATCH',
      'NETWORK_ERROR',
      'AUTH_ERROR',
    ];

    for (const code of allCodes) {
      const fb = resolveAuthFeedback({ code, provider: 'google', hasGoogleProvider: true });
      expect(fb.title.length).toBeGreaterThan(5);
      expect(fb.detail.length).toBeGreaterThan(10);
      expect(fb.title).not.toContain(code);
      expect(fb.detail).not.toContain(code);
      if (fb.hint) {
        expect(fb.hint).not.toContain(code);
      }
    }

    const cancelled = resolveAuthFeedback({
      code: 'GOOGLE_CANCELLED',
      provider: 'google',
      hasGoogleProvider: true,
    });
    expect(cancelled.tone).toBe('info');
    expect(cancelled.title).toBe('Google sign-in was canceled');

    const googleInviteReq = resolveAuthFeedback({
      code: 'INVITE_REQUIRED',
      provider: 'google',
      hasGoogleProvider: true,
    });
    expect(googleInviteReq.title).toBe('That Google account isn’t on the family list yet');
    expect(googleInviteReq.showSwitchGoogleAccount).toBe(true);
    expect(googleInviteReq.showInvitePaste).toBe(true);

    const magicInviteReq = resolveAuthFeedback({
      code: 'INVITE_REQUIRED',
      provider: 'magic_link',
      hasGoogleProvider: true,
    });
    expect(magicInviteReq.title).toBe('That email isn’t on the family list yet');
    expect(magicInviteReq.showSwitchGoogleAccount).toBe(false);
    expect(magicInviteReq.showInvitePaste).toBe(true);
    expect(magicInviteReq.focusEmailInput).toBe(true);
  });

  it('parses full invite URLs, API invite URLs, relative paths, and raw tokens while rejecting invalid inputs', () => {
    expect(parseInviteInput('https://alder.example.test/invite/inv_abc123XYZ')).toEqual({
      ok: true,
      token: 'inv_abc123XYZ',
      path: '/invite/inv_abc123XYZ',
    });
    expect(parseInviteInput('http://localhost:8787/api/auth/invite/inv_token_99?utm_source=sms#top')).toEqual(
      {
        ok: true,
        token: 'inv_token_99',
        path: '/invite/inv_token_99',
      }
    );
    expect(parseInviteInput('/invite/family_2026_link')).toEqual({
      ok: true,
      token: 'family_2026_link',
      path: '/invite/family_2026_link',
    });
    expect(parseInviteInput('  rawInviteToken_42  ')).toEqual({
      ok: true,
      token: 'rawInviteToken_42',
      path: '/invite/rawInviteToken_42',
    });

    expect(parseInviteInput('   ').ok).toBe(false);
    expect(parseInviteInput('https://example.org/people/arthur').ok).toBe(false);
    expect(parseInviteInput('https://example.org/invite/').ok).toBe(false);
    expect(parseInviteInput('https://example.org/invite/%E0%A4%A').ok).toBe(false);
    expect(parseInviteInput('https://example.org/invite/ab').ok).toBe(false);
    expect(parseInviteInput('http://[::1').ok).toBe(false);
    const badCode = parseInviteInput('hello world not a token');
    expect(badCode.ok).toBe(false);
    if (!badCode.ok) {
      expect(badCode.message).toContain('doesn’t look like');
    }
    expect(parseInviteInput('abc').ok).toBe(false);
  });

  it('strips only auth_error and auth_provider while preserving other params and hash, and classifies offline client errors', () => {
    expect(
      stripAuthErrorParams(
        '/person/arthur',
        '?tab=life&auth_error=INVITE_REQUIRED&auth_provider=google',
        '#notes'
      )
    ).toBe('/person/arthur?tab=life#notes');
    expect(stripAuthErrorParams('relative-no-slash', '?auth_error=GOOGLE_CANCELLED')).toBe('/');
    expect(stripAuthErrorParams('/', '?auth_error=GOOGLE_CANCELLED&auth_provider=google')).toBe('/');

    expect(resolveClientAuthError(new Error('Network load failed'), 'magic_link', true).code).toBe(
      'NETWORK_ERROR'
    );
    expect(resolveClientAuthError(new Error('Unexpected server error'), 'magic_link', true).code).toBe(
      'AUTH_ERROR'
    );
  });

  it('validates email inputs cleanly', () => {
    expect(validateEmailInput('')).toBe('Please enter your email address.');
    expect(validateEmailInput('not-an-email')).toContain('relative@example.com');
    expect(validateEmailInput('cousin@example.test')).toBeNull();
  });

  it('builds Google sign-in URLs with select_account=1 when requested', () => {
    const ds = new HttpWikiDataSource({ apiBaseUrl: '' });
    expect(ds.getGoogleSignInUrl('/tree')).toBe('/api/auth/google/start?next=%2Ftree');
    expect(ds.getGoogleSignInUrl('/tree', { selectAccount: true })).toBe(
      '/api/auth/google/start?next=%2Ftree&select_account=1'
    );
  });
});

const OgGateHarness: React.FC<{
  dataSource: ArchiveDataSource;
  onRegisterNavigate: (fn: (nextPath: string) => void) => void;
}> = ({ dataSource, onRegisterNavigate }) => {
  const [currentPath, setCurrentPath] = useState('/person/arthur-alder?og=v1.validkey123');
  useEffect(() => {
    onRegisterNavigate(setCurrentPath);
  }, [onRegisterNavigate]);
  return (
    <ArchiveProvider siteConfig={siteConfig} dataSource={dataSource} initialBundle={null}>
      <PrivateArchiveGate locationPath={currentPath} />
    </ArchiveProvider>
  );
};

describe('PrivateArchiveGate, SignInModal, and AuthStatusBanner unhappy-path recovery flows', () => {
  it('consumes INVITE_REQUIRED from URL, cleans address bar, offers select_account Google switch, and auto-trims pasted invite link', async () => {
    window.history.replaceState(
      null,
      '',
      '/person/arthur?tab=bio&auth_error=INVITE_REQUIRED&auth_provider=google#story'
    );
    const navigatedPaths: string[] = [];

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        dataSource={makeAuthDataSource({ google: true, magicLink: true })}
        initialBundle={testBundle}
      >
        <PrivateArchiveGate
          onNavigateToInvite={(path) => {
            navigatedPaths.push(path);
          }}
        />
      </ArchiveProvider>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(document.title).toBe('Sign In — Alder Family Archive');

    expect(window.location.pathname).toBe('/person/arthur');
    expect(window.location.search).toBe('?tab=bio');
    expect(window.location.hash).toBe('#story');

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('That Google account isn’t on the family list yet');
    expect(alert?.textContent).not.toContain('INVITE_REQUIRED');

    const switchLink = [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Try a different Google account')
    );
    expect(switchLink?.getAttribute('href')).toBe(
      '/api/auth/google/start?next=%2Fperson%2Farthur%3Ftab%3Dbio&select_account=1'
    );

    const inviteInput = container.querySelector<HTMLInputElement>('input[name="invite"]');
    expect(inviteInput).not.toBeNull();
    expect(inviteInput?.getAttribute('placeholder')).toContain('https://…/invite/');
    const inviteForm = inviteInput!.closest('form')!;

    act(() => {
      setInputValue(inviteInput!, 'https://example.org/not-an-invite');
    });
    act(() => {
      inviteForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(inviteInput!.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('not a family invite link');
    expect(navigatedPaths).toEqual([]);

    act(() => {
      inviteInput!.focus();
      setInputValue(inviteInput!, '   https://alder.example.test/invite/reunion_2026_abc   ');
      inviteInput!.blur();
    });
    expect(inviteInput!.value).toBe('https://alder.example.test/invite/reunion_2026_abc');
    act(() => {
      inviteForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(navigatedPaths).toEqual(['/invite/reunion_2026_abc']);

    unmount();
  });

  it('renders calm info banner for GOOGLE_CANCELLED and focuses email input for MAGIC_LINK_EXPIRED', async () => {
    window.history.replaceState(null, '', '/?auth_error=GOOGLE_CANCELLED&auth_provider=google');
    const cancelledRender = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        dataSource={makeAuthDataSource({ google: true, magicLink: true })}
        initialBundle={testBundle}
      >
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(window.location.search).toBe('');
    const statusBanner = cancelledRender.container.querySelector('[role="status"]');
    expect(statusBanner?.className).toContain('is-info');
    expect(statusBanner?.textContent).toContain('Google sign-in was canceled');
    cancelledRender.unmount();

    window.history.replaceState(null, '', '/?auth_error=MAGIC_LINK_EXPIRED&auth_provider=magic_link');
    const expiredRender = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        dataSource={makeAuthDataSource({ google: true, magicLink: true })}
        initialBundle={testBundle}
      >
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(expiredRender.container.textContent).toContain('That sign-in link has expired');
    const emailInput = expiredRender.container.querySelector<HTMLInputElement>('input[name="email"]');
    expect(document.activeElement).toBe(emailInput);
    expiredRender.unmount();
  });

  it('handles magic-link auto-trim, API INVITE_REQUIRED, resend, and Use a different email without broken OTP UI', async () => {
    const requestedEmails: string[] = [];
    let shouldFailInvite = true;

    const ds = makeAuthDataSource({
      google: true,
      magicLink: true,
      onRequestMagicLink: async (email) => {
        requestedEmails.push(email);
        if (shouldFailInvite) {
          throw new ApiClientError(403, 'INVITE_REQUIRED', 'Not invited');
        }
        return { sent: true };
      },
    });

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const emailInput = container.querySelector<HTMLInputElement>('input[name="email"]')!;
    const form = emailInput.closest('form')!;

    act(() => {
      setInputValue(emailInput, 'bad-email');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(emailInput.getAttribute('aria-invalid')).toBe('true');
    expect(requestedEmails).toEqual([]);

    act(() => {
      setInputValue(emailInput, '  guest@example.test  ');
    });
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(emailInput.value).toBe('guest@example.test');
    expect(requestedEmails).toEqual(['guest@example.test']);
    expect(container.textContent).toContain('That email isn’t on the family list yet');
    expect(container.querySelector('input[name="invite"]')).not.toBeNull();

    shouldFailInvite = false;
    act(() => {
      emailInput.focus();
      setInputValue(emailInput, '  cousin@example.test  ');
      emailInput.blur();
    });
    expect(emailInput.value).toBe('cousin@example.test');
    expect(container.textContent).not.toContain('That email isn’t on the family list yet');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain('cousin@example.test');
    expect(container.textContent).toContain(
      'Open the link in your email, then select Continue on the confirmation page.'
    );
    expect(container.textContent).toContain('Don’t see it yet?');
    expect(container.querySelector('input[name="otp"]')).toBeNull();
    expect(container.textContent).not.toContain('Enter 6-digit code');

    const resendBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Send another link')
    );
    await act(async () => {
      resendBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(requestedEmails).toEqual(['guest@example.test', 'cousin@example.test', 'cousin@example.test']);
    expect(container.textContent).toContain('Check your email for a fresh sign-in link');
    expect(container.textContent).not.toContain('Fresh sign-in link sent');

    const diffEmailBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Use a different email')
    );
    act(() => {
      diffEmailBtn?.click();
    });
    const editableInput = container.querySelector<HTMLInputElement>('input[name="email"]');
    expect(editableInput?.value).toBe('cousin@example.test');

    unmount();
  });

  it('renders only Send another link and Use a different email on AuthMagicLinkSentPanel with no 6-digit code toggle', async () => {
    const ds = makeAuthDataSource({ google: false, magicLink: true });
    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.textContent).toContain('Send sign-in link');
    expect(container.textContent).not.toContain('Email Magic Link');
    expect(container.textContent).not.toContain('one-click sign-in link');

    const emailInput = container.querySelector<HTMLInputElement>('input[name="email"]')!;
    act(() => {
      setInputValue(emailInput, 'relative@example.test');
    });
    await act(async () => {
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    const sentBanner = container.querySelector('[role="status"]');
    expect(sentBanner).not.toBeNull();
    const sentButtons = [...(sentBanner?.querySelectorAll<HTMLButtonElement>('button') ?? [])].map((b) =>
      b.textContent?.trim()
    );
    expect(sentButtons).toEqual(['Send another link', 'Use a different email']);
    expect(container.querySelector('input[name="otp"]')).toBeNull();
    expect(container.textContent).not.toContain('6-digit');

    unmount();
  });

  it('auto-opens SignInModal for invite_viewer returning with auth_error and renders dismissible notice for signed-in user', async () => {
    window.history.replaceState(null, '', '/?auth_error=INVITE_REVOKED&auth_provider=google');

    const inviteViewerRender = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        initialBundle={testBundle}
        session={{
          authenticated: false,
          principal_kind: 'invite_viewer',
          role: 'viewer',
          inviteLabel: 'Reunion Link',
        }}
      >
        <AuthStatusBanner />
      </ArchiveProvider>
    );
    const signInDeadline = Date.now() + 2000;
    while (
      !inviteViewerRender.container.querySelector('dialog[aria-label="Sign in to family archive"]') &&
      Date.now() < signInDeadline
    ) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    expect(window.location.search).toBe('');
    const dialog = inviteViewerRender.container.querySelector(
      'dialog[aria-label="Sign in to family archive"]'
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('That family invite link is no longer active');
    inviteViewerRender.unmount();

    window.history.replaceState(null, '', '/?auth_error=INVITE_EXPIRED&auth_provider=invite');
    const userRender = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        initialBundle={testBundle}
        session={{
          authenticated: true,
          principal_kind: 'user',
          role: 'editor',
          displayName: 'Clara Alder',
        }}
      >
        <AuthStatusBanner />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(window.location.search).toBe('');
    expect(userRender.container.textContent).toContain('That family invite link has expired');
    const dismissBtn = userRender.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss sign-in notice"]'
    );
    act(() => {
      dismissBtn?.click();
    });
    expect(userRender.container.querySelector('.wiki-auth-notice-bar')).toBeNull();
    userRender.unmount();
  });

  it('renders SignInModal with initialUrlError and handles network failures cleanly', async () => {
    const ds = makeAuthDataSource({
      google: false,
      magicLink: true,
      onRequestMagicLink: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <SignInModal
          open
          onClose={() => {}}
          initialUrlError={{ code: 'INVALID_OAUTH_STATE', provider: 'google' }}
        />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain('Your sign-in session expired');

    const emailInput = container.querySelector<HTMLInputElement>('input[name="email"]')!;
    act(() => {
      setInputValue(emailInput, 'editor@example.test');
    });
    await act(async () => {
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain('We couldn’t reach the family archive');
    unmount();
  });

  it('omits Google sign-in links when dataSource.getGoogleSignInUrl is not provided', async () => {
    const ds = makeAuthDataSource({
      google: true,
      includeGoogleSignInUrl: false,
      magicLink: true,
    });
    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const links = [...container.querySelectorAll<HTMLAnchorElement>('a')];
    expect(links.some((a) => a.getAttribute('href')?.includes('/api/auth/google/start'))).toBe(false);
    expect(container.textContent).not.toContain('Continue with Google');
    unmount();
  });
});

describe('Issue #133: Invite landing on Sign-In gate with subtle guest preview', () => {
  it('sanitizes next paths, parses /invite/:token routes, formats expiry dates, and supports HttpWikiDataSource invite preview', async () => {
    expect(sanitizeUiNextPath(undefined)).toBe('/');
    expect(sanitizeUiNextPath('//evil.com')).toBe('/');
    expect(sanitizeUiNextPath('https://evil.com/x')).toBe('/');
    expect(sanitizeUiNextPath('/foo\\bar')).toBe('/');
    expect(sanitizeUiNextPath('/api/auth/logout')).toBe('/');
    expect(sanitizeUiNextPath('/invite/other')).toBe('/');
    expect(sanitizeUiNextPath('/person/arthur?tab=bio&auth_error=INVITE_REQUIRED#top')).toBe(
      '/person/arthur?tab=bio#top'
    );

    expect(parseInviteRoutePath('/person/arthur', '')).toBeNull();
    expect(parseInviteRoutePath('/invite/%E0%A4%A', '')).toBeNull();
    expect(parseInviteRoutePath('/invite/inv_abc', '?next=%2Fperson%2Farthur')).toEqual({
      token: 'inv_abc',
      nextPath: '/person/arthur',
    });

    expect(formatInviteExpiryDate('2026-12-29T12:00:00.000Z')).toBe('Dec 29, 2026');
    expect(formatInviteExpiryDate(null)).toBeNull();
    expect(formatInviteExpiryDate('not-a-date')).toBeNull();

    const capturedRequests: Array<{ url: string; body?: string | undefined }> = [];
    const ds = new HttpWikiDataSource({
      apiBaseUrl: '',
      fetchImpl: async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedRequests.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
        if (url === '/api/auth/invite/inv_good/preview') {
          return new Response(
            JSON.stringify({
              status: 'active',
              label: 'Shared by Micah',
              expires_at: '2026-12-29T00:00:00Z',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url === '/api/auth/invite/inv_bad_shape/preview') {
          return new Response(JSON.stringify({ status: 'bogus' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url === '/api/auth/magic-link/request') {
          return new Response(JSON.stringify({ sent: true }), {
            status: 202,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ status: 'expired', label: null, expires_at: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    expect(ds.getGoogleSignInUrl('/person/arthur', { inviteToken: 'inv_good' })).toBe(
      '/api/auth/google/start?next=%2Fperson%2Farthur&invite_token=inv_good'
    );
    expect(ds.getInviteGuestPreviewUrl('inv_good', '/person/arthur')).toBe(
      '/api/auth/invite/inv_good?next=%2Fperson%2Farthur'
    );
    expect(ds.getInviteGuestPreviewUrl('inv_good', '/')).toBe('/api/auth/invite/inv_good');

    expect(await ds.previewInvite('inv_good')).toEqual({
      status: 'active',
      label: 'Shared by Micah',
      expires_at: '2026-12-29T00:00:00Z',
    });
    expect(await ds.previewInvite('inv_old')).toEqual({
      status: 'expired',
      label: null,
      expires_at: null,
    });
    await expect(ds.previewInvite('inv_bad_shape')).rejects.toThrow('Invalid invite preview status');

    await ds.requestMagicLink('cousin@example.test', { next: '/person/arthur', inviteToken: 'inv_good' });
    const mlCall = capturedRequests.find((r) => r.url === '/api/auth/magic-link/request');
    expect(JSON.parse(mlCall?.body ?? '{}')).toEqual({
      email: 'cousin@example.test',
      next: '/person/arthur',
      invite_token: 'inv_good',
    });
  });

  it('lands valid /invite/:token?next=... on guest-first gate with safe page-type copy, primary Open shared page CTA above secondary sign-in, and Google/Magic-Link enrollment', async () => {
    const magicCalls: Array<{
      email: string;
      options?: { next?: string; inviteToken?: string; signal?: AbortSignal } | undefined;
    }> = [];
    const guestUrls: string[] = [];

    const ds: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      requestMagicLink: async (email, options) => {
        magicCalls.push({ email, options });
        return { sent: true };
      },
      getGoogleSignInUrl: (nextPath, opts) => {
        const params = new URLSearchParams();
        if (nextPath) params.set('next', nextPath);
        if (opts?.selectAccount) params.set('select_account', '1');
        if (opts?.inviteToken) params.set('invite_token', opts.inviteToken);
        return `/api/auth/google/start?${params.toString()}`;
      },
      previewInvite: async () => ({
        status: 'active',
        label: 'Shared by Grandpa',
        expires_at: '2026-12-29T12:00:00.000Z',
      }),
      getInviteGuestPreviewUrl: (token, nextPath) =>
        `/api/auth/invite/${encodeURIComponent(token)}${nextPath && nextPath !== '/' ? `?next=${encodeURIComponent(nextPath)}` : ''}`,
    };

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <PrivateArchiveGate
          inviteToken="inv_family_133"
          inviteNextPath="/person/arthur-alder"
          onStartGuestPreview={(url) => {
            guestUrls.push(url);
          }}
        />
      </ArchiveProvider>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(document.title).toBe('Invitation — Alder Family Archive');
    expect(container.textContent).toContain('You’ve been invited to Alder Family Archive');
    expect(container.querySelector('h1')?.getAttribute('aria-label')).toBe(
      'You’ve been invited to Alder Family Archive'
    );
    expect(container.textContent).toContain("A relative shared a family member's page with you.");
    expect(container.textContent).not.toContain('arthur-alder');

    const guestBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('View shared page as guest')
    );
    expect(guestBtn).toBeDefined();
    expect(guestBtn?.className).toContain('wiki-btn-primary');
    expect(container.textContent).toContain(
      'Read-only guest access. This invite link expires Dec 29, 2026 (guest sessions stay signed in for up to 30 days).'
    );
    expect(container.textContent).toContain('Want lasting access?');
    expect(container.textContent).toContain('Join as a family editor or sign in');
    expect(container.textContent).toContain(
      'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.'
    );

    const emailInput = container.querySelector<HTMLInputElement>('input[name="email"]')!;
    const magicSubmitBtn = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(
      (b) => b.textContent?.includes('Send sign-in link')
    );
    expect(magicSubmitBtn?.className).toContain('wiki-btn-secondary');
    // Guest CTA must appear before the secondary sign-in form in DOM order
    expect(
      Boolean(
        guestBtn &&
          emailInput &&
          (guestBtn.compareDocumentPosition(emailInput) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      )
    ).toBe(true);

    const googleLink = [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Sign in with Google')
    );
    expect(googleLink?.getAttribute('href')).toBe(
      '/api/auth/google/start?next=%2Fperson%2Farthur-alder&invite_token=inv_family_133'
    );

    window.sessionStorage.clear();
    act(() => {
      guestBtn?.click();
    });
    expect(guestUrls).toEqual(['/api/auth/invite/inv_family_133?next=%2Fperson%2Farthur-alder']);
    expect(window.sessionStorage.getItem(getInviteStripDismissKey('Shared by Grandpa'))).toBeNull();

    act(() => {
      setInputValue(emailInput, 'cousin.ann@example.test');
    });
    await act(async () => {
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(magicCalls).toEqual([
      {
        email: 'cousin.ann@example.test',
        options: { next: '/person/arthur-alder', inviteToken: 'inv_family_133' },
      },
    ]);
    expect(container.textContent).toContain('Check your email for your sign-in link');
    expect(container.textContent).toContain('We sent a one-time sign-in link to cousin.ann@example.test');
    expect(container.textContent).not.toContain('is enrolled in this archive');

    const inviteResendBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Send another link')
    );
    await act(async () => {
      inviteResendBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.textContent).toContain('Fresh sign-in link sent');

    unmount();
  });

  it('renders distinct invite notices for expired, revoked, not_found, and offline failures with retry recovery, and uses Open family archive for root invite links', async () => {
    const expiredDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({ status: 'expired', label: null, expires_at: null }),
    };

    const expiredRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={expiredDs} initialBundle={testBundle}>
        <PrivateArchiveGate inviteToken="inv_expired_133" inviteNextPath="/person/arthur" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(expiredRender.container.textContent).toContain('That family invite link has expired');
    expect(expiredRender.container.textContent).toContain(
      'Ask an archive administrator for a fresh invite link, or sign in below if your email is already enrolled.'
    );
    expect(expiredRender.container.textContent).not.toContain('Try Again');
    expect(expiredRender.container.textContent).not.toContain('View shared page as guest');
    expect(expiredRender.container.textContent).not.toContain('Browse as read-only guest');
    const expiredSubmitBtn = [
      ...expiredRender.container.querySelectorAll<HTMLButtonElement>('button[type="submit"]'),
    ].find((b) => b.textContent?.includes('Send sign-in link'));
    expect(expiredSubmitBtn?.className).toContain('wiki-btn-primary');
    expiredRender.unmount();

    const revokedDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({ status: 'revoked', label: null, expires_at: null }),
    };
    const revokedRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={revokedDs} initialBundle={testBundle}>
        <PrivateArchiveGate inviteToken="inv_revoked_133" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(revokedRender.container.textContent).toContain('That family invite link is no longer active');
    expect(revokedRender.container.textContent).toContain(
      'An archive administrator turned off this invite link.'
    );
    expect(revokedRender.container.textContent).not.toContain('Try Again');
    revokedRender.unmount();

    const notFoundDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({ status: 'not_found', label: null, expires_at: null }),
    };
    const notFoundRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={notFoundDs} initialBundle={testBundle}>
        <PrivateArchiveGate inviteToken="inv_missing_133" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(notFoundRender.container.textContent).toContain('We didn’t recognize that family invite link');
    expect(notFoundRender.container.textContent).toContain('The link may be incomplete or no longer active.');
    expect(notFoundRender.container.textContent).not.toContain('Try Again');
    notFoundRender.unmount();

    const noExpiryDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: false, magicLink: true }),
      previewInvite: async () => ({ status: 'active', label: 'No Expiry', expires_at: null }),
    };
    const noExpiryRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={noExpiryDs} initialBundle={testBundle}>
        <PrivateArchiveGate inviteToken="inv_noexp_133" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(noExpiryRender.container.textContent).toContain('Browse as read-only guest');
    expect(noExpiryRender.container.textContent).toContain('A relative shared this family archive with you.');
    expect(noExpiryRender.container.textContent).toContain(
      'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.'
    );
    expect(noExpiryRender.container.textContent).not.toContain('This invite link expires');
    noExpiryRender.unmount();

    let previewAttempts = 0;
    const errorPreviewDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: false }),
      previewInvite: async () => {
        previewAttempts += 1;
        if (previewAttempts === 1) {
          throw new Error('offline');
        }
        return { status: 'active', label: 'Recovered Invite', expires_at: null };
      },
    };
    const errRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={errorPreviewDs} initialBundle={testBundle}>
        <PrivateArchiveGate inviteToken="inv_err_133" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(errRender.container.textContent).toContain('We couldn’t reach the family archive');
    expect(errRender.container.textContent).toContain('Check your internet connection and try again.');
    expect(errRender.container.textContent).not.toContain('That family invite link has expired');
    const retryBtn = [...errRender.container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Try Again')
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(previewAttempts).toBe(2);
    expect(errRender.container.textContent).toContain('You’ve been invited to Alder Family Archive');
    expect(errRender.container.textContent).toContain('Browse as read-only guest');
    expect(errRender.container.textContent).not.toContain('We couldn’t reach the family archive');
    errRender.unmount();

    window.history.replaceState(null, '', '/invite/inv_win_133?next=%2Ftree');
    const googleOnlyDs = makeAuthDataSource({ google: true, magicLink: false });
    const winRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={googleOnlyDs} initialBundle={testBundle}>
        <PrivateArchiveGate onStartGuestPreview={() => {}} />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(winRender.container.textContent).toContain('You’ve been invited to Alder Family Archive');
    expect(winRender.container.textContent).toContain('A relative shared the family tree with you.');
    expect(winRender.container.textContent).toContain('Join as a family editor or sign in');
    const winGuestBtn = [...winRender.container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('View shared page as guest')
    );
    act(() => {
      winGuestBtn?.click();
    });
    winRender.unmount();
    expect(parseInviteRoutePath('/invite/%20', '')).toBeNull();
  });

  it('renders inviter attribution badge and destination preview card on PrivateArchiveGate and forwards next in HttpWikiDataSource.previewInvite', async () => {
    const requestedUrls: string[] = [];
    const httpDs = new HttpWikiDataSource({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        return new Response(
          JSON.stringify({
            status: 'active',
            label: 'Shared by Clara Alder',
            expires_at: '2026-12-29T12:00:00.000Z',
            destination: { kind: 'recipe', title: 'Grandma’s Sunday Sourdough' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    const parsed = await httpDs.previewInvite('inv_recipe_1', { next: '/recipes/sunday-sourdough' });
    expect(requestedUrls).toEqual([
      '/api/auth/invite/inv_recipe_1/preview?next=%2Frecipes%2Fsunday-sourdough',
    ]);
    expect(parsed).toEqual({
      status: 'active',
      label: 'Shared by Clara Alder',
      expires_at: '2026-12-29T12:00:00.000Z',
      destination: { kind: 'recipe', title: 'Grandma’s Sunday Sourdough' },
    });

    const previewCalls: Array<{ token: string; next?: string | undefined }> = [];
    const recipeDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async (token, options) => {
        previewCalls.push({ token, next: options?.next });
        return parsed;
      },
    };

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={recipeDs} initialBundle={testBundle}>
        <PrivateArchiveGate
          inviteToken="inv_recipe_1"
          inviteNextPath="/recipes/sunday-sourdough"
          onStartGuestPreview={() => {}}
        />
      </ArchiveProvider>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(previewCalls).toEqual([{ token: 'inv_recipe_1', next: '/recipes/sunday-sourdough' }]);
    expect(container.textContent).toContain('Shared by Clara Alder');
    expect(container.textContent).toContain('Family Recipe');
    expect(container.textContent).toContain('Grandma’s Sunday Sourdough');
    expect(container.textContent).toContain('A relative shared a family recipe with you.');
    expect(container.textContent).toContain('View shared page as guest');

    unmount();
  });

  it('bypasses the invite gate in KinloomApp for authenticated members and active invite_viewer guests while gating anonymous visitors', async () => {
    const anonDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({ status: 'active', label: 'Family Link', expires_at: null }),
    };
    const anonRender = renderIntoDom(
      <KinloomApp
        siteConfig={siteConfig}
        dataSource={anonDs}
        initialEntries={['/invite/inv_app_133?next=%2Fplaces']}
      />
    );
    await waitForCondition(() =>
      Boolean(anonRender.container.textContent?.includes('You’ve been invited to Alder Family Archive'))
    );
    expect(anonRender.container.textContent).toContain('You’ve been invited to Alder Family Archive');
    expect(anonRender.container.textContent).toContain('Family Link');
    expect(anonRender.container.textContent).toContain('View shared page as guest');
    expect(anonRender.container.textContent).toContain('A relative shared family places with you.');
    anonRender.unmount();

    const authedDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      getSession: async () => ({
        session: {
          authenticated: true,
          principal_kind: 'user',
          email: 'member@example.test',
          displayName: 'Member',
          role: 'editor',
        },
        capabilities: {
          canEdit: true,
          canUploadMedia: true,
          hasRevisionHistory: true,
          hasTalk: true,
          canManageSite: false,
          canReadArchive: true,
        },
        authProviders: { google: true, magicLink: true },
      }),
    };
    const authedRender = renderIntoDom(
      <KinloomApp
        siteConfig={siteConfig}
        dataSource={authedDs}
        initialBundle={testBundle}
        initialEntries={['/invite/inv_app_133?next=%2Fplaces']}
      />
    );
    await waitForCondition(
      () =>
        authedRender.container.querySelector('.archive-loading-shell') === null &&
        authedRender.container.querySelector('h1')?.textContent === 'Places'
    );
    expect(authedRender.container.querySelector('h1')?.textContent).toBe('Places');
    expect(authedRender.container.textContent).not.toContain('Open shared page');
    expect(authedRender.container.textContent).not.toContain('You’ve been invited to');
    authedRender.unmount();

    const inviteViewerDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      getSession: async () => ({
        session: {
          authenticated: false,
          principal_kind: 'invite_viewer',
          role: 'viewer',
          inviteLabel: 'Shared by Grandpa',
        },
        capabilities: {
          canEdit: false,
          canUploadMedia: false,
          hasRevisionHistory: false,
          hasTalk: false,
          canManageSite: false,
          canReadArchive: true,
        },
        authProviders: { google: true, magicLink: true },
      }),
    };
    const inviteViewerRender = renderIntoDom(
      <KinloomApp
        siteConfig={siteConfig}
        dataSource={inviteViewerDs}
        initialBundle={testBundle}
        initialEntries={['/invite/inv_app_133?next=%2Fplaces']}
      />
    );
    await waitForCondition(
      () =>
        inviteViewerRender.container.querySelector('.archive-loading-shell') === null &&
        inviteViewerRender.container.querySelector('h1')?.textContent === 'Places'
    );
    expect(inviteViewerRender.container.querySelector('h1')?.textContent).toBe('Places');
    expect(inviteViewerRender.container.textContent).not.toContain('Open shared page');
    expect(inviteViewerRender.container.textContent).not.toContain('You’ve been invited to');
    inviteViewerRender.unmount();
  });

  it('maps ?next= strictly to static zero-oracle route-class copy for both sign-in and invite modes without leaking raw slugs or querying archive data', async () => {
    expect(resolveGuestEntryButtonLabel(undefined)).toBe('Browse as read-only guest');
    expect(resolveGuestEntryButtonLabel('/')).toBe('Browse as read-only guest');
    expect(resolveGuestEntryButtonLabel('//evil.com/person/phish')).toBe('Browse as read-only guest');
    expect(resolveGuestEntryButtonLabel('/person/ada')).toBe('View shared page as guest');

    expect(
      resolvePrivateGateDestinationCopy('/person/secret-living-relative', 'Alder Family Archive', 'invite')
    ).toBe("A relative shared a family member's page with you.");
    expect(
      resolvePrivateGateDestinationCopy('/stories/hidden-diary-1922', 'Alder Family Archive', 'invite')
    ).toBe('A relative shared a family story with you.');
    expect(resolvePrivateGateDestinationCopy('/stories', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared family stories with you.'
    );
    expect(
      resolvePrivateGateDestinationCopy('/place/secret-homestead', 'Alder Family Archive', 'invite')
    ).toBe('A relative shared a family place with you.');
    expect(resolvePrivateGateDestinationCopy('/places', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared family places with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/tree', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared the family tree with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/time', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared a Historical Snapshot with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/map', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared the family map with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared family relationships with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared family sources and evidence with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/changes?kind=story', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared Revision History with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/unknown-route', 'Alder Family Archive', 'invite')).toBeNull();
    expect(
      resolvePrivateGateDestinationCopy('//evil.com/person/phish', 'Alder Family Archive', 'invite')
    ).toBeNull();

    expect(resolvePrivateGateDestinationCopy('/person/secret-living-relative', 'Alder Family Archive')).toBe(
      "Sign in to view this family member's page in Alder Family Archive"
    );
    expect(resolvePrivateGateDestinationCopy('/stories/hidden-diary-1922', 'Alder Family Archive')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/changes?kind=story', 'Alder Family Archive')).toBe(
      'Sign in to view Revision History'
    );
    expect(resolvePrivateGateDestinationCopy('//evil.com/person/phish', 'Alder Family Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy('/person/bad\\path', 'Alder Family Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy('/person/bad\nline', 'Alder Family Archive')).toBeNull();
    expect(
      resolvePrivateGateDestinationCopy(`/person/${'z'.repeat(260)}`, 'Alder Family Archive')
    ).toBeNull();

    const bundleSpy = vi.fn(async () => {
      throw new Error('Must not query archive bundle while unauthenticated');
    });
    const magicCalls: Array<{
      email: string;
      options?: { next?: string; inviteToken?: string | null; signal?: AbortSignal } | undefined;
    }> = [];
    const zeroOracleDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      getSession: async () => ({
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: {
          canReadArchive: false,
          canEdit: false,
          canUploadMedia: false,
          hasRevisionHistory: false,
          hasTalk: false,
          canManageSite: false,
        },
        authProviders: { google: true, magicLink: true },
      }),
      loadArchive: bundleSpy,
      requestMagicLink: async (email, options) => {
        magicCalls.push({ email, options });
        return { sent: true };
      },
    };

    window.history.replaceState(null, '', '/?next=%2Fperson%2Fsecret-living-jane-doe');
    const personRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={zeroOracleDs} initialBundle={null}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(personRender.container.textContent).toContain(
      "Sign in to view this family member's page in Alder Family Archive"
    );
    expect(personRender.container.textContent).not.toContain('secret-living-jane-doe');
    expect(bundleSpy).not.toHaveBeenCalled();

    const emailInput = personRender.container.querySelector<HTMLInputElement>('input[name="email"]')!;
    act(() => {
      setInputValue(emailInput, 'family@alder.test');
    });
    await act(async () => {
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(magicCalls[0]).toEqual({
      email: 'family@alder.test',
      options: { next: '/person/secret-living-jane-doe' },
    });
    personRender.unmount();

    window.history.replaceState(null, '', '/?next=%2Fstories%2Fprivate-1934-letters');
    const storyRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={zeroOracleDs} initialBundle={null}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(storyRender.container.textContent).toContain('Sign in to read this family story');
    expect(storyRender.container.textContent).not.toContain('private-1934-letters');
    storyRender.unmount();

    window.history.replaceState(null, '', '/?next=%2Fchanges');
    const changesRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={zeroOracleDs} initialBundle={null}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(changesRender.container.textContent).toContain('Sign in to view Revision History');
    changesRender.unmount();

    window.history.replaceState(null, '', '/?next=%2F%2Fevil.com%2Fphish-text');
    const evilRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={zeroOracleDs} initialBundle={null}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(evilRender.container.textContent).not.toContain('evil.com');
    expect(evilRender.container.textContent).not.toContain('phish-text');
    expect(bundleSpy).not.toHaveBeenCalled();
    evilRender.unmount();
  });

  it('covers all route-class prefixes, lead copy variants, guest pass helpers, and ShareAccessToggle keyboard navigation', () => {
    // Invite mode prefix subpaths + exact matches + unknown route
    expect(resolvePrivateGateDestinationCopy('/story/alpha', 'Alder', 'invite')).toBe(
      'A relative shared a family story with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/stories', 'Alder', 'invite')).toBe(
      'A relative shared family stories with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/place/boston', 'Alder', 'invite')).toBe(
      'A relative shared a family place with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/places', 'Alder', 'invite')).toBe(
      'A relative shared family places with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/changes/2026', 'Alder', 'invite')).toBe(
      'A relative shared Revision History with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/tree/per_1', 'Alder', 'invite')).toBe(
      'A relative shared the family tree with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/time/1900', 'Alder', 'invite')).toBe(
      'A relative shared a Historical Snapshot with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/map/region', 'Alder', 'invite')).toBe(
      'A relative shared the family map with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship/line', 'Alder', 'invite')).toBe(
      'A relative shared family relationships with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence/src_1', 'Alder', 'invite')).toBe(
      'A relative shared family sources and evidence with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/unknown-section', 'Alder', 'invite')).toBeNull();

    // Sign-in mode prefix subpaths + empty siteTitle + unknown route
    expect(resolvePrivateGateDestinationCopy('/person/jane', '   ', 'signin')).toBe(
      "Sign in to view this family member's page"
    );
    expect(resolvePrivateGateDestinationCopy('/story/beta', 'Alder', 'signin')).toBe(
      'Sign in to read this family story'
    );
    expect(resolvePrivateGateDestinationCopy('/stories', 'Alder', 'signin')).toBe(
      'Sign in to read family stories'
    );
    expect(resolvePrivateGateDestinationCopy('/place/salem', 'Alder', 'signin')).toBe(
      'Sign in to view this family place'
    );
    expect(resolvePrivateGateDestinationCopy('/places', 'Alder', 'signin')).toBe(
      'Sign in to explore family places'
    );
    expect(resolvePrivateGateDestinationCopy('/changes/recent', 'Alder', 'signin')).toBe(
      'Sign in to view Revision History'
    );
    expect(resolvePrivateGateDestinationCopy('/tree/root', 'Alder', 'signin')).toBe(
      'Sign in to explore the family tree'
    );
    expect(resolvePrivateGateDestinationCopy('/time/era', 'Alder', 'signin')).toBe(
      'Sign in to explore the Historical Snapshot'
    );
    expect(resolvePrivateGateDestinationCopy('/map/pins', 'Alder', 'signin')).toBe(
      'Sign in to explore the family map'
    );
    expect(resolvePrivateGateDestinationCopy('/kinship/pair', 'Alder', 'signin')).toBe(
      'Sign in to explore family relationships'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence/doc', 'Alder', 'signin')).toBe(
      'Sign in to review family sources and evidence'
    );
    expect(resolvePrivateGateDestinationCopy('/admin/users', 'Alder', 'signin')).toBe(
      'Sign in to open archive administration'
    );
    expect(resolvePrivateGateDestinationCopy('/unknown-section', 'Alder', 'signin')).toBeNull();

    // Lead copy, guest pass caption, and preview URL branches
    expect(resolveGateLeadCopy(true, true, true)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(false, true, true)).toContain('Google account');
    expect(resolveGateLeadCopy(false, true, false)).toContain('invited Google account');
    expect(resolveGateLeadCopy(false, false, true)).toContain('invited family email address');
    expect(formatGuestPassCaption(false, '2026-12-31T00:00:00Z')).toBe(
      'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.'
    );
    expect(formatGuestPassCaption(true, null)).toBe(
      'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.'
    );
    expect(buildGuestPreviewUrl(makeAuthDataSource({}), 'tok_1', '/')).toBe('/api/auth/invite/tok_1');
    expect(buildGuestPreviewUrl(makeAuthDataSource({}), 'tok_1', '/tree')).toBe(
      '/api/auth/invite/tok_1?next=%2Ftree'
    );

    // ShareAccessToggle keyboard + click branches
    const onSelect = vi.fn();
    const first = renderIntoDom(<ShareAccessToggle plainLinkOnly={false} onSelect={onSelect} />);
    const group = first.container.querySelector<HTMLDivElement>('[role="radiogroup"]')!;
    act(() => {
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      group.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      );
    });
    expect(onSelect).toHaveBeenCalledWith(true);
    const radios = first.container.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    act(() => {
      radios[0]?.click();
      radios[1]?.click();
    });
    expect(onSelect).toHaveBeenCalledWith(false);
    first.unmount();

    const second = renderIntoDom(<ShareAccessToggle plainLinkOnly={true} onSelect={onSelect} />);
    const group2 = second.container.querySelector<HTMLDivElement>('[role="radiogroup"]')!;
    act(() => {
      group2.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
      );
    });
    expect(onSelect).toHaveBeenLastCalledWith(false);
    second.unmount();
  });

  it('covers AuthEmailRequestForm and AuthInviteHelperPanel trimming, blur, and auto-open branches', () => {
    const emailRef = { current: null as HTMLInputElement | null };
    const onChangeEmail = vi.fn();
    const onSetEmailError = vi.fn();
    const onClearFeedback = vi.fn();
    const onSubmitEmail = vi.fn();

    const formRender = renderIntoDom(
      <AuthEmailRequestForm
        baseId="auth-form-test"
        email="  alex@example.com  "
        emailError="Previous error"
        sending={false}
        hasActiveError={true}
        submitButtonVariant="secondary"
        emailInputRef={emailRef}
        onChangeEmail={onChangeEmail}
        onSetEmailError={onSetEmailError}
        onClearFeedback={onClearFeedback}
        onSubmitEmail={onSubmitEmail}
      />
    );
    const emailInput = formRender.container.querySelector<HTMLInputElement>('input[name="email"]')!;
    act(() => {
      setInputValue(emailInput, 'alex2@example.com');
    });
    act(() => {
      emailInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onClearFeedback).toHaveBeenCalled();
    expect(onSetEmailError).toHaveBeenCalledWith(null);
    expect(onSubmitEmail).toHaveBeenCalledWith('alex@example.com');
    formRender.unmount();

    const sendingRender = renderIntoDom(
      <AuthEmailRequestForm
        baseId="auth-form-sending"
        email=""
        emailError={null}
        sending={true}
        hasActiveError={false}
        emailInputRef={emailRef}
        onChangeEmail={onChangeEmail}
        onSetEmailError={onSetEmailError}
        onClearFeedback={onClearFeedback}
        onSubmitEmail={onSubmitEmail}
      />
    );
    expect(sendingRender.container.textContent).toContain('Sending link…');
    sendingRender.unmount();

    const onNavigateToInvite = vi.fn();
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      const inviteRender = renderIntoDom(
        <AuthInviteHelperPanel
          baseId="invite-helper-test"
          autoOpenInviteKey="auto-open-1"
          onNavigateToInvite={onNavigateToInvite}
        />
      );
      const inviteInput = inviteRender.container.querySelector<HTMLInputElement>('input[name="invite"]')!;
      act(() => {
        setInputValue(inviteInput, '   ');
        inviteInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(inviteRender.container.querySelector('[role="alert"]')).not.toBeNull();
      act(() => {
        setInputValue(inviteInput, '  abc123def  ');
        inviteInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
      act(() => {
        setInputValue(inviteInput, '  abc123def  ');
        inviteInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onNavigateToInvite).toHaveBeenCalledWith('/invite/abc123def');
      inviteRender.unmount();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('renders destination preview cards across all new OG destination kinds and shows podcast/media route-class fallback copy', async () => {
    expect(resolvePrivateGateDestinationCopy('/podcast', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared the family podcast with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/podcast/episode-1', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared the family podcast with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/media/m-1892', 'Alder Family Archive', 'invite')).toBe(
      'A relative shared an archival artifact with you.'
    );
    expect(resolvePrivateGateDestinationCopy('/podcast', 'Alder Family Archive', 'signin')).toBe(
      'Sign in to listen to the family podcast'
    );
    expect(resolvePrivateGateDestinationCopy('/media/m-1892', 'Alder Family Archive', 'signin')).toBe(
      'Sign in to view this archival artifact'
    );

    const previewCases = [
      {
        nextPath: '/evidence?read=census-1910&page=4',
        kind: 'evidence' as const,
        title: '1910 Federal Census — Page 4',
        expectedKindLabel: 'Archival Evidence',
        expectedLeadCopy: 'A relative shared family sources and evidence with you.',
      },
      {
        nextPath: '/books?format=portrait-pdf&volume=2',
        kind: 'book' as const,
        title: 'Volume 2 — Portrait Print PDF — Family Book',
        expectedKindLabel: 'Family Book',
        expectedLeadCopy: 'A relative shared the family book with you.',
      },
      {
        nextPath: '/tree?focus=sidney-jones',
        kind: 'tree' as const,
        title: 'Sidney Jones — Family Tree',
        expectedKindLabel: 'Family Tree',
        expectedLeadCopy: 'A relative shared the family tree with you.',
      },
      {
        nextPath: '/map?place=springfield',
        kind: 'map' as const,
        title: 'Springfield, Illinois — Migration Map',
        expectedKindLabel: 'Migration Map',
        expectedLeadCopy: 'A relative shared the family map with you.',
      },
      {
        nextPath: '/kinship?from=sidney-jones&to=clara-alder',
        kind: 'kinship' as const,
        title: 'Sidney Jones & Clara Alder — Kinship',
        expectedKindLabel: 'Family Relationships',
        expectedLeadCopy: 'A relative shared family relationships with you.',
      },
      {
        nextPath: '/time?year=1910',
        kind: 'time' as const,
        title: 'Historical Snapshot 1910',
        expectedKindLabel: 'Historical Snapshot',
        expectedLeadCopy: 'A relative shared a Historical Snapshot with you.',
      },
      {
        nextPath: '/podcast',
        kind: 'podcast' as const,
        title: 'Family Podcast',
        expectedKindLabel: 'Family Podcast',
        expectedLeadCopy: 'A relative shared the family podcast with you.',
      },
      {
        nextPath: '/media/m-harbor-letter',
        kind: 'media' as const,
        title: 'Letter from Portland Harbor',
        expectedKindLabel: 'Archival Artifact',
        expectedLeadCopy: 'A relative shared an archival artifact with you.',
      },
      {
        nextPath: '/stories',
        kind: 'stories' as const,
        title: 'Family Stories',
        expectedKindLabel: 'Family Stories',
        expectedLeadCopy: 'A relative shared family stories with you.',
      },
      {
        nextPath: '/recipes',
        kind: 'recipes' as const,
        title: 'Family Recipes',
        expectedKindLabel: 'Family Recipes',
        expectedLeadCopy: 'A relative shared family recipes with you.',
      },
      {
        nextPath: '/places',
        kind: 'places' as const,
        title: 'Places',
        expectedKindLabel: 'Family Places',
        expectedLeadCopy: 'A relative shared family places with you.',
      },
    ];

    for (const tc of previewCases) {
      const ds: ArchiveDataSource = {
        ...makeAuthDataSource({ google: true, magicLink: true }),
        previewInvite: async () => ({
          status: 'active',
          label: 'Shared by Clara Alder',
          expires_at: '2026-12-31T00:00:00Z',
          destination: { kind: tc.kind, title: tc.title },
        }),
      };
      const rendered = renderIntoDom(
        <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={null}>
          <PrivateArchiveGate inviteToken="tok_active" inviteNextPath={tc.nextPath} />
        </ArchiveProvider>
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      const previewBox = rendered.container.querySelector('[class*="private-archive-gate-preview"]');
      expect(previewBox).not.toBeNull();
      expect(previewBox?.textContent).toContain(tc.expectedKindLabel);
      expect(previewBox?.textContent).toContain(tc.title);
      expect(previewBox?.textContent).toContain(tc.expectedLeadCopy);
      rendered.unmount();
    }

    // Podcast link with destination: null falls back to podcast-specific lead copy without preview box
    const nullPodcastDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00Z',
        destination: null,
      }),
    };
    const podcastFallback = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={nullPodcastDs} initialBundle={null}>
        <PrivateArchiveGate inviteToken="tok_active" inviteNextPath="/podcast" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(podcastFallback.container.querySelector('[class*="private-archive-gate-preview"]')).toBeNull();
    expect(podcastFallback.container.textContent).toContain('A relative shared the family podcast with you.');
    podcastFallback.unmount();
  });

  it('renders signed 1200x630 preview card artwork and two-line description on PrivateArchiveGate and collapses the image cleanly on error', async () => {
    const richDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00Z',
        destination: {
          kind: 'story',
          title: 'Harvest Summer at Miller Creek, 1924',
          description:
            'Fourteen relatives gathered at the stone farmhouse after the July wheat harvest, documented in Arthur Alder’s field journal.',
          imageUrl: '/og/story/harvest-summer.png?og=v1.signedkey123',
        },
      }),
    };

    const rendered = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={richDs} initialBundle={null}>
        <PrivateArchiveGate inviteToken="tok_rich" inviteNextPath="/stories/harvest-summer" />
      </ArchiveProvider>
    );

    await waitForCondition(() =>
      Boolean(rendered.container.querySelector('[class*="private-archive-gate-preview-image"]'))
    );

    const previewBox = rendered.container.querySelector('[class*="private-archive-gate-preview"]');
    expect(previewBox).not.toBeNull();
    const img = rendered.container.querySelector<HTMLImageElement>(
      '[class*="private-archive-gate-preview-image"]'
    );
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/og/story/harvest-summer.png?og=v1.signedkey123');
    expect(img?.getAttribute('width')).toBe('1200');
    expect(img?.getAttribute('height')).toBe('630');
    expect(img?.getAttribute('alt')).toContain('Harvest Summer at Miller Creek, 1924');
    expect(previewBox?.textContent).toContain('Family Story');
    expect(previewBox?.textContent).toContain('Fourteen relatives gathered at the stone farmhouse');
    expect(previewBox?.textContent).not.toContain('A relative shared a family story with you.');

    // Firing image error collapses the media container cleanly while keeping text preview visible
    await act(async () => {
      img?.dispatchEvent(new Event('error'));
    });

    expect(rendered.container.querySelector('[class*="private-archive-gate-preview-media"]')).toBeNull();
    expect(rendered.container.querySelector('[class*="private-archive-gate-preview-image"]')).toBeNull();
    expect(previewBox?.textContent).toContain('Family Story');
    expect(previewBox?.textContent).toContain('Harvest Summer at Miller Creek, 1924');
    expect(previewBox?.textContent).toContain('Fourteen relatives gathered at the stone farmhouse');
    rendered.unmount();

    // Resolves signed /og/... preview image under a subpath baseUrl
    const subpathRendered = renderIntoDom(
      <ArchiveProvider
        siteConfig={siteConfig}
        dataSource={richDs}
        baseUrl="/family-archive/"
        initialBundle={null}
      >
        <PrivateArchiveGate inviteToken="tok_rich" inviteNextPath="/stories/harvest-summer" />
      </ArchiveProvider>
    );
    await waitForCondition(() =>
      Boolean(subpathRendered.container.querySelector('[class*="private-archive-gate-preview-image"]'))
    );
    const subpathImg = subpathRendered.container.querySelector<HTMLImageElement>(
      '[class*="private-archive-gate-preview-image"]'
    );
    expect(subpathImg?.getAttribute('src')).toBe(
      '/family-archive/og/story/harvest-summer.png?og=v1.signedkey123'
    );
    subpathRendered.unmount();

    // When imageUrl and description are omitted, renders no image and falls back to leadCopy
    const textOnlyDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewInvite: async () => ({
        status: 'active',
        label: 'Shared by Clara Alder',
        expires_at: '2026-12-31T00:00:00Z',
        destination: {
          kind: 'story',
          title: 'Legacy Narrative Story',
        },
      }),
    };
    const textOnly = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={textOnlyDs} initialBundle={null}>
        <PrivateArchiveGate inviteToken="tok_text_only" inviteNextPath="/stories/legacy-story" />
      </ArchiveProvider>
    );
    await waitForCondition(() => Boolean(textOnly.container.textContent?.includes('Legacy Narrative Story')));
    expect(textOnly.container.querySelector('[class*="private-archive-gate-preview-media"]')).toBeNull();
    expect(textOnly.container.textContent).toContain('A relative shared a family story with you.');
    textOnly.unmount();
  });

  it('preserves sanitized ?next= deep links in parseInviteInput and AuthInviteHelperPanel while stripping unsafe destinations', async () => {
    expect(parseInviteInput('/invite/inv_deep_1?next=/person/arthur-alder')).toEqual({
      ok: true,
      token: 'inv_deep_1',
      path: '/invite/inv_deep_1?next=%2Fperson%2Farthur-alder',
    });
    expect(
      parseInviteInput('https://alder.example.test/api/auth/invite/inv_deep_2?next=%2Fperson%2Farthur-alder')
    ).toEqual({
      ok: true,
      token: 'inv_deep_2',
      path: '/invite/inv_deep_2?next=%2Fperson%2Farthur-alder',
    });
    expect(
      parseInviteInput('https://alder.example.test/invite/inv_deep_3?next=https%3A%2F%2Fevil.example')
    ).toEqual({
      ok: true,
      token: 'inv_deep_3',
      path: '/invite/inv_deep_3',
    });
    expect(parseInviteInput('/invite/inv_deep_4?next=%2Fapi%2Fauth%2Flogout')).toEqual({
      ok: true,
      token: 'inv_deep_4',
      path: '/invite/inv_deep_4',
    });
    expect(parseInviteInput('/invite/inv_deep_5?next=%2Finvite%2Floop_tok')).toEqual({
      ok: true,
      token: 'inv_deep_5',
      path: '/invite/inv_deep_5',
    });

    const onNavigateToInvite = vi.fn();
    const ds = makeAuthDataSource({ google: true, magicLink: true });
    const rendered = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={null}>
        <PrivateArchiveGate onNavigateToInvite={onNavigateToInvite} />
      </ArchiveProvider>
    );

    const toggle = rendered.container.querySelector<HTMLButtonElement>('[class*="wiki-invite-toggle"]');
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
    });

    const input = rendered.container.querySelector<HTMLInputElement>('input[name="invite"]');
    expect(input).not.toBeNull();
    const form = input?.closest('form');
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, 'https://alder.example.test/invite/fam8x2?next=/person/arthur-alder');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onNavigateToInvite).toHaveBeenCalledWith('/invite/fam8x2?next=%2Fperson%2Farthur-alder');
    rendered.unmount();
  });

  it('renders signed ?og= preview card above AuthSignInFlow on direct private links and fails closed on missing/invalid/living keys', async () => {
    const previewOgDestination = vi.fn(async (input: { path: string; og: string }) => {
      if (input.path === '/person/arthur-alder' && input.og === 'v1.validkey123') {
        return {
          destination: {
            kind: 'person' as const,
            title: 'Arthur Alder (1898–1974)',
            description: 'Shipwright in Portland, Oregon. Father of Clara and Thomas Alder.',
            imageUrl: '/og/person/per_arthur.png?og=v1.validkey123',
          },
        };
      }
      return { destination: null };
    });

    const ds: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewOgDestination,
    };

    let navigateGate: ((nextPath: string) => void) | null = null;
    const rendered = renderIntoDom(
      <OgGateHarness
        dataSource={ds}
        onRegisterNavigate={(fn) => {
          navigateGate = fn;
        }}
      />
    );

    await waitForCondition(() =>
      Boolean(rendered.container.querySelector('[class*="private-archive-gate-preview-image"]'))
    );

    expect(previewOgDestination).toHaveBeenCalledWith(
      { path: '/person/arthur-alder', og: 'v1.validkey123' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    const previewBox = rendered.container.querySelector('[class*="private-archive-gate-preview"]');
    expect(previewBox).not.toBeNull();
    const img = rendered.container.querySelector<HTMLImageElement>(
      '[class*="private-archive-gate-preview-image"]'
    );
    expect(img?.getAttribute('src')).toBe('/og/person/per_arthur.png?og=v1.validkey123');
    expect(img?.getAttribute('width')).toBe('1200');
    expect(img?.getAttribute('height')).toBe('630');
    expect(previewBox?.textContent).toContain('Family Member');
    expect(previewBox?.textContent).toContain('Arthur Alder (1898–1974)');
    expect(previewBox?.textContent).toContain('Shipwright in Portland, Oregon.');
    expect(rendered.container.textContent).toContain("Sign in to view this family member's page");
    expect(rendered.container.querySelector('[class*="private-archive-gate-desc"]')).toBeNull();
    expect(rendered.container.querySelector('form')).not.toBeNull();

    // SPA navigation to a living/invalid ?og= link clears the preview card with no error banner
    await act(async () => {
      navigateGate?.('/person/alex-garcia?og=v1.forgedkey');
    });

    await waitForCondition(
      () => rendered.container.querySelector('[class*="private-archive-gate-preview"]') === null
    );
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull();
    expect(rendered.container.textContent).toContain("Sign in to view this family member's page");
    if (siteConfig.site.description) {
      expect(rendered.container.querySelector('[class*="private-archive-gate-desc"]')).not.toBeNull();
    }
    rendered.unmount();

    // Network failure from previewOgDestination fails closed with no preview card and no error banner
    const failingDs: ArchiveDataSource = {
      ...makeAuthDataSource({ google: true, magicLink: true }),
      previewOgDestination: async () => {
        throw new Error('offline');
      },
    };
    const failed = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={failingDs} initialBundle={null}>
        <PrivateArchiveGate locationPath="/person/arthur-alder?og=v1.validkey123" />
      </ArchiveProvider>
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(failed.container.querySelector('[class*="private-archive-gate-preview"]')).toBeNull();
    expect(failed.container.querySelector('[role="alert"]')).toBeNull();
    expect(failed.container.textContent).toContain("Sign in to view this family member's page");
    failed.unmount();
  });

  it('preserves active invite confirmation in SignInModal via inviteLabel and matches handler-verified auth error copy', async () => {
    const usedWithGoogle = resolveAuthFeedback({
      code: 'MAGIC_LINK_USED',
      provider: 'magic_link',
      hasGoogleProvider: true,
    });
    expect(usedWithGoogle.hint).toBe(
      'Each sign-in link works only once. Open the newest email in your inbox, or select Continue with Google.'
    );
    const usedWithoutGoogle = resolveAuthFeedback({
      code: 'MAGIC_LINK_USED',
      provider: 'magic_link',
      hasGoogleProvider: false,
    });
    expect(usedWithoutGoogle.hint).toBe(
      'Each sign-in link works only once. Open the newest email in your inbox after requesting a fresh link.'
    );

    const rateLimited = resolveAuthFeedback({
      code: 'RATE_LIMITED',
      provider: 'magic_link',
      hasGoogleProvider: false,
    });
    expect(rateLimited.detail).toContain('hourly limit of 10 sign-in links');
    expect(rateLimited.detail).toContain('up to an hour');

    const inviteRequiredGoogle = resolveAuthFeedback({
      code: 'INVITE_REQUIRED',
      provider: 'google',
      hasGoogleProvider: true,
    });
    expect(inviteRequiredGoogle.hint).toBe(
      'Open a family invite link and select Sign in with Google on that invite page to enroll your account as an editor.'
    );

    const ds = makeAuthDataSource({ google: false, magicLink: true });
    const modalRender = renderIntoDom(
      <ArchiveProvider siteConfig={siteConfig} dataSource={ds} initialBundle={testBundle}>
        <SignInModal open onClose={() => {}} inviteLabel="Shared by Clara Alder" />
      </ArchiveProvider>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const emailInput = modalRender.container.querySelector<HTMLInputElement>('input[name="email"]')!;
    act(() => {
      setInputValue(emailInput, 'guest-enroll@example.test');
    });
    await act(async () => {
      emailInput.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(modalRender.container.textContent).toContain('Check your email for your sign-in link');
    expect(modalRender.container.textContent).toContain(
      'We sent a one-time sign-in link to guest-enroll@example.test'
    );
    modalRender.unmount();
  });
});
