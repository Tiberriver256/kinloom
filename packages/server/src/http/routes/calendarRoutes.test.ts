import { type KinloomSiteConfig, KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { sha256Hex } from '../../crypto.js';
import { signCalendarToken, verifyCalendarToken } from '../../services/calendarToken.js';
import { createKinloomServer } from '../router.js';
import { PROD_SESSION_COOKIE_NAME, signSessionToken } from '../session.js';

const SESSION_SECRET = 'test-calendar-session-secret-0123456789abcdef';
const ORIGIN = 'https://archive.example.org';

const TEST_SITE_CONFIG: KinloomSiteConfig = KinloomSiteConfigSchema.parse({
  site: {
    id: 'test-family',
    title: 'Test Family Archive',
    familyName: 'Test Family',
    gedcomSourceName: 'KINLOOM_TEST',
    tagline: 'Synthetic archive for calendar feed tests',
  },
  privacy: {
    livingCutoffYears: 101,
  },
});

async function setupArchive(mode: 'public' | 'private') {
  const ports = createInMemoryServerPorts(TEST_SITE_CONFIG, {
    initialIso: '2026-06-01T12:00:00.000Z',
  });

  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Steward Admin',
    role: 'admin',
    added_by: 'bootstrap',
    added_at: '2026-01-01T00:00:00.000Z',
    last_login_at: null,
  });

  await ports.repository.upsertUser({
    email: 'relative@example.org',
    display_name: 'Alex Relative',
    role: 'editor',
    added_by: 'steward@example.org',
    added_at: '2026-01-02T00:00:00.000Z',
    last_login_at: null,
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'steward@example.org', author_name: 'Steward Admin', author_type: 'human' },
    nowIso: '2026-06-01T12:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'p-deceased',
        expected_parent_revision_id: null,
        summary: 'Seed deceased person',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'p-deceased',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: '1884-02-12',
          death_edtf: '1958-10-03',
          portrait_url: null,
        },
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: 'p-living',
        expected_parent_revision_id: null,
        summary: 'Seed living person',
        has_primary_source: false,
        before_json: null,
        after_json: {
          id: 'p-living',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'direct',
          birth_edtf: '1992-06-18',
          death_edtf: '',
          portrait_url: null,
        },
      },
      {
        action: 'create',
        entity_type: 'event',
        entity_id: 'e-marriage',
        expected_parent_revision_id: null,
        summary: 'Seed marriage event',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'e-marriage',
          title: 'Marriage of Sidney Jones and Clara Jones',
          scope: 'family',
          event_kind: 'point_event',
          category: 'marriage',
          edtf_date: '1910-06-20',
          place_id: null,
          summary: 'Married in Springfield.',
          participants: [{ person_id: 'p-deceased', role: 'spouse' }],
          sources: [],
        },
      },
    ],
  });

  const server = createKinloomServer({
    siteConfig: TEST_SITE_CONFIG,
    ports,
    sessionSecret: SESSION_SECRET,
    mode,
  });

  const editorCookie = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'relative@example.org',
      display_name: 'Alex Relative',
      role: 'editor',
    },
  });

  const adminCookie = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Steward Admin',
      role: 'admin',
    },
  });

  return { ports, server, editorCookie, adminCookie };
}

