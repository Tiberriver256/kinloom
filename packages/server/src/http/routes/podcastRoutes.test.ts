import { type KinloomSiteConfig, KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { sha256Hex } from '../../crypto.js';
import { signPodcastToken } from '../../services/podcastToken.js';
import { createKinloomServer } from '../router.js';
import { PROD_SESSION_COOKIE_NAME, signSessionToken } from '../session.js';

const SESSION_SECRET = 'test-podcast-session-secret-0123456789abcdef';
const PREVIOUS_SECRET = 'previous-podcast-session-secret-fedcba9876543210';
const ORIGIN = 'https://archive.example.org';

const TEST_SITE_CONFIG: KinloomSiteConfig = KinloomSiteConfigSchema.parse({
  site: {
    id: 'test-family',
    title: 'Test Family Archive',
    familyName: 'Test Family',
    gedcomSourceName: 'KINLOOM_TEST',
    tagline: 'Synthetic archive for podcast feed tests',
  },
  privacy: {
    livingCutoffYears: 101,
  },
});

async function setupArchive(mode: 'public' | 'private', options?: { previousSessionSecret?: string }) {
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
        entity_type: 'narrative',
        entity_id: 'n-bio',
        expected_parent_revision_id: null,
        summary: 'Seed deceased biography with narration',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'n-bio',
          slug: 'sidney-jones-biography',
          kind: 'biography',
          subject_person_id: 'p-deceased',
          title: 'Sidney Jones Biography',
          summary: 'Remembered by Alex Garcia.',
          body_md: 'Sidney Jones was born in 1884.',
          person_ids: ['p-deceased'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          updated_at: '2026-05-20T12:00:00.000Z',
          extensions: {
            narrative_audio: {
              file: '/media/audio/sidney-bio.mp3',
              duration_seconds: 185,
              size_bytes: 26,
            },
          },
        },
      },
      {
        action: 'create',
        entity_type: 'narrative',
        entity_id: 'n-story',
        expected_parent_revision_id: null,
        summary: 'Seed family story with narration',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'n-story',
          slug: 'homestead-story',
          kind: 'family_story',
          title: 'Homestead Crossing',
          summary: 'A multi-generational crossing.',
          body_md: 'The family crossed the valley.',
          person_ids: ['p-deceased'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          updated_at: '2026-05-18T12:00:00.000Z',
          extensions: {
            audio: {
              file: '/media/audio/homestead.m4a',
              duration_seconds: 95,
            },
          },
        },
      },
      {
        action: 'create',
        entity_type: 'narrative',
        entity_id: 'n-living',
        expected_parent_revision_id: null,
        summary: 'Seed living-linked narrative',
        has_primary_source: false,
        before_json: null,
        after_json: {
          id: 'n-living',
          slug: 'alex-garcia-story',
          kind: 'biography',
          subject_person_id: 'p-living',
          title: 'Alex Garcia Story',
          body_md: 'Private living biography.',
          person_ids: ['p-living'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          extensions: {
            narrative_audio: {
              file: '/media/audio/living-secret.mp3',
              duration_seconds: 60,
            },
          },
        },
      },
    ],
  });

  // Seed audio blobs in mediaStore
  const putBlob = async (key: string, text: string, contentType: string): Promise<void> => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await sha256Hex(bytes);
    await ports.mediaStore.put({
      key,
      body: bytes.buffer,
      contentType,
      sha256,
    });
  };
  await putBlob('media/audio/sidney-bio.mp3', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'audio/mpeg');
  await putBlob('media/audio/homestead.m4a', 'M4A_AUDIO_DATA', 'audio/mp4');
  await putBlob('media/audio/living-secret.mp3', 'LIVING_SECRET_AUDIO', 'audio/mpeg');
  await putBlob('media/portraits/sidney.jpg', 'JPEG_BYTES', 'image/jpeg');

  const server = createKinloomServer({
    siteConfig: TEST_SITE_CONFIG,
    ports,
    sessionSecret: SESSION_SECRET,
    previousSessionSecret: options?.previousSessionSecret,
    mode,
  });

  const makeUserCookie = async (email: string, role: 'admin' | 'editor'): Promise<string> => {
    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email,
        display_name: role === 'admin' ? 'Steward Admin' : 'Alex Relative',
        role,
      },
    });
    return `${PROD_SESSION_COOKIE_NAME}=${token}`;
  };

  const makeInviteCookie = async (): Promise<string> => {
    await ports.repository.createInvite({
      token: 'inv-1',
      label: 'Family Invite',
      created_by: 'steward@example.org',
      created_at: '2026-01-01T00:00:00.000Z',
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'invite_viewer',
        invite_token: 'inv-1',
        label: 'Family Invite',
      },
    });
    return `${PROD_SESSION_COOKIE_NAME}=${token}`;
  };

  return { server, ports, makeUserCookie, makeInviteCookie };
}

