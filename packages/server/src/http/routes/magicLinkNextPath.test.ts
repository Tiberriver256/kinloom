import type { EmailSender, KinloomSiteConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { InMemoryArchiveRepository, InMemoryMediaStore } from '../../adapters/inMemory.js';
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
    const repo = new InMemoryArchiveRepository();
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

    // Simulate mobile in-app browser / email client stripping ?next= from verify URL
    const verifyRes = await server.fetch(
      new Request(
        `https://archive.jones.example/api/auth/magic-link/verify?token=${encodeURIComponent(rawToken!)}`,
        {
          method: 'GET',
          headers: { accept: 'text/html' },
        }
      )
    );
    expect(verifyRes.status).toBe(302);
    expect(verifyRes.headers.get('location')).toBe('/person/arthur-jones?tab=timeline');
    expect(verifyRes.headers.get('set-cookie')).toContain('__Host-kinloom_session=');
  });

  it('drops invalid next values on magic-link request and redirects to /', async () => {
    const repo = new InMemoryArchiveRepository();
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
});