describe('calendarToken verification', () => {
  it('validates primary/previous secret and rejects malformed, wrong-origin, and future-skew tokens', async () => {
    const token = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'relative@example.org',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      SESSION_SECRET
    );

    const ok = await verifyCalendarToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(ok.ok).toBe(true);

    const prevOk = await verifyCalendarToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: 'new-rotated-secret-value-123456',
      previousSecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(prevOk.ok).toBe(true);

    const wrongOrigin = await verifyCalendarToken({
      token,
      expectedOrigin: 'https://other.example.org',
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(wrongOrigin).toEqual({ ok: false, code: 'WRONG_ORIGIN' });

    const futureSkew = await verifyCalendarToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_779_999_000,
    });
    expect(futureSkew).toEqual({ ok: false, code: 'FUTURE_SKEW' });

    const malformed = await verifyCalendarToken({
      token: 'not-a-valid-token',
      expectedOrigin: ORIGIN,
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(malformed).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // Empty, oversized, invalid base64url, invalid UTF-8, bad payload shape, bad nonce/purpose/signature
    const toB64Url = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const dummySig = toB64Url(new Uint8Array(32));

    for (const badToken of [
      '',
      'a'.repeat(1025),
      'a.b.c',
      'bad!chars.' + dummySig,
      // Non-canonical base64url (trailing non-zero bits)
      `AB.${dummySig}`,
      // Invalid UTF-8 bytes
      `${toB64Url(new Uint8Array([0xff, 0xfe]))}.${dummySig}`,
      // Wrong version / part count
      `${toB64Url(new TextEncoder().encode('v2\ncalendar_feed\nhttps://archive.example.org\na@example.org\n1\n100'))}.${dummySig}`,
      // Empty field
      `${toB64Url(new TextEncoder().encode('v1\ncalendar_feed\n\na@example.org\n1\n100'))}.${dummySig}`,
      // Non-digit nonce
      `${toB64Url(new TextEncoder().encode('v1\ncalendar_feed\nhttps://archive.example.org\na@example.org\nabc\n100'))}.${dummySig}`,
      // Nonce < 1
      `${toB64Url(new TextEncoder().encode('v1\ncalendar_feed\nhttps://archive.example.org\na@example.org\n0\n100'))}.${dummySig}`,
    ]) {
      const res = await verifyCalendarToken({
        token: badToken,
        expectedOrigin: ORIGIN,
        primarySecret: SESSION_SECRET,
        nowUnixSeconds: 1_780_000_010,
      });
      expect(res).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    }

    // Valid structure with wrong signature (primary + previous secret both fail)
    const invalidSig = await verifyCalendarToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: 'wrong-primary-secret-123456',
      previousSecret: 'wrong-previous-secret-123456',
      nowUnixSeconds: 1_780_000_010,
    });
    expect(invalidSig).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    // Signed token with wrong purpose returns WRONG_PURPOSE
    const enc = new TextEncoder();
    const wrongPurposePayload = `v1\nother_purpose\n${ORIGIN}\nrelative@example.org\n1\n1780000000`;
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(`kinloom:calendar-feed:v1:${SESSION_SECRET}`),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(wrongPurposePayload)));
    const wrongPurposeToken = `${toB64Url(enc.encode(wrongPurposePayload))}.${toB64Url(sigBuf)}`;
    const wrongPurposeRes = await verifyCalendarToken({
      token: wrongPurposeToken,
      expectedOrigin: ORIGIN,
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(wrongPurposeRes).toEqual({ ok: false, code: 'WRONG_PURPOSE' });
  });
});