describe('Podcast HTTP routes (/api/podcast/*)', () => {
  it('allows signed-in user to fetch token, subscribe to RSS feed, stream audio with Range 206, and use ETag 304 without reloading snapshot', async () => {
    const { server, ports, makeUserCookie } = await setupArchive('private');
    const userCookie = await makeUserCookie('relative@example.org', 'editor');

    // 1. Fetch personal podcast token
    const tokenRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token`, {
        headers: { cookie: userCookie },
      })
    );
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get('cache-control')).toBe('no-store');
    expect(tokenRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(tokenRes.headers.get('referrer-policy')).toBe('no-referrer');

    const tokenBody = (await tokenRes.json()) as {
      token: string;
      feed_url: string;
      podcast_url: string;
      archive_mode: string;
    };
    expect(tokenBody.archive_mode).toBe('private');
    expect(tokenBody.feed_url).toContain('/api/podcast/feed.xml?token=');
    expect(tokenBody.podcast_url).toMatch(/^podcast:\/\//);
    expect(tokenBody.token.toLowerCase()).not.toContain('relative@example.org');

    // 2. Fetch RSS feed without cookies using capability token
    const feedRes = await server.fetch(new Request(tokenBody.feed_url));
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('content-type')).toContain('application/rss+xml');
    expect(feedRes.headers.get('cache-control')).toBe('private, no-cache');
    const etag = feedRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const xml = await feedRes.text();
    expect(xml).toContain('<podcast:locked>yes</podcast:locked>');
    expect(xml).toContain('<itunes:block>yes</itunes:block>');
    expect(xml).toContain('Sidney Jones Biography');
    expect(xml).toContain('Homestead Crossing');
    // Living-linked narrative omitted and living relative name scrubbed
    expect(xml).not.toContain('Alex Garcia');
    expect(xml).not.toContain('living-secret.mp3');

    // 3. Repeated request with matching If-None-Match returns 304 without calling loadActiveSnapshot()
    const snapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const notModifiedRes = await server.fetch(
      new Request(tokenBody.feed_url, {
        headers: { 'if-none-match': etag! },
      })
    );
    expect(notModifiedRes.status).toBe(304);
    expect(snapshotSpy).not.toHaveBeenCalled();
    snapshotSpy.mockRestore();

    // 4. Filter by kinds=biography
    const filteredRes = await server.fetch(new Request(`${tokenBody.feed_url}&kinds=biography`));
    expect(filteredRes.status).toBe(200);
    const filteredXml = await filteredRes.text();
    expect(filteredXml).toContain('Sidney Jones Biography');
    expect(filteredXml).not.toContain('Homestead Crossing');

    // 5. Stream enclosure URL without cookies with Range 206
    const audioUrl = `${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3?token=${encodeURIComponent(tokenBody.token)}`;
    const rangeRes = await server.fetch(
      new Request(audioUrl, {
        headers: { range: 'bytes=0-9' },
      })
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeRes.headers.get('content-range')).toBe('bytes 0-9/26');
    expect(await rangeRes.text()).toBe('ABCDEFGHIJ');

    // 6. Direct request to living-linked audio or non-narrative portrait returns 404
    const livingAudioRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/podcast/audio/audio/living-secret.mp3?token=${encodeURIComponent(tokenBody.token)}`
      )
    );
    expect(livingAudioRes.status).toBe(404);

    const portraitRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/podcast/audio/portraits/sidney.jpg?token=${encodeURIComponent(tokenBody.token)}`
      )
    );
    expect(portraitRes.status).toBe(404);

    // 7. GET /media/* remains cookie-authenticated and rejects unauthenticated requests
    const rawMediaRes = await server.fetch(new Request(`${ORIGIN}/media/audio/sidney-bio.mp3`));
    expect(rawMediaRes.status).toBe(401);
  });

  it('rotates podcast token independently of calendar token and enforces CSRF origin', async () => {
    const { server, makeUserCookie } = await setupArchive('private');
    const adminCookie = await makeUserCookie('steward@example.org', 'admin');

    // Obtain both calendar and podcast tokens
    const calRes = await server.fetch(
      new Request(`${ORIGIN}/api/calendar/token`, { headers: { cookie: adminCookie } })
    );
    const calTokenBody = (await calRes.json()) as { feed_url: string };

    const podRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token`, { headers: { cookie: adminCookie } })
    );
    const oldPod = (await podRes.json()) as { token: string; feed_url: string };

    // Cross-origin POST /api/podcast/token/rotate is rejected by CSRF check
    const csrfRejected = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token/rotate`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://evil.example.org',
        },
      })
    );
    expect(csrfRejected.status).toBe(403);

    // Same-origin rotate succeeds
    const rotateRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token/rotate`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
        },
      })
    );
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.headers.get('cache-control')).toBe('no-store');
    const newPod = (await rotateRes.json()) as { token: string; feed_url: string };
    expect(newPod.token).not.toBe(oldPod.token);

    // Old podcast token returns 401 on BOTH feed.xml and audio/*
    const oldFeedRes = await server.fetch(new Request(oldPod.feed_url));
    expect(oldFeedRes.status).toBe(401);

    const oldAudioRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3?token=${encodeURIComponent(oldPod.token)}`
      )
    );
    expect(oldAudioRes.status).toBe(401);

    // New podcast token works
    const newFeedRes = await server.fetch(new Request(newPod.feed_url));
    expect(newFeedRes.status).toBe(200);

    // Existing calendar feed token remains valid!
    const calFeedRes = await server.fetch(new Request(calTokenBody.feed_url));
    expect(calFeedRes.status).toBe(200);
  });

  it('rejects unauthenticated and invite_viewer requests for private feeds and personal tokens', async () => {
    const { server, makeInviteCookie } = await setupArchive('private');
    const inviteCookie = await makeInviteCookie();

    const anonToken = await server.fetch(new Request(`${ORIGIN}/api/podcast/token`));
    expect(anonToken.status).toBe(401);

    const inviteToken = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token`, { headers: { cookie: inviteCookie } })
    );
    expect(inviteToken.status).toBe(403);

    const anonFeed = await server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(anonFeed.status).toBe(401);

    const anonAudio = await server.fetch(new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`));
    expect(anonAudio.status).toBe(401);
  });

  it('verifies tokens signed with SESSION_SECRET_PREVIOUS during rotation', async () => {
    const { server, ports } = await setupArchive('private', {
      previousSessionSecret: PREVIOUS_SECRET,
    });
    const prevToken = await signPodcastToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'relative@example.org',
        nonce: 1,
        issuedAtUnix: Math.floor(ports.clock.now().getTime() / 1000),
      },
      PREVIOUS_SECRET
    );

    const feedRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/feed.xml?token=${encodeURIComponent(prevToken)}`)
    );
    expect(feedRes.status).toBe(200);

    const audioRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3?token=${encodeURIComponent(prevToken)}`)
    );
    expect(audioRes.status).toBe(200);
  });

  it('serves untokenized RSS feed and public audio enclosures in public mode while excluding living people', async () => {
    const { server } = await setupArchive('public');

    const feedRes = await server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
    const xml = await feedRes.text();
    expect(xml).toContain('Sidney Jones Biography');
    expect(xml).not.toContain('Alex Garcia');
    expect(xml).not.toContain('?token=');

    const audioRes = await server.fetch(new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`));
    expect(audioRes.status).toBe(200);
    expect(await audioRes.text()).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    const livingRes = await server.fetch(new Request(`${ORIGIN}/api/podcast/audio/audio/living-secret.mp3`));
    expect(livingRes.status).toBe(404);
  });

  it('falls back to getUser + upsertUser when repository lacks bumpUserPodcastTokenNonce', async () => {
    const { server, ports, makeUserCookie } = await setupArchive('private');
    Object.assign(ports.repository, { bumpUserPodcastTokenNonce: undefined });
    const userCookie = await makeUserCookie('relative@example.org', 'editor');

    const rotateRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/token/rotate`, {
        method: 'POST',
        headers: { cookie: userCookie, origin: ORIGIN },
      })
    );
    expect(rotateRes.status).toBe(200);
    const updatedUser = await ports.repository.getUser('relative@example.org');
    expect(updatedUser?.podcast_token_nonce).toBe(2);
  });
});
