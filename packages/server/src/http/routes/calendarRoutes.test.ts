import { type KinloomSiteConfig, KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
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

  await ports.repository.upsertUser({
    email: 'viewer@example.org',
    display_name: 'Sam Viewer',
    role: 'viewer',
    added_by: 'steward@example.org',
    added_at: '2026-01-03T00:00:00.000Z',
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

  const viewerCookie = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'viewer@example.org',
      display_name: 'Sam Viewer',
      role: 'viewer',
    },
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

  return { ports, server, viewerCookie, editorCookie, adminCookie };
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

    // Token must NEVER contain plaintext email PII (raw or base64url-decoded)
    expect(token.startsWith('v2.')).toBe(true);
    expect(token).not.toContain('relative@example.org');
    const decodedRaw = Buffer.from(token.slice(3).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
      'utf8'
    );
    expect(decodedRaw).not.toContain('relative@example.org');
    expect(decodedRaw).not.toContain('archive.example.org');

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

    // Helper to encrypt arbitrary raw payload bytes with the AES-GCM calendar key
    const toB64Url = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const enc = new TextEncoder();
    const encryptRaw = async (rawBytes: Uint8Array): Promise<string> => {
      const digest = await crypto.subtle.digest(
        'SHA-256',
        enc.encode(`kinloom:calendar-feed-enc:v2:${SESSION_SECRET}`)
      );
      const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
      const iv = new Uint8Array(12);
      const ct = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: enc.encode('kinloom:calendar-feed:v2') },
          key,
          new Uint8Array(rawBytes)
        )
      );
      const combined = new Uint8Array(iv.length + ct.length);
      combined.set(iv, 0);
      combined.set(ct, iv.length);
      return `v2.${toB64Url(combined)}`;
    };

    for (const badToken of [
      '',
      'a'.repeat(1025),
      'v2.a.b',
      'v1.abcdef',
      'v2.bad!chars',
      // Non-canonical base64url (trailing non-zero bits)
      'v2.AB',
      // Too short to hold IV + tag
      `v2.${toB64Url(new Uint8Array(20))}`,
      // Invalid UTF-8 bytes inside encrypted payload
      await encryptRaw(new Uint8Array([0xff, 0xfe])),
      // Wrong version / part count inside encrypted payload
      await encryptRaw(enc.encode('v1\ncalendar_feed\nhttps://archive.example.org\na@example.org\n1\n100')),
      // Empty field
      await encryptRaw(enc.encode('v2\ncalendar_feed\n\na@example.org\n1\n100')),
      // Non-digit nonce
      await encryptRaw(enc.encode('v2\ncalendar_feed\nhttps://archive.example.org\na@example.org\nabc\n100')),
      // Nonce < 1
      await encryptRaw(enc.encode('v2\ncalendar_feed\nhttps://archive.example.org\na@example.org\n0\n100')),
    ]) {
      const res = await verifyCalendarToken({
        token: badToken,
        expectedOrigin: ORIGIN,
        primarySecret: SESSION_SECRET,
        nowUnixSeconds: 1_780_000_010,
      });
      expect(res).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    }

    // Valid structure with wrong key (primary + previous secret both fail)
    const invalidSig = await verifyCalendarToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: 'wrong-primary-secret-123456',
      previousSecret: 'wrong-previous-secret-123456',
      nowUnixSeconds: 1_780_000_010,
    });
    expect(invalidSig).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    // Encrypted token with wrong purpose returns WRONG_PURPOSE
    const wrongPurposeToken = await encryptRaw(
      enc.encode(`v2\nother_purpose\n${ORIGIN}\nrelative@example.org\n1\n1780000000`)
    );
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
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(etag).toMatch(/^W\/"cal-v2-r/);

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

    // ETag conditional request returns 304 Not Modified with security headers preserved
    const notMod = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics`, {
        headers: { 'if-none-match': etag ?? '' },
      })
    );
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(notMod.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await notMod.text()).toBe('');
  });

  it('requires auth on private archive, excludes living relatives even if include_living=1, revokes on rotate, and honors previousSessionSecret', async () => {
    const { ports, server, editorCookie } = await setupArchive('private');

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
    expect(tokenRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(tokenRes.headers.get('referrer-policy')).toBe('no-referrer');
    const tokenJson = (await tokenRes.json()) as {
      token: string;
      feed_url: string;
      webcal_url: string;
      archive_mode: string;
    };
    expect(tokenJson.archive_mode).toBe('private');
    expect(tokenJson.webcal_url.startsWith('webcal://')).toBe(true);
    expect(tokenJson.feed_url).not.toContain('relative@example.org');

    // Tokenized feed serves deceased milestones and strictly excludes living people
    const defaultFeedRes = await server.fetch(new Request(tokenJson.feed_url));
    expect(defaultFeedRes.status).toBe(200);
    expect(defaultFeedRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(defaultFeedRes.headers.get('referrer-policy')).toBe('no-referrer');
    const defaultFeedBody = await defaultFeedRes.text();
    expect(defaultFeedBody).toContain('Sidney Jones');
    expect(defaultFeedBody).not.toContain('Alex Garcia');

    // Even when include_living=1 is passed on a private archive, living people are NEVER exported
    const livingAttemptRes = await server.fetch(
      new Request(`${tokenJson.feed_url}&include_living=1&categories=birthday`)
    );
    expect(livingAttemptRes.status).toBe(200);
    const livingAttemptBody = await livingAttemptRes.text();
    expect(livingAttemptBody).toContain('Sidney Jones');
    expect(livingAttemptBody).not.toContain('Alex Garcia');
    expect(livingAttemptBody).not.toContain('19920618');
    expect(livingAttemptBody).not.toContain('Marriage of Sidney Jones');

    // Zero-downtime key rotation: token signed with previousSessionSecret still authenticates
    const rotatedKeyServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports,
      sessionSecret: 'brand-new-rotated-session-secret-0123456789',
      previousSessionSecret: SESSION_SECRET,
      mode: 'private',
    });
    const rotatedKeyRes = await rotatedKeyServer.fetch(new Request(tokenJson.feed_url));
    expect(rotatedKeyRes.status).toBe(200);

    // Rotate user token -> old token returns 401 Unauthorized, new token returns 200 OK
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

  it('allows signed-in viewer members to fetch, subscribe, and rotate calendar tokens on private and public archives while blocking invite_viewer and agent principals', async () => {
    for (const mode of ['private', 'public'] as const) {
      const { ports, server, viewerCookie } = await setupArchive(mode);

      // Signed-in viewer fetches personal calendar token
      const tokenRes = await server.fetch(
        new Request(`${ORIGIN}/api/calendar/token`, {
          headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${viewerCookie}` },
        })
      );
      expect(tokenRes.status).toBe(200);
      expect(tokenRes.headers.get('cache-control')).toBe('no-store');
      expect(tokenRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(tokenRes.headers.get('referrer-policy')).toBe('no-referrer');
      const tokenJson = (await tokenRes.json()) as {
        token: string;
        feed_url: string;
        webcal_url: string;
        archive_mode: string;
      };
      expect(tokenJson.archive_mode).toBe(mode);
      expect(tokenJson.webcal_url.startsWith('webcal://')).toBe(true);
      expect(tokenJson.feed_url).not.toContain('viewer@example.org');

      // Tokenized ICS feed serves deceased milestones and strictly excludes living people
      const feedRes = await server.fetch(new Request(tokenJson.feed_url));
      expect(feedRes.status).toBe(200);
      const feedBody = await feedRes.text();
      expect(feedBody).toContain('Sidney Jones');
      expect(feedBody).toContain('Marriage of Sidney Jones and Clara Jones');
      expect(feedBody).not.toContain('Alex Garcia');
      expect(feedBody).not.toContain('19920618');

      // Cross-origin and missing-origin rotation requests fail CSRF checks without revoking the current token
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token/rotate`, {
              method: 'POST',
              headers: {
                cookie: `${PROD_SESSION_COOKIE_NAME}=${viewerCookie}`,
              },
            })
          )
        ).status
      ).toBe(403);
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token/rotate`, {
              method: 'POST',
              headers: {
                cookie: `${PROD_SESSION_COOKIE_NAME}=${viewerCookie}`,
                origin: 'https://evil.example.org',
              },
            })
          )
        ).status
      ).toBe(403);
      expect((await server.fetch(new Request(tokenJson.feed_url))).status).toBe(200);

      // Query-supplied email cannot mint or rotate another member's token
      const editorBefore = await ports.repository.getUser('relative@example.org');
      const scopedTokenRes = await server.fetch(
        new Request(`${ORIGIN}/api/calendar/token?email=relative%40example.org`, {
          headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${viewerCookie}` },
        })
      );
      expect(scopedTokenRes.status).toBe(200);
      const scopedTokenJson = (await scopedTokenRes.json()) as { token: string };
      const scopedVerified = await verifyCalendarToken({
        token: scopedTokenJson.token,
        expectedOrigin: ORIGIN,
        primarySecret: SESSION_SECRET,
        nowUnixSeconds: Math.floor(ports.clock.now().getTime() / 1000),
      });
      expect(scopedVerified.ok).toBe(true);
      if (scopedVerified.ok) {
        expect(scopedVerified.claims.email).toBe('viewer@example.org');
      }

      // Signed-in viewer rotates personal calendar token
      const rotateRes = await server.fetch(
        new Request(`${ORIGIN}/api/calendar/token/rotate?email=relative%40example.org`, {
          method: 'POST',
          headers: {
            cookie: `${PROD_SESSION_COOKIE_NAME}=${viewerCookie}`,
            origin: ORIGIN,
          },
        })
      );
      expect(rotateRes.status).toBe(200);
      const rotatedJson = (await rotateRes.json()) as { token: string; feed_url: string };
      expect(rotatedJson.token).not.toBe(tokenJson.token);
      const rotatedVerified = await verifyCalendarToken({
        token: rotatedJson.token,
        expectedOrigin: ORIGIN,
        primarySecret: SESSION_SECRET,
        nowUnixSeconds: Math.floor(ports.clock.now().getTime() / 1000),
      });
      expect(rotatedVerified.ok).toBe(true);
      if (rotatedVerified.ok) {
        expect(rotatedVerified.claims.email).toBe('viewer@example.org');
      }
      const editorAfter = await ports.repository.getUser('relative@example.org');
      expect(editorAfter?.calendar_token_nonce).toBe(editorBefore?.calendar_token_nonce);

      expect((await server.fetch(new Request(tokenJson.feed_url))).status).toBe(401);
      const rotatedFeedRes = await server.fetch(new Request(rotatedJson.feed_url));
      expect(rotatedFeedRes.status).toBe(200);
      const rotatedFeedBody = await rotatedFeedRes.text();
      expect(rotatedFeedBody).toContain('Sidney Jones');
      expect(rotatedFeedBody).not.toContain('Alex Garcia');

      // Non-user principal: invite_viewer remains blocked with 403 on both token routes
      await ports.repository.createInvite({
        token: 'inv-cal-viewer-1',
        label: 'Family Invite',
        created_by: 'steward@example.org',
        created_at: '2026-01-01T00:00:00.000Z',
        expires_at: null,
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      });
      const inviteCookie = await signSessionToken({
        secret: SESSION_SECRET,
        clock: ports.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'invite_viewer',
          invite_token: 'inv-cal-viewer-1',
          label: 'Family Invite',
        },
      });
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token`, {
              headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${inviteCookie}` },
            })
          )
        ).status
      ).toBe(403);
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token/rotate`, {
              method: 'POST',
              headers: {
                cookie: `${PROD_SESSION_COOKIE_NAME}=${inviteCookie}`,
                origin: ORIGIN,
              },
            })
          )
        ).status
      ).toBe(403);

      // Non-user principal: agent bearer token remains blocked with 403 on both token routes
      const rawAgentToken = `kinloom_agent_cal_${mode}_secret_token`;
      const tokenHash = await sha256Hex(rawAgentToken);
      await ports.repository.createAgentToken({
        token_id: `tok-agent-cal-${mode}`,
        label: 'Research Agent',
        token_hash: tokenHash,
        scope: 'write_batch',
        created_by: 'steward@example.org',
        created_at: '2026-06-01T12:00:00.000Z',
        revoked_at: null,
      });
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token`, {
              headers: { authorization: `Bearer ${rawAgentToken}` },
            })
          )
        ).status
      ).toBe(403);
      expect(
        (
          await server.fetch(
            new Request(`${ORIGIN}/api/calendar/token/rotate`, {
              method: 'POST',
              headers: { authorization: `Bearer ${rawAgentToken}` },
            })
          )
        ).status
      ).toBe(403);
    }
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

    // Authenticated user on public archive receives public-mode token
    const pubTokRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, {
        headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
      })
    );
    expect(pubTokRes.status).toBe(200);
    const pubTok = (await pubTokRes.json()) as { archive_mode: string };
    expect(pubTok.archive_mode).toBe('public');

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

    // Session-authenticated private ICS with duplicate categories still excludes living people
    const sessionFeedRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/calendar/milestones.ics?categories=birthday,birthday,unknown&include_living=true`,
        {
          headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${editorCookie}` },
        }
      )
    );
    expect(sessionFeedRes.status).toBe(200);
    const sessionFeedBody = await sessionFeedRes.text();
    expect(sessionFeedBody).toContain('Sidney Jones');
    expect(sessionFeedBody).not.toContain('Alex Garcia');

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

  it('loads only person and event rows, isolates concurrent cold calendar loads per request, caches across categories, recovers on error, and falls back to loadActiveSnapshot', async () => {
    const { ports, server } = await setupArchive('public');
    const origLoadByTypes = ports.repository.loadActiveEntitiesByTypes!.bind(ports.repository);
    let loadCalls = 0;
    let notifyFirstEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      notifyFirstEntered = resolve;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const loadByTypesSpy = vi
      .spyOn(ports.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        loadCalls += 1;
        if (loadCalls === 1) {
          notifyFirstEntered();
          await firstGate;
        }
        return origLoadByTypes(types);
      });
    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');

    const p1 = server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    await firstEntered;
    const res2 = await server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics?categories=birthday`));
    expect(res2.status).toBe(200);
    releaseFirst();
    const res1 = await p1;
    expect(res1.status).toBe(200);

    const [ics1, ics2] = await Promise.all([res1.text(), res2.text()]);
    expect(ics1).toContain('Sidney Jones');
    expect(ics1).toContain('Marriage of Sidney Jones and Clara Jones');
    expect(ics1).not.toContain('Alex Garcia');

    expect(ics2).toContain('Sidney Jones');
    expect(ics2).not.toContain('Marriage of Sidney Jones and Clara Jones');
    expect(ics2).not.toContain('Alex Garcia');

    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    expect(loadByTypesSpy).toHaveBeenCalledWith(['person', 'event']);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // Warm-cache non-304 request for another category performs zero entity loads
    const warmRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/milestones.ics?categories=anniversary`)
    );
    expect(warmRes.status).toBe(200);
    const warmIcs = await warmRes.text();
    expect(warmIcs).toContain('Marriage of Sidney Jones and Clara Jones');
    expect(warmIcs).not.toContain("Sidney Jones' Birthday");
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // Transient error clears in-flight promise so subsequent request succeeds
    const failEnv = await setupArchive('public');
    const origFailLoad = failEnv.ports.repository.loadActiveEntitiesByTypes!.bind(failEnv.ports.repository);
    let failOnce = true;
    vi.spyOn(failEnv.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient calendar DB error');
      }
      return origFailLoad(types);
    });
    expect((await failEnv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`))).status).toBe(
      500
    );
    expect((await failEnv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`))).status).toBe(
      200
    );

    // Fallback to loadActiveSnapshot when repository omits loadActiveEntitiesByTypes
    const fallbackEnv = await setupArchive('public');
    const fallbackSnapshotSpy = vi.spyOn(fallbackEnv.ports.repository, 'loadActiveSnapshot');
    const legacyRepo = Object.assign(
      Object.create(Object.getPrototypeOf(fallbackEnv.ports.repository) as object),
      fallbackEnv.ports.repository,
      { loadActiveEntitiesByTypes: undefined }
    );
    const fallbackServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: { ...fallbackEnv.ports, repository: legacyRepo },
      sessionSecret: SESSION_SECRET,
      mode: 'public',
    });
    const fallbackRes = await fallbackServer.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain('Sidney Jones');
    expect(fallbackSnapshotSpy).toHaveBeenCalledTimes(1);

    // Mid-load revision advance updates ETag to loaded revision and prevents older slow load from clobbering newer cache
    const raceEnv = await setupArchive('public');
    const origRaceLoad = raceEnv.ports.repository.loadActiveEntitiesByTypes!.bind(raceEnv.ports.repository);
    let releaseRaceRev1!: () => void;
    const raceRev1Gate = new Promise<void>((resolve) => {
      releaseRaceRev1 = resolve;
    });
    let markRaceRev1Started!: () => void;
    const raceRev1Started = new Promise<void>((resolve) => {
      markRaceRev1Started = resolve;
    });
    let raceHeadCalls = 0;
    let raceLoadCalls = 0;
    vi.spyOn(raceEnv.ports.repository, 'getHeadRevisionId').mockImplementation(async () => {
      raceHeadCalls += 1;
      const rev = raceHeadCalls === 1 ? 1 : raceHeadCalls === 2 ? 2 : 3;
      return rev as unknown as Awaited<ReturnType<typeof raceEnv.ports.repository.getHeadRevisionId>>;
    });
    const raceLoadSpy = vi
      .spyOn(raceEnv.ports.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        const callNum = ++raceLoadCalls;
        const base = await origRaceLoad(types);
        if (callNum === 1) {
          markRaceRev1Started();
          await raceRev1Gate;
          return { ...base, head_revision_id: 1 as typeof base.head_revision_id };
        }
        return { ...base, head_revision_id: 3 as typeof base.head_revision_id };
      });
    const slowCalPromise = raceEnv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    await raceRev1Started;
    const fastCalRes = await raceEnv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(fastCalRes.status).toBe(200);
    expect(fastCalRes.headers.get('etag')).toContain('cal-v2-r3-');
    releaseRaceRev1();
    const slowCalRes = await slowCalPromise;
    expect(slowCalRes.status).toBe(200);
    expect(slowCalRes.headers.get('etag')).toContain('cal-v2-r1-');
    // Subsequent rev-3 request still hits rev-3 cache (slow rev-1 did not overwrite it)
    const cachedCalRes = await raceEnv.server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(cachedCalRes.status).toBe(200);
    expect(cachedCalRes.headers.get('etag')).toContain('cal-v2-r3-');
    expect(raceLoadSpy).toHaveBeenCalledTimes(2);
  });

  it('uses siteConfig.privacy.referenceYear over clock.currentYear() when filtering living people from calendar milestones', async () => {
    // Person born in 1924 with no death date:
    // - At clock year 2026 (2026 - 1924 = 102 >= 101): would look deceased.
    // - At configured siteConfig.privacy.referenceYear 2020 (2020 - 1924 = 96 < 101): MUST be treated as living.
    const pinnedYearConfig: KinloomSiteConfig = KinloomSiteConfigSchema.parse({
      site: {
        id: 'test-family',
        title: 'Test Family Archive',
        familyName: 'Test Family',
        gedcomSourceName: 'KINLOOM_TEST',
      },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2020,
      },
    });
    const ports = createInMemoryServerPorts(pinnedYearConfig, {
      initialIso: '2026-06-01T12:00:00.000Z',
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
          entity_id: 'p-cutoff',
          expected_parent_revision_id: null,
          summary: 'Seed person born in 1924 with no death date',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-cutoff',
            slug: 'morgan-lee-1924',
            full_name: 'Morgan Lee',
            given_name: 'Morgan',
            surname: 'Lee',
            alt_names: [],
            sex: 'U',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1924-04-15',
            death_edtf: '',
            portrait_url: null,
          },
        },
      ],
    });
    const server = createKinloomServer({
      siteConfig: pinnedYearConfig,
      ports,
      sessionSecret: SESSION_SECRET,
      mode: 'public',
    });

    const res = await server.fetch(new Request(`${ORIGIN}/api/calendar/milestones.ics`));
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toContain('-2020"');
    const body = await res.text();
    expect(body).toContain('Sidney Jones');
    expect(body).not.toContain('Morgan Lee');
  });
});