describe('built-in /api/calendar routes', () => {
  it('serves public ICS feed with 200 OK, text/calendar, ETag, 304 Not Modified, and zero living people', async () => {
    const { server } = await setupArchive('public');

    const res = await server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();

    const body = await res.text();
    expect(body).toContain('BEGIN:VCALENDAR');
    expect(body).toContain('BEGIN:VEVENT');
    expect(body).toContain('Sidney Jones');
    expect(body).toContain('Marriage of Sidney Jones and Clara Jones');
    // Fail-closed: living person must NEVER appear in public feed (even if include_living=1 is passed!)
    expect(body).not.toContain('Alex Garcia');
    expect(body).not.toContain('19920618');

    const resWithLivingParam = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics?include_living=1`)
    );
    expect(resWithLivingParam.status).toBe(200);
    const bodyWithLivingParam = await resWithLivingParam.text();
    expect(bodyWithLivingParam).not.toContain('Alex Garcia');

    // ETag conditional request returns 304 Not Modified
    const notMod = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics`, {
        headers: { 'if-none-match': etag ?? '' },
      })
    );
    expect(notMod.status).toBe(304);
    expect(await notMod.text()).toBe('');
  });

  it('requires auth on private archive, issues personal token, allows optional include_living, and revokes on rotate', async () => {
    const { server, editorCookie } = await setupArchive('private');

    // Anonymous request on private archive fails with 401
    const anonRes = await server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(anonRes.status).toBe(401);

    // Signed-in user fetches personal calendar token
    const tokenRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, {
        headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
      })
    );
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      token: string;
      feed_url: string;
      webcal_url: string;
      archive_mode: string;
      can_include_living: boolean;
    };
    expect(tokenJson.archive_mode).toBe('private');
    expect(tokenJson.can_include_living).toBe(true);
    expect(tokenJson.webcal_url.startsWith('webcal://')).toBe(true);

    // Tokenized feed without include_living excludes living people by default
    const defaultFeedRes = await server.fetch(new Request(tokenJson.feed_url));
    expect(defaultFeedRes.status).toBe(200);
    const defaultFeedBody = await defaultFeedRes.text();
    expect(defaultFeedBody).toContain('Sidney Jones');
    expect(defaultFeedBody).not.toContain('Alex Garcia');

    // Tokenized feed with include_living=1 includes living relatives on private archive
    const livingFeedRes = await server.fetch(
      new Request(`${tokenJson.feed_url}&include_living=1&categories=birthday`)
    );
    expect(livingFeedRes.status).toBe(200);
    const livingFeedBody = await livingFeedRes.text();
    expect(livingFeedBody).toContain('Alex Garcia');
    expect(livingFeedBody).not.toContain('Marriage of Sidney Jones');

    // Rotate token -> old token returns 401 Unauthorized, new token returns 200 OK
    const rotateRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token/rotate`, {
        method: 'POST',
        headers: {
          cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}`,
          origin: ORIGIN,
        },
      })
    );
    expect(rotateRes.status).toBe(200);
    const rotatedJson = (await rotateRes.json()) as { token: string; feed_url: string };
    expect(rotatedJson.token).not.toBe(tokenJson.token);

    const oldTokenRes = await server.fetch(new Request(tokenJson.feed_url));
    expect(oldTokenRes.status).toBe(401);

    const newTokenRes = await server.fetch(new Request(rotatedJson.feed_url));
    expect(newTokenRes.status).toBe(200);
  });

  it('automatically revokes calendar tokens when an admin deletes the user account', async () => {
    const { server, editorCookie, adminCookie } = await setupArchive('private');

    const tokenRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, {
        headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
      })
    );
    expect(tokenRes.status).toBe(200);
    const { feed_url } = (await tokenRes.json()) as { feed_url: string };

    // Works before deletion
    const beforeDelete = await server.fetch(new Request(feed_url));
    expect(beforeDelete.status).toBe(200);

    // Admin deletes the user account
    const deleteRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/users/relative%40example.org`, {
        method: 'DELETE',
        headers: {
          cookie: `${PROD_SESSION_COOKIE_NAME}=${adminCookie}`,
          origin: ORIGIN,
        },
      })
    );
    expect(deleteRes.status).toBe(204);

    // Token immediately fails with 401 Unauthorized
    const afterDelete = await server.fetch(new Request(feed_url));
    expect(afterDelete.status).toBe(401);
  });

  it('handles malformed tokens, unauthenticated token/rotate requests, and invalid category filters', async () => {
    const { server, editorCookie } = await setupArchive('public');

    // Unauthenticated /api/calendar/token & /rotate return 401
    expect((await server.fetch(new Request(`${ORIGIN}/api/calendar/token`))).status).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}/api/calendar/token/rotate`, {
            method: 'POST',
            headers: { origin: ORIGIN },
          })
        )
      ).status
    ).toBe(401);

    // Authenticated user on public archive receives public-mode token with can_include_living=false
    const pubTokRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, {
        headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
      })
    );
    expect(pubTokRes.status).toBe(200);
    const pubTok = (await pubTokRes.json()) as { archive_mode: string; can_include_living: boolean };
    expect(pubTok.archive_mode).toBe('public');
    expect(pubTok.can_include_living).toBe(false);

    // Invalid categories query param falls back safely to all categories
    const fallbackRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics?categories=bogus,unknown`)
    );
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain('Sidney Jones');

    // Private archive rejects tampered signature and empty token
    const priv = await setupArchive('private');
    const badSig = await verifyCalendarToken({
      token: 'eyJ2IjoxfQ.invalidsig',
      expectedOrigin: ORIGIN,
      primarySecret: SESSION_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(badSig.ok).toBe(false);
    expect(
      (await priv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics?token=bad.sig`))).status
    ).toBe(401);
  });

  it('covers CalendarService edge cases: non-user 403, missing user 401, pre-account token revocation, and legacy rotate fallback', async () => {
    const { ports, server, editorCookie } = await setupArchive('private');

    // Session-authenticated private ICS with duplicate categories and include_living=true
    const sessionFeedRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/calendar/milestones.ics?categories=birthday,birthday,unknown&include_living=true`,
        {
          headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
        }
      )
    );
    expect(sessionFeedRes.status).toBe(200);
    expect(await sessionFeedRes.text()).toContain('Alex Garcia');

    // Token issued before user.added_at is rejected with 401 REVOKED_CALENDAR_TOKEN
    const preAccountToken = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'relative@example.org',
        nonce: 1,
        issuedAtUnix: Math.floor(Date.parse('2025-12-01T00:00:00.000Z') / 1000),
      },
      SESSION_SECRET
    );
    const preAccountRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics?token=${encodeURIComponent(preAccountToken)}`)
    );
    expect(preAccountRes.status).toBe(401);

    // Non-user principal (agent bearer token) cannot mint personal calendar tokens -> 403
    const rawAgentToken = 'kinloom_agent_calendar_test_secret_token';
    const tokenHash = await sha256Hex(rawAgentToken);
    await ports.repository.createAgentToken({
      token_id: 'tok-agent-cal-1',
      label: 'Research Agent',
      token_hash: tokenHash,
      scope: 'write_batch',
      created_by: 'steward@example.org',
      created_at: '2026-06-01T12:00:00.000Z',
      revoked_at: null,
    });
    const agentTokenRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, {
        headers: { authorization: `Bearer ${rawAgentToken}` },
      })
    );
    expect(agentTokenRes.status).toBe(403);

    // Missing user in repository returns 401 on GET /token and POST /token/rotate
    const ghostCookie = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'ghost@example.org',
        display_name: 'Ghost User',
        role: 'editor',
      },
    });
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}/api/calendar/token`, {
            headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${ghostCookie}` },
          })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}/api/calendar/token/rotate`, {
            method: 'POST',
            headers: {
              cookie: `${PROD_SESSION_COOKIE_NAME}=${ghostCookie}`,
              origin: ORIGIN,
            },
          })
        )
      ).status
    ).toBe(401);

    // Legacy repository without bumpUserCalendarTokenNonce falls back to getUser + upsertUser
    const legacyRepo = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository) as object),
      ports.repository,
      { bumpUserCalendarTokenNonce: undefined }
    );
    const legacyServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: { ...ports, repository: legacyRepo },
      sessionSecret: SESSION_SECRET,
      mode: 'private',
    });
    const legacyRotateRes = await legacyServer.fetch(
      new Request(`${ORIGIN}/api/calendar/token/rotate`, {
        method: 'POST',
        headers: {
          cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}`,
          origin: ORIGIN,
        },
      })
    );
    expect(legacyRotateRes.status).toBe(200);
  });
});
