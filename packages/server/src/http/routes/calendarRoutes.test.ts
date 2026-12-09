import { type KinloomSiteConfig, KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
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
});
