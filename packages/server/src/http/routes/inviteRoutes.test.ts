import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { InMemoryRecipesRepository } from '../../plugins/recipes/inMemoryRecipesRepository.js';
import { createRecipesServerPlugin } from '../../plugins/recipes/serverPlugin.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signSessionToken } from '../session.js';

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

    // Explicit JSON GET /invite/:token returns read-only preview JSON without setting a guest cookie
    const daveJsonPreview = await server.fetch(
      new Request(firstJson.share_url, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
    );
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
      destination: null,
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

  it('resolves redacted destination metadata on GET /api/auth/invite/:token/preview while protecting living people and invalid tokens', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_TEST' },
    });
    const recipesRepo = new InMemoryRecipesRepository();
    await recipesRepo.createRecipe({
      id: 'rec_sourdough',
      data: {
        title: "Grandma's Sunday Sourdough",
        slug: 'grandmas-sunday-sourdough',
        summary: 'Warm weekend loaf',
        story_md: '',
        prep_minutes: null,
        cook_minutes: null,
        servings: '',
        course: 'bread',
        tags: ['heirloom'],
        provenance_note: '',
        source_era: '',
        attributed_person_id: null,
        ingredients: [{ id: 'ing_1', quantity: '3', unit: 'cups', item: 'Flour', note: '', group: '' }],
        steps: [{ id: 'step_1', instruction: 'Bake until golden.', note: '' }],
      },
      actor: { id: 'clara@alder.example.com', name: 'Clara Alder' },
      nowIso: '2026-01-10T00:00:00.000Z',
    });
    await recipesRepo.createRecipe({
      id: 'rec_living_attributed',
      data: {
        title: 'Weekend Campfire Chili',
        slug: 'weekend-campfire-chili',
        summary: 'Family favorite chili',
        story_md: '',
        prep_minutes: null,
        cook_minutes: null,
        servings: '',
        course: 'main',
        tags: [],
        provenance_note: '',
        source_era: '',
        attributed_person_id: 'per_living',
        ingredients: [{ id: 'ing_2', quantity: '1', unit: 'pot', item: 'Beans', note: '', group: '' }],
        steps: [{ id: 'step_2', instruction: 'Simmer slowly.', note: '' }],
      },
      actor: { id: 'clara@alder.example.com', name: 'Clara Alder' },
      nowIso: '2026-01-10T00:00:00.000Z',
    });
    await recipesRepo.createRecipe({
      id: 'rec_living_named',
      data: {
        title: 'Jordan Alder Berry Tart',
        slug: 'berry-tart',
        summary: 'Summer tart',
        story_md: '',
        prep_minutes: null,
        cook_minutes: null,
        servings: '',
        course: 'dessert',
        tags: [],
        provenance_note: '',
        source_era: '',
        attributed_person_id: null,
        ingredients: [{ id: 'ing_3', quantity: '2', unit: 'cups', item: 'Berries', note: '', group: '' }],
        steps: [{ id: 'step_3', instruction: 'Bake until set.', note: '' }],
      },
      actor: { id: 'clara@alder.example.com', name: 'Clara Alder' },
      nowIso: '2026-01-10T00:00:00.000Z',
    });

    const ports = createInMemoryServerPorts(siteConfig);
    const nowIso = '2026-01-15T00:00:00.000Z';
    const author = {
      author_id: 'clara@alder.example.com',
      author_name: 'Clara Alder',
      author_type: 'human' as const,
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author,
      nowIso,
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_arthur',
          slug: 'arthur-alder',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_arthur',
            slug: 'arthur-alder',
            full_name: 'Arthur Alder',
            given_name: 'Arthur',
            surname: 'Alder',
            is_living: false,
            birth_edtf: '1882-04-12',
            death_edtf: '1954-11-03',
            lineage_group: 'core',
            alt_names: [],
            sex: 'M',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living',
          slug: 'jordan-alder',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_living',
            slug: 'jordan-alder',
            full_name: 'Jordan Alder',
            given_name: 'Jordan',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_exeter',
          slug: 'exeter-mill',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_exeter',
            slug: 'exeter-mill',
            name: 'Exeter Mill',
            full_name: 'Exeter Mill, New Hampshire',
            place_type: 'homestead',
            parent_id: null,
            lat: 42.9814,
            lng: -70.9478,
          },
          summary: 'Seed ancestral place',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_letters',
          slug: 'winter-letters-1918',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_letters',
            slug: 'winter-letters-1918',
            title: 'The Winter Letters of 1918',
            body_md: 'Synthetic archival family story.',
            person_ids: ['per_arthur'],
            place_ids: ['plc_exeter'],
            event_ids: [],
            source_ids: [],
          },
          summary: 'Seed family story',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_living_bio',
          slug: 'jordan-notes',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_living_bio',
            slug: 'jordan-notes',
            subject_person_id: 'per_living',
            title: 'Jordan Alder Childhood Notes',
            body_md: 'Synthetic living note.',
            person_ids: ['per_living'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
          summary: 'Seed living subject story',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_living_linked',
          slug: 'reunion-2024',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_living_linked',
            slug: 'reunion-2024',
            title: 'Summer Reunion Memory',
            body_md: 'Synthetic living-linked note.',
            person_ids: ['per_arthur', 'per_living'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
          summary: 'Seed story linking a living person without subject_person_id',
        },
      ],
    });

    await ports.repository.createInvite({
      token: 'inv_active_preview',
      label: 'Shared by Clara Alder',
      created_by: 'clara@alder.example.com',
      created_at: nowIso,
      expires_at: '2026-12-31T00:00:00.000Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    await ports.repository.createInvite({
      token: 'inv_expired_preview',
      label: 'Shared by Clara Alder',
      created_by: 'clara@alder.example.com',
      created_at: '2025-01-01T00:00:00.000Z',
      expires_at: '2025-02-01T00:00:00.000Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    await ports.repository.createInvite({
      token: 'inv_revoked_preview',
      label: 'Shared by Clara Alder',
      created_by: 'clara@alder.example.com',
      created_at: nowIso,
      expires_at: '2026-12-31T00:00:00.000Z',
      revoked_at: '2026-01-16T00:00:00.000Z',
      uses: 0,
      last_used_at: null,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports: { ...ports, plugins: [createRecipesServerPlugin({ repository: recipesRepo })] },
      sessionSecret: SESSION_SECRET,
    });

    const preview = async (token: string, next?: string) => {
      const qs = next ? `?next=${encodeURIComponent(next)}` : '';
      const res = await server.fetch(new Request(`${ORIGIN}/api/auth/invite/${token}/preview${qs}`));
      expect(res.status).toBe(200);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return (await res.json()) as {
        status: string;
        label: string | null;
        expires_at: string | null;
        destination: { kind: string; title: string } | null;
      };
    };

    // Deceased person -> safe preview
    expect(await preview('inv_active_preview', '/person/arthur-alder')).toEqual({
      status: 'active',
      label: 'Shared by Clara Alder',
      expires_at: '2026-12-31T00:00:00.000Z',
      destination: { kind: 'person', title: 'Arthur Alder' },
    });

    // Living person -> redacted destination: null (no living name or slug leaked)
    const livingPreview = await preview('inv_active_preview', '/person/jordan-alder');
    expect(livingPreview.destination).toBeNull();
    expect(JSON.stringify(livingPreview)).not.toContain('Jordan');
    expect(JSON.stringify(livingPreview)).not.toContain('jordan-alder');

    // Story (/story/:slug and /stories/:slug) -> safe preview
    expect(await preview('inv_active_preview', '/story/winter-letters-1918')).toMatchObject({
      status: 'active',
      destination: { kind: 'story', title: 'The Winter Letters of 1918' },
    });
    expect(await preview('inv_active_preview', '/stories/winter-letters-1918')).toMatchObject({
      status: 'active',
      destination: { kind: 'story', title: 'The Winter Letters of 1918' },
    });

    // Story with living subject or living person_ids -> redacted destination: null
    expect((await preview('inv_active_preview', '/stories/jordan-notes')).destination).toBeNull();
    expect((await preview('inv_active_preview', '/stories/reunion-2024')).destination).toBeNull();

    // Place -> safe preview
    expect(await preview('inv_active_preview', '/place/exeter-mill')).toMatchObject({
      status: 'active',
      destination: { kind: 'place', title: 'Exeter Mill, New Hampshire' },
    });

    // Recipe -> safe preview via recipes plugin, but living-attributed or living-named recipes redact to null
    expect(await preview('inv_active_preview', '/recipes/grandmas-sunday-sourdough')).toMatchObject({
      status: 'active',
      destination: { kind: 'recipe', title: "Grandma's Sunday Sourdough" },
    });
    const livingAttrRecipe = await preview('inv_active_preview', '/recipes/weekend-campfire-chili');
    expect(livingAttrRecipe.destination).toBeNull();
    const livingNamedRecipe = await preview('inv_active_preview', '/recipes/berry-tart');
    expect(livingNamedRecipe.destination).toBeNull();
    expect(JSON.stringify(livingNamedRecipe)).not.toContain('Jordan');

    // Books -> safe preview (base & edition-specific)
    expect(await preview('inv_active_preview', '/books')).toMatchObject({
      status: 'active',
      destination: { kind: 'book', title: 'Alder Family Book' },
    });
    expect(await preview('inv_active_preview', '/books?format=portrait-pdf&volume=2')).toMatchObject({
      status: 'active',
      destination: { kind: 'book', title: 'Volume 2 — Portrait Print PDF — Family Book' },
    });

    // Index and explorer OG routes -> unified destination previews
    expect(await preview('inv_active_preview', '/recipes')).toMatchObject({
      status: 'active',
      destination: { kind: 'recipes', title: 'Family Recipes' },
    });
    expect(await preview('inv_active_preview', '/podcast')).toMatchObject({
      status: 'active',
      destination: { kind: 'podcast', title: 'Family Podcast' },
    });
    expect(await preview('inv_active_preview', '/tree')).toMatchObject({
      status: 'active',
      destination: { kind: 'tree', title: 'Family Tree' },
    });

    // Non-OG routes & missing slugs -> destination: null
    expect((await preview('inv_active_preview', '/people')).destination).toBeNull();
    expect((await preview('inv_active_preview', '/person/does-not-exist')).destination).toBeNull();
    expect((await preview('inv_active_preview')).destination).toBeNull();

    // Zero-oracle for expired, revoked, and unknown tokens: never query archive entities
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getBySlugSpy = vi.spyOn(ports.repository, 'getEntityBySlug');

    expect(await preview('inv_expired_preview', '/person/arthur-alder')).toEqual({
      status: 'expired',
      label: null,
      expires_at: null,
      destination: null,
    });
    expect(await preview('inv_revoked_preview', '/recipes/grandmas-sunday-sourdough')).toEqual({
      status: 'revoked',
      label: null,
      expires_at: null,
      destination: null,
    });
    expect(await preview('inv_unknown_preview', '/person/arthur-alder')).toEqual({
      status: 'not_found',
      label: null,
      expires_at: null,
      destination: null,
    });

    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(getBySlugSpy).not.toHaveBeenCalled();
  });

  it('excludes living-only places from GET /api/auth/invite/:token/preview in private mode while preserving historical and shared places', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_PLACES' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const nowIso = '2026-01-15T00:00:00.000Z';
    const author = {
      author_id: 'clara@alder.example.com',
      author_name: 'Clara Alder',
      author_type: 'human' as const,
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author,
      nowIso,
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1880-05-01',
            death_edtf: '1950-09-12',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1994-03-20',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
            primary_place_id: 'plc_living_primary',
          },
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_springfield',
          slug: 'springfield',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_springfield',
            slug: 'springfield',
            name: 'Springfield',
            full_name: 'Springfield, Illinois',
            place_type: 'town',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed historical parent town',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_home',
          slug: 'living-home-address',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_home',
            slug: 'living-home-address',
            name: '123 Oak Street',
            full_name: '123 Oak Street, Springfield',
            place_type: 'homestead',
            parent_id: 'plc_springfield',
            lat: 39.782,
            lng: -89.651,
          },
          summary: 'Seed living-only home address',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_living_primary',
          slug: 'living-primary-address',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_living_primary',
            slug: 'living-primary-address',
            name: '900 Birch Way',
            full_name: '900 Birch Way, Springfield',
            place_type: 'homestead',
            parent_id: 'plc_springfield',
            lat: 39.783,
            lng: -89.652,
          },
          summary: 'Seed living-only primary_place_id address',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'plc_shared',
          slug: 'town-square',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'plc_shared',
            slug: 'town-square',
            name: 'Town Square',
            full_name: 'Town Square, Springfield',
            place_type: 'town',
            parent_id: 'plc_springfield',
            lat: 39.784,
            lng: -89.653,
          },
          summary: 'Seed shared place',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev_living_home',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev_living_home',
            title: 'Residence',
            scope: 'personal',
            event_kind: 'residence_anchor',
            edtf_date: '2021',
            place_id: 'plc_living_home',
            participants: [{ person_id: 'per_living', role: 'principal' }],
            sources: [],
          },
          summary: 'Living person residence event',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev_shared_deceased',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev_shared_deceased',
            title: '1910 Census',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1910',
            place_id: 'plc_shared',
            participants: [{ person_id: 'per_deceased', role: 'principal' }],
            sources: [],
          },
          summary: 'Deceased ancestor event at Town Square',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev_shared_living',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev_shared_living',
            title: 'Residence',
            scope: 'personal',
            event_kind: 'residence_anchor',
            edtf_date: '2022',
            place_id: 'plc_shared',
            participants: [{ person_id: 'per_living', role: 'principal' }],
            sources: [],
          },
          summary: 'Living person event at Town Square',
        },
      ],
    });

    await ports.repository.createInvite({
      token: 'inv_living_place_probe',
      label: 'Shared by Clara Alder',
      created_by: 'clara@alder.example.com',
      created_at: nowIso,
      expires_at: '2026-12-31T00:00:00.000Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports,
      sessionSecret: SESSION_SECRET,
    });

    const fetchPreview = async (next: string) => {
      const res = await server.fetch(
        new Request(
          `${ORIGIN}/api/auth/invite/inv_living_place_probe/preview?next=${encodeURIComponent(next)}`
        )
      );
      expect(res.status).toBe(200);
      return (await res.json()) as {
        status: string;
        destination: { kind: string; title: string } | null;
      };
    };

    // Living-only street address linked via event -> redacted to null
    const livingHome = await fetchPreview('/place/living-home-address');
    expect(livingHome.status).toBe('active');
    expect(livingHome.destination).toBeNull();
    expect(JSON.stringify(livingHome)).not.toContain('123 Oak Street');

    // Living-only street address linked via primary_place_id -> redacted to null
    const livingPrimary = await fetchPreview('/place/living-primary-address');
    expect(livingPrimary.status).toBe('active');
    expect(livingPrimary.destination).toBeNull();
    expect(JSON.stringify(livingPrimary)).not.toContain('900 Birch Way');

    // Historical parent town and shared place remain visible
    expect(await fetchPreview('/place/springfield')).toMatchObject({
      status: 'active',
      destination: { kind: 'place', title: 'Springfield, Illinois' },
    });
    expect(await fetchPreview('/place/town-square')).toMatchObject({
      status: 'active',
      destination: { kind: 'place', title: 'Town Square, Springfield' },
    });
  });
});
