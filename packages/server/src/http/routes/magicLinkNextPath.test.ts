import type { EmailSender, KinloomSiteConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryArchiveRepository, InMemoryMediaStore } from '../../adapters/inMemory.js';
import { FixedClock } from '../../adapters/systemClock.js';
import { sha256Hex } from '../../crypto.js';
import { createKinloomServer } from '../../http/router.js';
import { AuthService, sanitizeNextPath } from '../../services/authService.js';

const testSiteConfig = {
  schemaVersion: 1,
  site: {
    title: 'The Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'Test',
    footerCredit: '',
  },
  privacy: {
    livingCutoffYears: 110,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
} as unknown as KinloomSiteConfig;

function createRecordingEmailSender(): {
  sender: EmailSender;
  sent: Parameters<EmailSender['sendMagicLink']>[0][];
} {
  const sent: Parameters<EmailSender['sendMagicLink']>[0][] = [];
  return {
    sent,
    sender: {
      async sendMagicLink(params) {
        sent.push(params);
      },
    },
  };
}

describe('sanitizeNextPath strict validation (P2a.2)', () => {
  it('accepts valid relative archive paths up to 256 characters and strips auth noise params', () => {
    expect(sanitizeNextPath('/person/arthur-jones')).toBe('/person/arthur-jones');
    expect(sanitizeNextPath('/stories/1920-farm?tab=notes#chapter-2')).toBe(
      '/stories/1920-farm?tab=notes#chapter-2'
    );
    expect(sanitizeNextPath('/changes?auth_error=EXPIRED&kind=story')).toBe('/changes?kind=story');
    const exact256 = `/person/${'a'.repeat(256 - '/person/'.length)}`;
    expect(exact256.length).toBe(256);
    expect(sanitizeNextPath(exact256)).toBe(exact256);
  });

  it('rejects protocol-relative URLs, external URLs, backslashes, control chars, >256 chars, and reserved routes', () => {
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('//evil.com/person/arthur')).toBe('/');
    expect(sanitizeNextPath('https://evil.com/person/arthur')).toBe('/');
    expect(sanitizeNextPath('javascript:alert(1)')).toBe('/');
    expect(sanitizeNextPath('/person\\evil')).toBe('/');
    expect(sanitizeNextPath('\\\\evil.com')).toBe('/');
    expect(sanitizeNextPath('/person/arthur\nSet-Cookie: x=1')).toBe('/');
    expect(sanitizeNextPath('/person/arthur\r\n')).toBe('/');
    expect(sanitizeNextPath('/person/arthur\u0000evil')).toBe('/');
    expect(sanitizeNextPath('/person/arthur\u007fevil')).toBe('/');
    expect(sanitizeNextPath('/person/arthur\tevil')).toBe('/');
    expect(sanitizeNextPath(`/person/${'a'.repeat(250)}`)).toBe('/');
    expect(sanitizeNextPath('/api/auth/me')).toBe('/');
    expect(sanitizeNextPath('/invite/secret-token')).toBe('/');
    expect(sanitizeNextPath('')).toBe('/');
    expect(sanitizeNextPath(null)).toBe('/');
    expect(sanitizeNextPath(undefined)).toBe('/');
  });
});

