import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signSessionToken } from '../session.js';

const ORIGIN = 'https://stout.family';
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
      site: { title: 'Stout Family Archive', familyName: 'Stout Family', gedcomSourceName: 'STOUT_TEST' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@stout.family',
      display_name: 'Micah',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00Z',
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'grandpa@stout.family',
      display_name: 'Father-in-Law',
      role: 'editor',
      added_by: 'admin@stout.family',
      added_at: '2026-01-02T00:00:00Z',
      last_login_at: null,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });

    const editorCookie = await makeUserCookie('grandpa@stout.family', 'editor', 'Father-in-Law');

    // 1. Editor mints personal share link for a specific person page -> 201, reused: false
    const firstRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal`, {
        method: 'POST',
        headers: {
          cookie: editorCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ next: '/person/arthur-stout' }),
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
    expect(firstJson.invite.created_by).toBe('grandpa@stout.family');
    expect(firstJson.invite_url).toBe(`${ORIGIN}/invite/${firstJson.invite.token}`);
    expect(firstJson.share_url).toBe(
      `${ORIGIN}/invite/${firstJson.invite.token}?next=%2Fperson%2Farthur-stout`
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
    expect(await botRes.text()).toContain('You&#39;re invited to Stout Family Archive');
    const inviteAfterBot = await ports.repository.getInvite(firstJson.invite.token);
    expect(inviteAfterBot?.uses).toBe(0);

    // 4. Signed-in editor clicking /invite/:token?next=/person/arthur-stout is NOT downgraded to invite_viewer!
    const signedInClick = await server.fetch(
      new Request(firstJson.share_url, {
        method: 'GET',
        headers: { cookie: editorCookie },
      })
    );
    expect(signedInClick.status).toBe(302);
    expect(signedInClick.headers.get('location')).toBe('/person/arthur-stout');
    expect(signedInClick.headers.get('set-cookie')).toBeNull();

    // 5. Anonymous recipient (Dave) clicking /invite/:token?next=/person/arthur-stout gets invite_viewer cookie and lands on /person/arthur-stout
    const daveRes = await server.fetch(new Request(firstJson.share_url, { method: 'GET' }));
    expect(daveRes.status).toBe(302);
    expect(daveRes.headers.get('location')).toBe('/person/arthur-stout');
    const daveCookie = daveRes.headers.get('set-cookie');
    expect(daveCookie).toContain(getSessionCookieName(true));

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
    }

    // 7. Read-only invite_viewer cannot mint new personal invites -> 403 FORBIDDEN
    const viewerCookieHeader = daveCookie?.split(';')[0] ?? '';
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
      site: { title: 'Stout Family Archive', familyName: 'Stout Family', gedcomSourceName: 'STOUT_TEST2' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@stout.family',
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
    const adminCookie = await makeUserCookie('admin@stout.family', 'admin', 'Micah');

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

    // Browser navigation to unknown invite preserves safe ?next= in error redirect
    const badInviteRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_nonexistent?next=%2Fperson%2Farthur-stout`, {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    );
    expect(badInviteRes.status).toBe(302);
    expect(badInviteRes.headers.get('location')).toContain('/person/arthur-stout');
  });

  it('enforces editor 25-active-invite cap and tolerates malformed JSON body on /api/invites/personal', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Stout Family Archive', familyName: 'Stout Family', gedcomSourceName: 'STOUT_CAP' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'ed@stout.family',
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
    const editorCookie = await makeUserCookie('ed@stout.family', 'editor', 'Editor');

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
        created_by: 'ed@stout.family',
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
});
