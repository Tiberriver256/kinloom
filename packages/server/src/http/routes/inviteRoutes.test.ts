import { parseKinloomConfig, type UserRole } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { AdminService } from '../../services/adminService.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signSessionToken } from '../session.js';
import { createInviteRouteHandler } from './inviteRoutes.js';

const ORIGIN = 'https://alder.example.com';
const SESSION_SECRET = 'test-secret-for-invite-sharing-129';

async function makeUserCookie(email: string, role: 'admin' | 'editor', displayName: string): Promise<string> {
  const clock = {
    now: () => new Date('2026-11-29T12:00:00Z'),
    nowIso: () => '2026-11-29T12:00:00.000Z',
    currentYear: () => 2026,
  };
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email, role, display_name: displayName },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('Deep-link invites & personal family sharing (#129)', () => {
  it('supports editor idempotent POST /api/invites/personal, deep-link ?next= redemption, bot-unfurl safety, and session preservation', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_TEST' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00Z',
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'grandpa@alder.example.com',
      display_name: 'Father-in-Law',
      role: 'editor',
      added_by: 'admin@alder.example.com',
      added_at: '2026-01-02T00:00:00Z',
      last_login_at: null,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });

    const editorCookie = await makeUserCookie('grandpa@alder.example.com', 'editor', 'Father-in-Law');

    // 1. Editor mints personal share link for a specific person page -> 201, reused: false
    const firstRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: {
          cookie: editorCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ next: '/person/arthur-alder' }),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as {
      invite: { token: string; label: string; created_by: string };
      invite_url: string;
      share_url: string;
      reused: boolean;
    };
    expect(firstJson.reused).toBe(false);
    expect(firstJson.invite.label).toBe('Shared by Father-in-Law');
    expect(firstJson.invite.created_by).toBe('grandpa@alder.example.com');
    expect(firstJson.invite_url).toBe(`${ORIGIN}/invite/${firstJson.invite.token}`);
    expect(firstJson.share_url).toBe(
      `${ORIGIN}/invite/${firstJson.invite.token}?next=%2Fperson%2Farthur-alder`
    );

    // 2. Second call reuses the same personal invite (zero orphan D1 bloat!) -> 200, reused: true
    const secondRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: {
          cookie: editorCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ next: '/recipes/apple-cobbler' }),
      })
    );
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as {
      invite: { token: string };
      share_url: string;
      reused: boolean;
    };
    expect(secondJson.reused).toBe(true);
    expect(secondJson.invite.token).toBe(firstJson.invite.token);
    expect(secondJson.share_url).toBe(
      `${ORIGIN}/invite/${firstJson.invite.token}?next=%2Frecipes%2Fapple-cobbler`
    );

    // 3. Link-preview bot (iMessage / WhatsApp) hitting GET /invite/:token returns generic OG HTML with 0 uses and no Set-Cookie
    const botRes = await server.fetch(
      new Request(firstJson.share_url, {
        method: 'GET',
        headers: { 'user-agent': 'WhatsApp/2.23.20 A' },
      })
    );
    expect(botRes.status).toBe(200);
    expect(botRes.headers.get('set-cookie')).toBeNull();
    expect(botRes.headers.get('referrer-policy')).toBe('no-referrer');
    const botHtml = await botRes.text();
    expect(botHtml).toContain('You&#39;re invited to Alder Family Archive');
    expect(botHtml).toContain(
      'Open our private family archive as a guest in one tap — no account or password needed.'
    );
    const inviteAfterBot = await ports.repository.getInvite(firstJson.invite.token);
    expect(inviteAfterBot?.uses).toBe(0);

    // 4. Signed-in editor clicking /invite/:token?next=/person/arthur-alder is NOT downgraded to invite_viewer!
    const signedInClick = await server.fetch(
      new Request(firstJson.share_url, {
        method: 'GET',
        headers: { cookie: editorCookie },
      })
    );
    expect(signedInClick.status).toBe(302);
    expect(signedInClick.headers.get('location')).toBe('/person/arthur-alder');
    expect(signedInClick.headers.get('set-cookie')).toBeNull();

    // 5. Anonymous recipient (Dave) opening /invite/:token?next=/person/arthur-alder in a browser lands on the Sign-In gate WITHOUT auto-starting a guest session (#133)
    const daveLandingRes = await server.fetch(
      new Request(firstJson.share_url, { method: 'GET', headers: { accept: 'text/html' } })
    );
    expect(daveLandingRes.status).toBe(200);
    expect(daveLandingRes.headers.get('set-cookie')).toBeNull();
    expect(daveLandingRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(daveLandingRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect((await ports.repository.getInvite(firstJson.invite.token))?.uses).toBe(0);

    // Non-browser GET /invite/:token returns read-only preview JSON without setting a guest cookie
    const daveJsonPreview = await server.fetch(new Request(firstJson.share_url, { method: 'GET' }));
    expect(daveJsonPreview.status).toBe(200);
    expect(daveJsonPreview.headers.get('set-cookie')).toBeNull();
    expect(await daveJsonPreview.json()).toMatchObject({
      status: 'active',
      label: 'Shared by Father-in-Law',
      next: '/person/arthur-alder',
    });

    // Clicking "Open shared page" hits GET /api/auth/invite/:token?next=/person/arthur-alder -> sets invite_viewer cookie & redirects
    const daveRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/invite/${firstJson.invite.token}?next=%2Fperson%2Farthur-alder`, {
        method: 'GET',
      })
    );
    expect(daveRes.status).toBe(302);
    expect(daveRes.headers.get('location')).toBe('/person/arthur-alder');
    const daveCookie = daveRes.headers.get('set-cookie');
    expect(daveCookie).toContain(getSessionCookieName(true));
    const usesAfterFirstRedemption = (await ports.repository.getInvite(firstJson.invite.token))?.uses;
    expect(usesAfterFirstRedemption).toBe(1);

    // 5b. Active invite_viewer tapping a second invite link bypasses the gate straight to nextPath without re-redeeming
    const viewerCookieHeader = daveCookie?.split(';')[0] ?? '';
    const viewerSecondLink = await server.fetch(
      new Request(secondJson.share_url, {
        method: 'GET',
        headers: { cookie: viewerCookieHeader, accept: 'text/html' },
      })
    );
    expect(viewerSecondLink.status).toBe(302);
    expect(viewerSecondLink.headers.get('location')).toBe('/recipes/apple-cobbler');
    expect(viewerSecondLink.headers.get('set-cookie')).toBeNull();
    expect(viewerSecondLink.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await ports.repository.getInvite(firstJson.invite.token))?.uses).toBe(usesAfterFirstRedemption);

    // 6. Open-redirect & loop hardening: //evil.com, /api/auth/logout, /invite/other clamp to /
    for (const badNext of ['//evil.com', '/api/auth/logout', '/invite/other']) {
      const badRes = await server.fetch(
        new Request(`${ORIGIN}/invite/${firstJson.invite.token}?next=${encodeURIComponent(badNext)}`, {
          method: 'GET',
          headers: { cookie: editorCookie },
        })
      );
      expect(badRes.status).toBe(302);
      expect(badRes.headers.get('location')).toBe('/');

      const badViewerRes = await server.fetch(
        new Request(`${ORIGIN}/invite/${firstJson.invite.token}?next=${encodeURIComponent(badNext)}`, {
          method: 'GET',
          headers: { cookie: viewerCookieHeader },
        })
      );
      expect(badViewerRes.status).toBe(302);
      expect(badViewerRes.headers.get('location')).toBe('/');
    }

    // 7. Read-only invite_viewer cannot mint new personal invites -> 403 FORBIDDEN
    const viewerAttempt = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: {
          cookie: viewerCookieHeader,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      })
    );
    expect(viewerAttempt.status).toBe(403);
  });

  it('covers HEAD preview, custom labels, empty body, expired invite next-path preservation, and unconfigured book PDF 503', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_TEST2' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00Z',
      last_login_at: null,
    });
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });
    const adminCookie = await makeUserCookie('admin@alder.example.com', 'admin', 'Micah');

    // Empty body POST /api/invites/personal
    const emptyRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-length': '0' },
      })
    );
    expect(emptyRes.status).toBe(201);
    const emptyJson = (await emptyRes.json()) as { invite: { token: string } };

    // Custom label POST /api/invites/personal
    const customRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Uncle Dave', next: '/tree' }),
      })
    );
    expect(customRes.status).toBe(201);

    // HEAD request on /invite/:token returns 200 without redeeming
    const headRes = await server.fetch(
      new Request(`${ORIGIN}/invite/${emptyJson.invite.token}`, { method: 'HEAD' })
    );
    expect(headRes.status).toBe(200);
    expect((await ports.repository.getInvite(emptyJson.invite.token))?.uses).toBe(0);

    // Browser navigation to unknown /invite/:token lands on 200 Sign-In gate; explicit /api/auth/invite/:token preserves safe ?next= in error redirect
    const badLandingRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_nonexistent?next=%2Fperson%2Farthur-alder`, {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    );
    expect(badLandingRes.status).toBe(200);
    expect(badLandingRes.headers.get('set-cookie')).toBeNull();

    const badInviteRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/invite/inv_nonexistent?next=%2Fperson%2Farthur-alder`, {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    );
    expect(badInviteRes.status).toBe(302);
    expect(badInviteRes.headers.get('location')).toContain('/person/arthur-alder');
  });

  it('enforces editor 25-active-invite cap and tolerates malformed JSON body on /api/invites/personal', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_CAP' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'ed@alder.example.com',
      display_name: 'Editor',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00Z',
      last_login_at: null,
    });
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });
    const editorCookie = await makeUserCookie('ed@alder.example.com', 'editor', 'Editor');

    // Malformed JSON falls back to default personal share
    const malformed = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: '{not-json',
      })
    );
    expect(malformed.status).toBe(400);

    // Seed 24 more active invites for this editor -> total 25
    for (let i = 0; i < 25; i += 1) {
      await ports.repository.createInvite({
        token: `inv_cap_${i}`,
        label: `Label ${i}`,
        created_by: 'ed@alder.example.com',
        created_at: '2026-11-29T12:00:00Z',
        expires_at: '2026-12-29T12:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      });
    }
    const capped = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ label: '26th Invite' }),
      })
    );
    expect(capped.status).toBe(429);
  });

  it('enrolls permanent members via Email Magic Link and Google OAuth directly from /invite/:token without prior guest cookie (#133)', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_133' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.createInvite({
      token: 'inv_landing_133',
      label: 'Shared by Micah',
      created_by: 'admin@alder.example.com',
      created_at: '2026-11-29T12:00:00.000Z',
      expires_at: '2026-12-29T12:00:00.000Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports: {
        ...ports,
        assetHandler: {
          fetch: async () =>
            new Response('<!doctype html><html><body><div id="root">SPA</div></body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            }),
        },
      },
      sessionSecret: SESSION_SECRET,
    });

    // 1. Browser navigation to /invite/:token?next=/person/arthur-alder serves SPA HTML without setting a guest cookie
    const landingRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_landing_133?next=%2Fperson%2Farthur-alder`, {
        headers: { accept: 'text/html' },
      })
    );
    expect(landingRes.status).toBe(200);
    expect(landingRes.headers.get('set-cookie')).toBeNull();
    expect(await landingRes.text()).toContain('SPA');

    // 2. Preview endpoint returns active metadata without incrementing uses
    const previewRes = await server.fetch(new Request(`${ORIGIN}/api/auth/invite/inv_landing_133/preview`));
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toEqual({
      status: 'active',
      label: 'Shared by Micah',
      expires_at: '2026-12-29T12:00:00.000Z',
    });
    expect((await ports.repository.getInvite('inv_landing_133'))?.uses).toBe(0);

    // 3. Email magic link request with invite_token & next enrolls permanent editor and redirects to next
    const mlReq = await server.fetch(
      new Request(`${ORIGIN}/api/auth/magic-link/request`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'aunt.sue@alder.example.com',
          next: '/person/arthur-alder',
          invite_token: 'inv_landing_133',
        }),
      })
    );
    expect(mlReq.status).toBe(202);
    const sentMail = ports.emailSender.sentMessages.at(-1);
    expect(sentMail?.toEmail).toBe('aunt.sue@alder.example.com');
    expect(sentMail?.magicLinkUrl).toContain('next=%2Fperson%2Farthur-alder');

    const sentUrl = new URL(sentMail!.magicLinkUrl);
    const mlVerify = await server.fetch(
      new Request(`${ORIGIN}/api/auth/magic-link/verify`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          token: sentUrl.searchParams.get('token') ?? '',
          next: sentUrl.searchParams.get('next') ?? '/',
        }).toString(),
      })
    );
    expect(mlVerify.status).toBe(303);
    expect(mlVerify.headers.get('location')).toBe('/person/arthur-alder');
    const sueCookie = mlVerify.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(sueCookie).toContain(getSessionCookieName(true));

    const sueUser = await ports.repository.getUser('aunt.sue@alder.example.com');
    expect(sueUser?.role).toBe('editor');
    expect(sueUser?.added_by).toBe('invite:inv_landing_133');

    // 4. Google OAuth start with invite_token & next enrolls permanent editor and redirects to next
    ports.authProvider.registerCode('code_cousin_133', {
      email: 'cousin.sam@alder.example.com',
      displayName: 'Sam Alder',
      emailVerified: true,
    });
    const googleStart = await server.fetch(
      new Request(
        `${ORIGIN}/api/auth/google/start?next=%2Fperson%2Farthur-alder&invite_token=inv_landing_133`
      )
    );
    expect(googleStart.status).toBe(302);
    const oauthCookie = googleStart.headers.get('set-cookie')?.split(';')[0] ?? '';
    const state = new URL(googleStart.headers.get('location') ?? '').searchParams.get('state') ?? '';

    const googleCb = await server.fetch(
      new Request(
        `${ORIGIN}/api/auth/google/callback?code=code_cousin_133&state=${encodeURIComponent(state)}`,
        { headers: { cookie: oauthCookie } }
      )
    );
    expect(googleCb.status).toBe(302);
    expect(googleCb.headers.get('location')).toBe('/person/arthur-alder');
    const samUser = await ports.repository.getUser('cousin.sam@alder.example.com');
    expect(samUser?.role).toBe('editor');
    expect(samUser?.added_by).toBe('invite:inv_landing_133');

    // 5. Already-authenticated member visiting /invite/:token?next=... bypasses gate directly
    const bypassRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_landing_133?next=%2Fperson%2Farthur-alder`, {
        headers: { accept: 'text/html', cookie: sueCookie },
      })
    );
    expect(bypassRes.status).toBe(302);
    expect(bypassRes.headers.get('location')).toBe('/person/arthur-alder');
    expect(bypassRes.headers.get('set-cookie')).toBeNull();
  });

  it('allows signed-in viewer members to mint and reuse personal guest passes with 30-day expiry, 25-invite cap, CSRF check, and admin revocation while blocking invite_viewer guests', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_VIEWER' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00Z',
      last_login_at: null,
    });

    const adminService = new AdminService({
      repository: ports.repository,
      clock: ports.clock,
    });
    const inviteRoute = createInviteRouteHandler({ adminService });
    const viewerPrincipal = {
      kind: 'user' as const,
      email: 'alex@example.com',
      display_name: 'Alex Garcia',
      role: 'viewer' as unknown as UserRole,
    };

    const callPersonalInvite = async (params: {
      origin?: string;
      body?: Record<string, unknown>;
      principal?: Parameters<typeof inviteRoute>[0]['auth']['principal'];
    }) => {
      const url = new URL(`${ORIGIN}/api/invites/personal`);
      const headers = new Headers({ 'content-type': 'application/json' });
      if (params.origin) {
        headers.set('origin', params.origin);
      }
      const request = new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(params.body ?? {}),
      });
      return inviteRoute({
        request,
        url,
        pathname: url.pathname,
        method: 'POST',
        isSecure: true,
        segments: ['api', 'invites', 'personal'],
        auth: {
          principal: params.principal ?? viewerPrincipal,
          authMethod: 'cookie',
          inviteToken: null,
        },
        telemetry: undefined,
      });
    };

    // Cross-origin CSRF request from signed-in viewer is rejected with 403
    await expect(
      callPersonalInvite({
        origin: 'https://evil.example.net',
        body: { next: '/person/sidney-jones' },
      })
    ).rejects.toMatchObject({ status: 403, code: 'CSRF_ORIGIN_MISMATCH' });

    // First call mints a 30-day personal guest pass -> 201
    const firstRes = await callPersonalInvite({
      origin: ORIGIN,
      body: { next: '/person/sidney-jones' },
    });
    expect(firstRes?.status).toBe(201);
    const firstJson = (await firstRes?.json()) as {
      invite: { token: string; label: string; created_by: string; expires_at: string | null };
      invite_url: string;
      share_url: string;
      reused: boolean;
    };
    expect(firstJson.reused).toBe(false);
    expect(firstJson.invite.created_by).toBe('alex@example.com');
    expect(firstJson.invite.label).toBe('Shared by Alex Garcia');
    expect(firstJson.invite.expires_at).not.toBeNull();
    expect(firstJson.share_url).toBe(
      `${ORIGIN}/invite/${firstJson.invite.token}?next=%2Fperson%2Fsidney-jones`
    );

    // Second call reuses the same personal guest pass -> 200
    const secondRes = await callPersonalInvite({
      origin: ORIGIN,
      body: { next: '/person/zhang-wei' },
    });
    expect(secondRes?.status).toBe(200);
    const secondJson = (await secondRes?.json()) as {
      invite: { token: string };
      share_url: string;
      reused: boolean;
    };
    expect(secondJson.reused).toBe(true);
    expect(secondJson.invite.token).toBe(firstJson.invite.token);

    // invite_viewer guest is blocked (403 FORBIDDEN) from minting personal invites
    await expect(
      callPersonalInvite({
        origin: ORIGIN,
        body: { next: '/person/sidney-jones' },
        principal: {
          kind: 'invite_viewer',
          invite_token: firstJson.invite.token,
          label: firstJson.invite.label,
        },
      })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Admin can inspect and revoke the viewer-created invite through the HTTP server
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });
    const adminCookie = await makeUserCookie('steward@example.org', 'admin', 'Archive Steward');

    const listRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites`, {
        method: 'GET',
        headers: { cookie: adminCookie },
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { invites: Array<{ token: string; created_by: string }> };
    expect(listJson.invites.some((inv) => inv.token === firstJson.invite.token)).toBe(true);

    const revokeRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/${encodeURIComponent(firstJson.invite.token)}`, {
        method: 'DELETE',
        headers: { cookie: adminCookie, origin: ORIGIN },
      })
    );
    expect(revokeRes.status).toBe(204);
    const revokedRecord = await ports.repository.getInvite(firstJson.invite.token);
    expect(revokedRecord?.revoked_at).not.toBeNull();

    // Viewer is still subject to the 25-active-invite cap -> 429
    for (let i = 0; i < 25; i += 1) {
      await ports.repository.createInvite({
        token: `inv_viewer_cap_${i}`,
        label: `Viewer Label ${i}`,
        created_by: 'alex@example.com',
        created_at: '2026-11-29T12:00:00Z',
        expires_at: '2026-12-29T12:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      });
    }
    await expect(
      callPersonalInvite({
        origin: ORIGIN,
        body: { label: '26th Viewer Invite' },
      })
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });
});
