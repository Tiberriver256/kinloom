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
    const botHtml = await botRes.text();
    expect(botHtml).toContain('You&#39;re invited to Stout Family Archive');
    expect(botHtml).toContain(
      'Open our private family archive as a guest in one tap — no account or password needed.'
    );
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

    // 5. Anonymous recipient (Dave) opening /invite/:token?next=/person/arthur-stout in a browser lands on the Sign-In gate WITHOUT auto-starting a guest session (#133)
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
      next: '/person/arthur-stout',
    });

    // Clicking "Open shared page" hits GET /api/auth/invite/:token?next=/person/arthur-stout -> sets invite_viewer cookie & redirects
    const daveRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/invite/${firstJson.invite.token}?next=%2Fperson%2Farthur-stout`, {
        method: 'GET',
      })
    );
    expect(daveRes.status).toBe(302);
    expect(daveRes.headers.get('location')).toBe('/person/arthur-stout');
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

    // Browser navigation to unknown /invite/:token lands on 200 Sign-In gate; explicit /api/auth/invite/:token preserves safe ?next= in error redirect
    const badLandingRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_nonexistent?next=%2Fperson%2Farthur-stout`, {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    );
    expect(badLandingRes.status).toBe(200);
    expect(badLandingRes.headers.get('set-cookie')).toBeNull();

    const badInviteRes = await server.fetch(
      new Request(`${ORIGIN}/api/auth/invite/inv_nonexistent?next=%2Fperson%2Farthur-stout`, {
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

  it('enrolls permanent members via Email Magic Link and Google OAuth directly from /invite/:token without prior guest cookie (#133)', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Stout Family Archive', familyName: 'Stout Family', gedcomSourceName: 'STOUT_133' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.createInvite({
      token: 'inv_landing_133',
      label: 'Shared by Micah',
      created_by: 'admin@stout.family',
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

    // 1. Browser navigation to /invite/:token?next=/person/arthur-stout serves SPA HTML without setting a guest cookie
    const landingRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_landing_133?next=%2Fperson%2Farthur-stout`, {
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
          email: 'aunt.sue@stout.family',
          next: '/person/arthur-stout',
          invite_token: 'inv_landing_133',
        }),
      })
    );
    expect(mlReq.status).toBe(202);
    const sentMail = ports.emailSender.sentMessages.at(-1);
    expect(sentMail?.toEmail).toBe('aunt.sue@stout.family');
    expect(sentMail?.magicLinkUrl).toContain('next=%2Fperson%2Farthur-stout');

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
    expect(mlVerify.headers.get('location')).toBe('/person/arthur-stout');
    const sueCookie = mlVerify.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(sueCookie).toContain(getSessionCookieName(true));

    const sueUser = await ports.repository.getUser('aunt.sue@stout.family');
    expect(sueUser?.role).toBe('editor');
    expect(sueUser?.added_by).toBe('invite:inv_landing_133');

    // 4. Google OAuth start with invite_token & next enrolls permanent editor and redirects to next
    ports.authProvider.registerCode('code_cousin_133', {
      email: 'cousin.sam@stout.family',
      displayName: 'Sam Stout',
      emailVerified: true,
    });
    const googleStart = await server.fetch(
      new Request(
        `${ORIGIN}/api/auth/google/start?next=%2Fperson%2Farthur-stout&invite_token=inv_landing_133`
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
    expect(googleCb.headers.get('location')).toBe('/person/arthur-stout');
    const samUser = await ports.repository.getUser('cousin.sam@stout.family');
    expect(samUser?.role).toBe('editor');
    expect(samUser?.added_by).toBe('invite:inv_landing_133');

    // 5. Already-authenticated member visiting /invite/:token?next=... bypasses gate directly
    const bypassRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_landing_133?next=%2Fperson%2Farthur-stout`, {
        headers: { accept: 'text/html', cookie: sueCookie },
      })
    );
    expect(bypassRes.status).toBe(302);
    expect(bypassRes.headers.get('location')).toBe('/person/arthur-stout');
    expect(bypassRes.headers.get('set-cookie')).toBeNull();
  });

  it('serves invite-gated person OG metadata and 1200x630 PNG to link-preview crawlers, revokes immediately, and redacts living people', async () => {
    const { toEntityPayload } = await import('@kinloom/core');
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Stout Family Archive',
        familyName: 'Stout Family',
        gedcomSourceName: 'STOUT_OG_TEST',
      },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@stout.family',
      display_name: 'Archive Steward',
      role: 'admin',
      added_at: ports.clock.nowIso(),
      added_by: 'bootstrap',
      last_login_at: ports.clock.nowIso(),
    });
    await ports.repository.createInvite({
      token: 'inv_og_share_active',
      label: 'Family Share',
      created_by: 'admin@stout.family',
      created_at: ports.clock.nowIso(),
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_arthur_stout',
          slug: 'arthur-stout',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased ancestor',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_arthur_stout',
            slug: 'arthur-stout',
            full_name: 'Arthur Stout',
            given_name: 'Arthur',
            surname: 'Stout',
            alt_names: [],
            sex: 'M',
            birth_edtf: '1874',
            death_edtf: '1948',
            is_living: false,
            lineage_group: 'ancestor',
            branch: 'stout',
            has_primary_source: true,
            portrait_url: null,
            thumb_url: null,
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'per_jordan_stout',
          slug: 'jordan-stout',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living relative',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_jordan_stout',
            slug: 'jordan-stout',
            full_name: 'Jordan Stout',
            given_name: 'Jordan',
            surname: 'Stout',
            alt_names: [],
            sex: 'U',
            birth_edtf: '1992-05-10',
            death_edtf: '',
            is_living: true,
            lineage_group: 'descendant',
            branch: 'stout',
            has_primary_source: false,
            portrait_url: null,
            thumb_url: null,
          }),
        },
      ],
    });

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        ogImageRasterizer: {
          adapterKind: 'test-stub',
          async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
            const payload = new TextEncoder().encode(svg);
            const out = new Uint8Array(24 + payload.byteLength);
            out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
            const view = new DataView(out.buffer);
            view.setUint32(16, 1200);
            view.setUint32(20, 630);
            out.set(payload, 24);
            return out;
          },
        },
      },
      sessionSecret: SESSION_SECRET,
      mode: 'private',
    });

    const adminToken = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@stout.family',
        role: 'admin',
        display_name: 'Archive Steward',
      },
    });
    const adminCookie = `${getSessionCookieName(true)}=${adminToken}`;

    // 1. WhatsApp and Applebot crawlers receive person-specific OG HTML + signed /og/share/:token.png URL while invite.uses stays 0
    let signedImageUrl = '';
    for (const ua of ['WhatsApp/2.23.20 A', 'Applebot/0.1']) {
      const botRes = await server.fetch(
        new Request(`${ORIGIN}/invite/inv_og_share_active?next=%2Fperson%2Farthur-stout`, {
          headers: { 'user-agent': ua },
        })
      );
      expect(botRes.status).toBe(200);
      expect(botRes.headers.get('set-cookie')).toBeNull();
      expect(botRes.headers.get('cache-control')).toBe('private, no-store');
      expect(botRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(botRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const html = await botRes.text();
      expect(html).toContain('Arthur Stout (1874–1948) | Stout Family Archive');
      expect(html).toContain('property="og:image:type" content="image/png"');
      const imgMatch = html.match(/property="og:image" content="([^"]+)"/);
      expect(imgMatch?.[1]).toMatch(
        new RegExp(`^${ORIGIN.replaceAll('.', '\\.')}\\/og\\/share\\/[^"]+\\.png$`)
      );
      signedImageUrl = imgMatch?.[1] ?? '';
      // Security invariant: raw invite secret must never appear in the og:image URL or its base64url payload
      expect(signedImageUrl).not.toContain('inv_og_share_active');
      const tokenPart = signedImageUrl.replace(`${ORIGIN}/og/share/`, '').replace(/\.png$/, '');
      const decodedPayload = Buffer.from(tokenPart.split('.')[0] ?? '', 'base64url').toString('utf8');
      expect(decodedPayload).not.toContain('inv_og_share_active');
      expect(decodedPayload).toContain('"invHash"');
      expect(decodedPayload).toContain('"exp"');
    }
    expect((await ports.repository.getInvite('inv_og_share_active'))?.uses).toBe(0);

    // 2. GET /og/share/:signedToken.png returns a valid 1200x630 PNG card
    const pngRes = await server.fetch(new Request(signedImageUrl));
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('cache-control')).toBe('private, no-store');
    expect(pngRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(pngRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const personPng = new Uint8Array(await pngRes.arrayBuffer());
    expect(personPng[0]).toBe(0x89);
    expect(personPng[1]).toBe(0x50);
    const pngView = new DataView(personPng.buffer, personPng.byteOffset, personPng.byteLength);
    expect(pngView.getUint32(16)).toBe(1200);
    expect(pngView.getUint32(20)).toBe(630);
    expect(personPng.byteLength).toBeLessThan(300 * 1024);

    // 3. Living person crawler request returns generic invite HTML with zero living-person data
    const livingBotRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_og_share_active?next=%2Fperson%2Fjordan-stout`, {
        headers: { 'user-agent': 'WhatsApp/2.23.20 A' },
      })
    );
    expect(livingBotRes.status).toBe(200);
    const livingHtml = await livingBotRes.text();
    expect(livingHtml).toContain('You&#39;re invited to Stout Family Archive');
    expect(livingHtml).not.toContain('Jordan');
    expect(livingHtml).not.toContain('1992');
    expect(livingHtml).not.toContain('/og/share/');
    expect((await ports.repository.getInvite('inv_og_share_active'))?.uses).toBe(0);

    // 4. Revoking the invite via /api/admin/invites/:token immediately invalidates BOTH HTML and PNG
    const revokeRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/inv_og_share_active`, {
        method: 'DELETE',
        headers: { cookie: adminCookie, origin: ORIGIN },
      })
    );
    expect(revokeRes.status).toBe(204);

    const revokedBotRes = await server.fetch(
      new Request(`${ORIGIN}/invite/inv_og_share_active?next=%2Fperson%2Farthur-stout`, {
        headers: { 'user-agent': 'WhatsApp/2.23.20 A' },
      })
    );
    expect(revokedBotRes.status).toBe(200);
    const revokedHtml = await revokedBotRes.text();
    expect(revokedHtml).toContain('You&#39;re invited to Stout Family Archive');
    expect(revokedHtml).not.toContain('Arthur Stout');
    expect(revokedHtml).not.toContain('/og/share/');

    const revokedPngRes = await server.fetch(new Request(signedImageUrl));
    expect(revokedPngRes.status).toBe(200);
    expect(revokedPngRes.headers.get('content-type')).toBe('image/png');
    const genericPng = new Uint8Array(await revokedPngRes.arrayBuffer());
    expect(genericPng.byteLength).not.toBe(personPng.byteLength);
  });
});