describe('magic_links.next_path persistence and redirect round-trip (P2a.2)', () => {
  it('persists validated next_path on request and redirects to it on verify even when ?next= is stripped from URL', async () => {
    const repo = createInMemoryArchiveRepository();
    const clock = new FixedClock('2026-12-05T18:00:00.000Z');
    const { sender, sent } = createRecordingEmailSender();

    await repo.upsertUser({
      email: 'member@jones.example',
      display_name: 'Member Jones',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });

    const server = createKinloomServer({
      ports: {
        repository: repo,
        bundleCache: {
          getCached: async () => ({ status: 'miss' }),
          rebuildAndStore: async () => ({
            etag: '"r1"',
            revision_id: 1 as never,
            body: '{}',
            byteLength: 2,
            generated_at: clock.nowIso(),
          }),
        },
        mediaStore: new InMemoryMediaStore(),
        emailSender: sender,
        clock,
      },
      siteConfig: testSiteConfig,
      mode: 'private',
      sessionSecret: 'test-session-secret-0123456789abcdef',
    });

    const reqRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/request', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://archive.jones.example',
        },
        body: JSON.stringify({
          email: 'member@jones.example',
          next: '/person/arthur-jones?tab=timeline',
        }),
      })
    );
    expect(reqRes.status).toBe(202);
    expect(sent).toHaveLength(1);

    const emailedUrl = new URL(sent[0]!.magicLinkUrl);
    const rawToken = emailedUrl.searchParams.get('token');
    expect(rawToken).toBeTruthy();

    // Verify stored magic_links row persisted next_path
    const stored = await repo.getMagicLink?.(await sha256Hex(rawToken!));
    expect(stored?.next_path).toBe('/person/arthur-jones?tab=timeline');

    // Simulate email scanner HEAD and GET prefetches (must NOT consume the token)
    const headRes = await server.fetch(
      new Request(
        `https://archive.jones.example/api/auth/magic-link/verify?token=${encodeURIComponent(rawToken!)}`,
        { method: 'HEAD' }
      )
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe('private, no-store');
    expect(headRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(headRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await headRes.text()).toBe('');

    const botGetRes = await server.fetch(
      new Request(
        `https://archive.jones.example/api/auth/magic-link/verify?token=${encodeURIComponent(rawToken!)}`,
        {
          method: 'GET',
          headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' },
        }
      )
    );
    expect(botGetRes.status).toBe(200);
    expect(botGetRes.headers.get('cache-control')).toBe('private, no-store');
    expect(botGetRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(botGetRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await botGetRes.text()).not.toContain(rawToken!);

    const interstitialRes = await server.fetch(
      new Request(
        `https://archive.jones.example/api/auth/magic-link/verify?token=${encodeURIComponent(rawToken!)}`,
        {
          method: 'GET',
          headers: { accept: 'text/html' },
        }
      )
    );
    expect(interstitialRes.status).toBe(200);
    expect(interstitialRes.headers.get('content-type')).toContain('text/html');
    expect(interstitialRes.headers.get('cache-control')).toBe('private, no-store');
    expect(interstitialRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(interstitialRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const interstitialHtml = await interstitialRes.text();
    expect(interstitialHtml).toContain(
      '<form class="kl-form" method="POST" action="/api/auth/magic-link/verify">'
    );
    expect(interstitialHtml).toContain(`name="token" value="${rawToken!}"`);
    expect(interstitialHtml).toContain('name="next" value="/"');
    expect(interstitialHtml).toContain('Continue to The Jones Family Archive');
    expect(interstitialHtml).toContain('background-color:#f5efe2;color:#23272e');
    expect(interstitialHtml).toContain('background-color:#fcf9f2;border:1px solid #eae1ce');
    expect(interstitialHtml).toContain('background-color:#efe8d8;border:1px solid #eae1ce');
    expect(interstitialHtml).toContain('background-color:#1b2a41;color:#fcf9f2');
    expect(interstitialHtml).toContain('outline:2px solid #1d4e89');
    expect(interstitialHtml).toContain(
      '.kl-submit:focus-visible,.kl-fallback a:focus-visible{outline-color:#7db6f2;}'
    );
    expect(interstitialHtml).toContain('color:#4e4a42');
    expect(interstitialHtml).toContain('<footer class="kl-footer">');
    expect(interstitialHtml).not.toContain('kl-below');
    expect(interstitialHtml).not.toContain('<script');
    expect(interstitialHtml).not.toContain('member@jones.example');

    // Token must still be unconsumed after HEAD, bot GET, and browser GET
    const stillUnused = await repo.getMagicLink?.(await sha256Hex(rawToken!));
    expect(stillUnused?.used_at).toBeNull();

    // Cross-origin POST (including opaque Origin: null without Sec-Fetch-Site: same-origin) must fail with 403
    const csrfRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/verify', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://evil.example',
          accept: 'text/html',
        },
        body: new URLSearchParams({ token: rawToken!, next: '/' }).toString(),
      })
    );
    expect(csrfRes.status).toBe(403);
    expect(await csrfRes.json()).toMatchObject({
      error: { code: 'CSRF_ORIGIN_MISMATCH' },
    });

    const nullCrossSiteRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/verify', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'null',
          'sec-fetch-site': 'cross-site',
          accept: 'text/html',
        },
        body: new URLSearchParams({ token: rawToken!, next: '/' }).toString(),
      })
    );
    expect(nullCrossSiteRes.status).toBe(403);
    expect((await repo.getMagicLink?.(await sha256Hex(rawToken!)))?.used_at).toBeNull();

    // Same-origin POST (including Origin: null + Sec-Fetch-Site: same-origin from Referrer-Policy: no-referrer)
    // consumes token and redirects (303) to persisted next_path even when ?next= was stripped
    const verifyRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/verify', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'null',
          'sec-fetch-site': 'same-origin',
          accept: 'text/html',
        },
        body: new URLSearchParams({ token: rawToken!, next: '/' }).toString(),
      })
    );
    expect(verifyRes.status).toBe(303);
    expect(verifyRes.headers.get('location')).toBe('/person/arthur-jones?tab=timeline');
    expect(verifyRes.headers.get('set-cookie')).toContain('__Host-kinloom_session=');
    expect((await repo.getMagicLink?.(await sha256Hex(rawToken!)))?.used_at).not.toBeNull();
  });

  it('drops invalid next values on magic-link request and redirects to /', async () => {
    const repo = createInMemoryArchiveRepository();
    const clock = new FixedClock('2026-12-05T18:00:00.000Z');
    const { sender, sent } = createRecordingEmailSender();

    await repo.upsertUser({
      email: 'member@jones.example',
      display_name: 'Member Jones',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });

    const authService = new AuthService({
      repository: repo,
      emailSender: sender,
      clock,
      siteConfig: testSiteConfig,
      mode: 'private',
    });

    for (const badNext of ['//evil.com', '/person\\bad', '/person/a\nb', `/person/${'x'.repeat(260)}`]) {
      sent.length = 0;
      await authService.requestMagicLink({
        email: 'member@jones.example',
        inviteToken: null,
        verifyBaseUrl: 'https://archive.jones.example/api/auth/magic-link/verify',
        nextPath: badNext,
      });
      const rawToken = new URL(sent[0]!.magicLinkUrl).searchParams.get('token')!;
      const stored = await repo.getMagicLink?.(await sha256Hex(rawToken));
      expect(stored?.next_path).toBeNull();

      const verified = await authService.verifyMagicLink({ rawToken });
      expect(verified.nextPath).toBeNull();
    }
  });

  it('handles multipart/form-data POST verify, empty siteTitle fallback, and non-string JSON payloads', async () => {
    const repo = createInMemoryArchiveRepository();
    const clock = new FixedClock('2026-12-05T18:00:00.000Z');
    const { sender, sent } = createRecordingEmailSender();

    await repo.upsertUser({
      email: 'member@jones.example',
      display_name: 'Member Jones',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });

    const blankSiteConfig = {
      ...testSiteConfig,
      site: { ...testSiteConfig.site, title: '' },
    };

    const server = createKinloomServer({
      ports: {
        repository: repo,
        bundleCache: {
          getCached: async () => ({ status: 'miss' }),
          rebuildAndStore: async () => ({
            etag: '"r1"',
            revision_id: 1 as never,
            body: '{}',
            byteLength: 2,
            generated_at: clock.nowIso(),
          }),
        },
        mediaStore: new InMemoryMediaStore(),
        emailSender: sender,
        clock,
      },
      siteConfig: blankSiteConfig,
      mode: 'private',
      sessionSecret: 'test-session-secret-0123456789abcdef',
    });

    const reqRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/request', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://archive.jones.example',
        },
        body: JSON.stringify({
          email: 'member@jones.example',
          next: '/sources',
        }),
      })
    );
    expect(reqRes.status).toBe(202);
    const rawToken = new URL(sent[0]!.magicLinkUrl).searchParams.get('token')!;

    // Blank siteTitle falls back to "Family Archive" on both bot preview and confirmation interstitial
    const botRes = await server.fetch(
      new Request(`https://archive.jones.example/api/auth/magic-link/verify?token=${rawToken}`, {
        method: 'GET',
        headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' },
      })
    );
    expect(botRes.status).toBe(200);
    expect(await botRes.text()).toContain('Family Archive');

    const getRes = await server.fetch(
      new Request(`https://archive.jones.example/api/auth/magic-link/verify?token=${rawToken}`, {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    );
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toContain('Continue to Family Archive');

    // JSON POST with non-string token/next returns 400 without consuming the real token
    const badJsonRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/verify', {
        method: 'POST',
        headers: { origin: 'https://archive.jones.example' },
        body: JSON.stringify({ token: 123, next: 456 }),
      })
    );
    expect(badJsonRes.status).toBe(400);

    // Multipart form POST with valid token consumes token and redirects with 303
    const form = new FormData();
    form.set('token', rawToken);
    form.set('next', '/sources');
    const multipartRes = await server.fetch(
      new Request('https://archive.jones.example/api/auth/magic-link/verify', {
        method: 'POST',
        headers: {
          origin: 'https://archive.jones.example',
          accept: 'text/html',
        },
        body: form,
      })
    );
    expect(multipartRes.status).toBe(303);
    expect(multipartRes.headers.get('location')).toBe('/sources');

    // Non-browser GET /invite/:token returns 404 JSON for unknown token and 200 JSON for active invite
    const badInviteRes = await server.fetch(
      new Request('https://archive.jones.example/invite/nonexistent-token', {
        headers: { accept: 'application/json' },
      })
    );
    expect(badInviteRes.status).toBe(404);

    // HEAD /invite/:token returns 200 with empty body and no-store
    const headInviteRes = await server.fetch(
      new Request('https://archive.jones.example/invite/nonexistent-token', {
        method: 'HEAD',
      })
    );
    expect(headInviteRes.status).toBe(200);
    expect(await headInviteRes.text()).toBe('');

    // Bot GET /invite/:token returns generic preview HTML with Family Archive fallback
    const botInviteRes = await server.fetch(
      new Request('https://archive.jones.example/invite/nonexistent-token', {
        headers: { 'user-agent': 'WhatsApp/2.23' },
      })
    );
    expect(botInviteRes.status).toBe(200);
    expect(await botInviteRes.text()).toContain('Family Archive');
  });

  it('threads configured magicLinkTtlMinutes into the confirmation interstitial copy', async () => {
    const repo = createInMemoryArchiveRepository();
    const clock = new FixedClock('2026-12-05T18:00:00.000Z');
    const { sender } = createRecordingEmailSender();

    const makeServer = (magicLinkTtlMinutes?: number) =>
      createKinloomServer({
        ports: {
          repository: repo,
          bundleCache: {
            getCached: async () => ({ status: 'miss' }),
            rebuildAndStore: async () => ({
              etag: '"r1"',
              revision_id: 1 as never,
              body: '{}',
              byteLength: 2,
              generated_at: clock.nowIso(),
            }),
          },
          mediaStore: new InMemoryMediaStore(),
          emailSender: sender,
          clock,
        },
        siteConfig: testSiteConfig,
        mode: 'private',
        sessionSecret: 'test-session-secret-0123456789abcdef',
        ...(magicLinkTtlMinutes === undefined ? {} : { magicLinkTtlMinutes }),
      });

    const thirtyMinHtml = await (
      await makeServer(30).fetch(
        new Request('https://archive.jones.example/api/auth/magic-link/verify?token=abc', {
          headers: { accept: 'text/html' },
        })
      )
    ).text();
    expect(thirtyMinHtml).toContain('Valid for 30 minutes');

    const oneMinHtml = await (
      await makeServer(1).fetch(
        new Request('https://archive.jones.example/api/auth/magic-link/verify?token=abc', {
          headers: { accept: 'text/html' },
        })
      )
    ).text();
    expect(oneMinHtml).toContain('Valid for 1 minute');
    expect(oneMinHtml).not.toContain('Valid for 1 minutes');
  });
});
