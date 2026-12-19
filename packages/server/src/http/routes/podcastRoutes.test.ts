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

async function setupArchive(
  mode: 'public' | 'private',
  options?: { previousSessionSecret?: string; siteConfig?: KinloomSiteConfig; initialIso?: string }
) {
  const siteConfig = options?.siteConfig ?? TEST_SITE_CONFIG;
  const ports = createInMemoryServerPorts(siteConfig, {
    initialIso: options?.initialIso ?? '2026-06-01T12:00:00.000Z',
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
    siteConfig,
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

  it('supports HEAD on /api/podcast/feed.xml and /api/podcast/audio/* and emits exact Content-Length on 206 byte ranges', async () => {
    const { server, ports } = await setupArchive('public');

    const getFeed = await server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(getFeed.status).toBe(200);
    const getXml = await getFeed.text();
    const expectedFeedBytes = new TextEncoder().encode(getXml).byteLength;
    expect(getFeed.headers.get('content-length')).toBe(String(expectedFeedBytes));

    const headFeed = await server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`, { method: 'HEAD' }));
    expect(headFeed.status).toBe(200);
    expect(headFeed.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8');
    expect(headFeed.headers.get('content-length')).toBe(String(expectedFeedBytes));
    expect(headFeed.headers.get('etag')).toBe(getFeed.headers.get('etag'));
    expect(await headFeed.text()).toBe('');

    const headNotModified = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/feed.xml`, {
        method: 'HEAD',
        headers: { 'if-none-match': headFeed.headers.get('etag') ?? '' },
      })
    );
    expect(headNotModified.status).toBe(304);
    expect(await headNotModified.text()).toBe('');

    // Simulate R2-like adapter where sizeBytes on a range response reports the TOTAL object size (26)
    // rather than the slice size (5): route must still emit Content-Length: 5 for bytes 2-6/26.
    const originalGet = ports.mediaStore.get.bind(ports.mediaStore);
    vi.spyOn(ports.mediaStore, 'get').mockImplementation(async (key, opts) => {
      const obj = await originalGet(key, opts);
      if (!obj || !opts?.range) {
        return obj;
      }
      return {
        ...obj,
        sizeBytes: obj.range?.total ?? 26,
      };
    });

    const partialGet = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, {
        headers: { range: 'bytes=2-6' },
      })
    );
    expect(partialGet.status).toBe(206);
    expect(partialGet.headers.get('content-range')).toBe('bytes 2-6/26');
    expect(partialGet.headers.get('content-length')).toBe('5');
    expect(partialGet.headers.get('accept-ranges')).toBe('bytes');
    expect(await partialGet.text()).toBe('CDEFG');

    const headAudioFull = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, { method: 'HEAD' })
    );
    expect(headAudioFull.status).toBe(200);
    expect(headAudioFull.headers.get('content-length')).toBe('26');
    expect(headAudioFull.headers.get('accept-ranges')).toBe('bytes');
    expect(await headAudioFull.text()).toBe('');

    const headAudioRange = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, {
        method: 'HEAD',
        headers: { range: 'bytes=0-3' },
      })
    );
    expect(headAudioRange.status).toBe(206);
    expect(headAudioRange.headers.get('content-range')).toBe('bytes 0-3/26');
    expect(headAudioRange.headers.get('content-length')).toBe('4');
    expect(await headAudioRange.text()).toBe('');
  });

  it('caches eligible deceased-only audio allowlist by headRevisionId across repeated 206 chunks and invalidates on archive edits', async () => {
    const { server, ports } = await setupArchive('public');
    const snapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const loadByTypesSpy = vi.spyOn(ports.repository, 'loadActiveEntitiesByTypes');

    // First 206 chunk loads only person + narrative once and caches the eligible allowlist for headRevisionId
    const chunk1 = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, {
        headers: { range: 'bytes=0-3' },
      })
    );
    expect(chunk1.status).toBe(206);
    expect(await chunk1.text()).toBe('ABCD');
    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadByTypesSpy).toHaveBeenCalledWith(['person', 'narrative']);

    // Subsequent 206 chunks and HEAD probes at the same headRevisionId reuse the cached allowlist
    const chunk2 = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, {
        headers: { range: 'bytes=4-7' },
      })
    );
    expect(chunk2.status).toBe(206);
    expect(await chunk2.text()).toBe('EFGH');

    const chunk3 = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3`, {
        method: 'HEAD',
        headers: { range: 'bytes=8-11' },
      })
    );
    expect(chunk3.status).toBe(206);
    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // Committing a new revision advances headRevisionId and invalidates the allowlist cache
    const newAudioBytes = new TextEncoder().encode('0123456789');
    await ports.mediaStore.put({
      key: 'media/audio/second-story.mp3',
      body: newAudioBytes.buffer.slice(0),
      contentType: 'audio/mpeg',
      sha256: await sha256Hex(newAudioBytes),
    });
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward Admin', author_type: 'human' },
      nowIso: '2026-06-02T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'n-second',
          expected_parent_revision_id: null,
          summary: 'Add second narrated story',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'n-second',
            slug: 'second-story',
            title: 'Second Historical Story',
            kind: 'family_story',
            body_md: 'A newly added historical family story.',
            person_ids: ['p-deceased'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            extensions: {
              narrative_audio: {
                file: '/media/audio/second-story.mp3',
                size_bytes: 10,
              },
            },
          },
        },
      ],
    });

    const newAudioRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/second-story.mp3`, {
        headers: { range: 'bytes=0-4' },
      })
    );
    expect(newAudioRes.status).toBe(206);
    expect(newAudioRes.headers.get('content-length')).toBe('5');
    expect(await newAudioRes.text()).toBe('01234');
    expect(snapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
  });

  it('uses siteConfig.privacy.referenceYear over clock.currentYear() when filtering living people from podcast feed and audio', async () => {
    // Person born in 1924 with no death date:
    // - At clock year 2026 (2026 - 1924 = 102 >= 101): would look deceased!
    // - At configured siteConfig.privacy.referenceYear 2020 (2020 - 1924 = 96 < 101): MUST be treated as living!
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
    const { server, ports } = await setupArchive('public', {
      siteConfig: pinnedYearConfig,
      initialIso: '2026-06-01T12:00:00.000Z',
    });

    const cutoffAudioBytes = new TextEncoder().encode('CUTOFF-AUDIO');
    await ports.mediaStore.put({
      key: 'media/audio/cutoff-person.mp3',
      body: cutoffAudioBytes.buffer.slice(0),
      contentType: 'audio/mpeg',
      sha256: await sha256Hex(cutoffAudioBytes),
    });
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward Admin', author_type: 'human' },
      nowIso: '2026-06-01T12:05:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-cutoff',
          expected_parent_revision_id: null,
          summary: 'Add person born in 1924 with no death date',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-cutoff',
            slug: 'morgan-lee-1924',
            given_name: 'Morgan',
            surname: 'Lee',
            full_name: 'Morgan Lee',
            sex: 'U',
            birth_edtf: '1924-05-10',
            is_living: false,
            lineage_group: 'direct',
            alt_names: [],
            portrait_url: null,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'n-cutoff',
          expected_parent_revision_id: null,
          summary: 'Add biography for cutoff person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'n-cutoff',
            slug: 'morgan-lee-bio',
            title: 'Morgan Lee Biography',
            kind: 'biography',
            subject_person_id: 'p-cutoff',
            body_md: 'Private biography that must stay excluded under referenceYear 2020.',
            person_ids: ['p-cutoff'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            extensions: {
              narrative_audio: {
                file: '/media/audio/cutoff-person.mp3',
                size_bytes: cutoffAudioBytes.byteLength,
              },
            },
          },
        },
      ],
    });

    const feedRes = await server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(feedRes.status).toBe(200);
    const xml = await feedRes.text();
    expect(xml).toContain('Sidney Jones Biography');
    expect(xml).not.toContain('Morgan Lee');
    expect(xml).not.toContain('cutoff-person.mp3');

    const cutoffAudioRes = await server.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/cutoff-person.mp3`)
    );
    expect(cutoffAudioRes.status).toBe(404);
  });

  it('coalesces concurrent cold podcast feed loads, isolates per-user tokens, reuses cache for audio, recovers on error, and falls back to loadActiveSnapshot', async () => {
    const { server, ports, makeUserCookie } = await setupArchive('private');
    const user1Cookie = await makeUserCookie('relative@example.org', 'editor');
    const user2Cookie = await makeUserCookie('steward@example.org', 'admin');

    const tok1 = (await (
      await server.fetch(new Request(`${ORIGIN}/api/podcast/token`, { headers: { cookie: user1Cookie } }))
    ).json()) as { token: string; feed_url: string };
    const tok2 = (await (
      await server.fetch(new Request(`${ORIGIN}/api/podcast/token`, { headers: { cookie: user2Cookie } }))
    ).json()) as { token: string; feed_url: string };
    expect(tok1.token).not.toBe(tok2.token);

    const origLoadByTypes = ports.repository.loadActiveEntitiesByTypes!.bind(ports.repository);
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const loadByTypesSpy = vi
      .spyOn(ports.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        await gate;
        return origLoadByTypes(types);
      });
    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');

    // Concurrent cold requests with different tokens and kinds coalesce into one targeted load
    const p1 = server.fetch(new Request(tok1.feed_url));
    const p2 = server.fetch(new Request(`${tok2.feed_url}&kinds=biography`));
    releaseGate();
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const [xml1, xml2] = await Promise.all([res1.text(), res2.text()]);
    expect(xml1).toContain(encodeURIComponent(tok1.token));
    expect(xml1).not.toContain(encodeURIComponent(tok2.token));
    expect(xml1).toContain('Sidney Jones Biography');
    expect(xml1).toContain('Homestead Crossing');

    expect(xml2).toContain(encodeURIComponent(tok2.token));
    expect(xml2).not.toContain(encodeURIComponent(tok1.token));
    expect(xml2).toContain('Sidney Jones Biography');
    expect(xml2).not.toContain('Homestead Crossing');

    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadByTypesSpy).toHaveBeenCalledWith(['person', 'narrative']);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // Subsequent non-304 feed request and audio range request reuse the same cache with zero entity loads
    const warmFeedRes = await server.fetch(new Request(`${tok1.feed_url}&kinds=family_story`));
    expect(warmFeedRes.status).toBe(200);
    const warmXml = await warmFeedRes.text();
    expect(warmXml).toContain('Homestead Crossing');
    expect(warmXml).not.toContain('Sidney Jones Biography');

    const audioRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/podcast/audio/audio/sidney-bio.mp3?token=${encodeURIComponent(tok1.token)}`,
        { headers: { range: 'bytes=0-3' } }
      )
    );
    expect(audioRes.status).toBe(206);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // Transient error clears in-flight promise so subsequent request succeeds
    const failEnv = await setupArchive('public');
    const origFailLoad = failEnv.ports.repository.loadActiveEntitiesByTypes!.bind(failEnv.ports.repository);
    let failOnce = true;
    vi.spyOn(failEnv.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient podcast DB error');
      }
      return origFailLoad(types);
    });
    expect((await failEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`))).status).toBe(500);
    expect((await failEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`))).status).toBe(200);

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
    const fallbackRes = await fallbackServer.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain('Sidney Jones Biography');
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
    const slowPodPromise = raceEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    await raceRev1Started;
    const fastPodRes = await raceEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(fastPodRes.status).toBe(200);
    expect(fastPodRes.headers.get('etag')).toContain('pod-r3-');
    releaseRaceRev1();
    const slowPodRes = await slowPodPromise;
    expect(slowPodRes.status).toBe(200);
    expect(slowPodRes.headers.get('etag')).toContain('pod-r1-');
    // Subsequent rev-3 request still hits rev-3 cache (slow rev-1 did not overwrite it)
    const cachedPodRes = await raceEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(cachedPodRes.status).toBe(200);
    expect(cachedPodRes.headers.get('etag')).toContain('pod-r3-');
    expect(raceLoadSpy).toHaveBeenCalledTimes(2);
  });

  it('serves 1400x1400 podcast artwork PNG with rasterizer, fallback to /icon-512.png, and private auth enforcement', async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const rasterizeSpy = vi.fn().mockResolvedValue(fakePng);
    const cacheMap = new Map<string, Uint8Array>();

    // 1. Public archive with rasterizer and cache
    const pubEnv = await setupArchive('public');
    const pubServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: {
        ...pubEnv.ports,
        ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
        ogImageCache: {
          async get(key) {
            return cacheMap.get(key) ?? null;
          },
          async put(key, bytes) {
            cacheMap.set(key, bytes);
          },
        },
      },
      sessionSecret: SESSION_SECRET,
      mode: 'public',
    });

    const feedRes = await pubServer.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml`));
    expect(feedRes.status).toBe(200);
    const feedXml = await feedRes.text();
    expect(feedXml).toContain(`<itunes:image href="${ORIGIN}/api/podcast/artwork.png" />`);
    expect(feedXml).toContain(`<url>${ORIGIN}/api/podcast/artwork.png</url>`);

    const artRes = await pubServer.fetch(new Request(`${ORIGIN}/api/podcast/artwork.png`));
    expect(artRes.status).toBe(200);
    expect(artRes.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await artRes.arrayBuffer())).toEqual(fakePng);
    expect(rasterizeSpy).toHaveBeenCalledTimes(1);
    expect(rasterizeSpy).toHaveBeenCalledWith(expect.stringContaining('viewBox="0 0 1400 1400"'), {
      width: 1400,
      height: 1400,
    });

    // HEAD request reuses in-memory cache without re-rasterizing
    const headArtRes = await pubServer.fetch(
      new Request(`${ORIGIN}/api/podcast/artwork.png`, { method: 'HEAD' })
    );
    expect(headArtRes.status).toBe(200);
    expect(headArtRes.headers.get('content-type')).toBe('image/png');
    expect(headArtRes.headers.get('content-length')).toBe(String(fakePng.byteLength));
    expect((await headArtRes.arrayBuffer()).byteLength).toBe(0);
    expect(rasterizeSpy).toHaveBeenCalledTimes(1);

    // 2. Private archive enforces 401 without token/session, 200 with valid token or session
    const privEnv = await setupArchive('private');
    const privServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: {
        ...privEnv.ports,
        ogImageRasterizer: { rasterizeSvgToPng: rasterizeSpy },
      },
      sessionSecret: SESSION_SECRET,
      mode: 'private',
    });

    const unauthArt = await privServer.fetch(new Request(`${ORIGIN}/api/podcast/artwork.png`));
    expect(unauthArt.status).toBe(401);

    const sessionCookie = await privEnv.makeUserCookie('steward@example.org', 'admin');
    const tokRes = await privServer.fetch(
      new Request(`${ORIGIN}/api/podcast/token`, { headers: { cookie: sessionCookie } })
    );
    const tokJson = (await tokRes.json()) as { token: string };

    const privFeedRes = await privServer.fetch(
      new Request(`${ORIGIN}/api/podcast/feed.xml?token=${encodeURIComponent(tokJson.token)}`)
    );
    expect(privFeedRes.status).toBe(200);
    const privFeedXml = await privFeedRes.text();
    expect(privFeedXml).toContain(
      `<itunes:image href="${ORIGIN}/api/podcast/artwork.png?token=${encodeURIComponent(tokJson.token)}" />`
    );

    const tokenArt = await privServer.fetch(
      new Request(`${ORIGIN}/api/podcast/artwork.png?token=${encodeURIComponent(tokJson.token)}`)
    );
    expect(tokenArt.status).toBe(200);
    expect(tokenArt.headers.get('content-type')).toBe('image/png');
    expect(tokenArt.headers.get('cache-control')).toBe('private, no-store');

    const sessionArt = await privServer.fetch(
      new Request(`${ORIGIN}/api/podcast/artwork.png`, { headers: { cookie: sessionCookie } })
    );
    expect(sessionArt.status).toBe(200);

    // 3. Fallback to /icon-512.png via assetHandler when rasterizer is omitted
    const iconBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
    const fallbackAssetServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: {
        ...pubEnv.ports,
        assetHandler: {
          async fetch(req: Request): Promise<Response> {
            if (new URL(req.url).pathname === '/icon-512.png') {
              return new Response(req.method === 'HEAD' ? null : iconBytes, {
                status: 200,
                headers: { 'content-type': 'image/png' },
              });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
      },
      sessionSecret: SESSION_SECRET,
      mode: 'public',
    });

    const fallbackArt = await fallbackAssetServer.fetch(new Request(`${ORIGIN}/api/podcast/artwork.png`));
    expect(fallbackArt.status).toBe(200);
    expect(fallbackArt.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await fallbackArt.arrayBuffer())).toEqual(iconBytes);

    // 4. Fallback 302 redirect to /icon-512.png when neither rasterizer nor assetHandler serves PNG
    const redirectArt = await pubEnv.server.fetch(new Request(`${ORIGIN}/api/podcast/artwork.png`));
    expect(redirectArt.status).toBe(302);
    expect(redirectArt.headers.get('location')).toBe('/icon-512.png');
  });

  it('indexes non-living documentary stories into RSS and audio allowlist while excluding living documentaries', async () => {
    const pubEnv = await setupArchive('public');
    const docAudioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 10, 20, 30, 40, 50]);
    const livingDocAudioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 99, 98, 97]);
    await pubEnv.ports.mediaStore.put({
      key: 'media/audio/sidney-homestead-doc.mp3',
      body: docAudioBytes.buffer,
      contentType: 'audio/mpeg',
      sha256: await sha256Hex(docAudioBytes),
    });
    await pubEnv.ports.mediaStore.put({
      key: 'media/audio/alex-living-doc.mp3',
      body: livingDocAudioBytes.buffer,
      contentType: 'audio/mpeg',
      sha256: await sha256Hex(livingDocAudioBytes),
    });

    const manifest = {
      version: 1,
      updatedAt: '2026-06-01T12:00:00.000Z',
      stories: [
        {
          id: 'doc-sidney',
          slug: 'sidney-homestead',
          personId: 'p-deceased',
          personName: 'Sidney Jones',
          title: 'Sidney Homestead Documentary',
          summary: 'A narrated documentary remembering Sidney Jones with Alex Garcia.',
          format: 'documentary',
          beatCount: 1,
          durationMs: 125_000,
          citationCount: 0,
          publishedAt: '2026-05-20T12:00:00.000Z',
        },
        {
          id: 'doc-living',
          slug: 'alex-living-story',
          personId: 'p-living',
          personName: 'Alex Garcia',
          title: 'Alex Garcia Living Documentary',
          summary: 'Private living documentary.',
          format: 'documentary',
          beatCount: 1,
          durationMs: 60_000,
          citationCount: 0,
          publishedAt: '2026-05-21T12:00:00.000Z',
        },
      ],
    };

    const deceasedStoryJson = {
      schemaVersion: 1,
      id: 'doc-sidney',
      slug: 'sidney-homestead',
      personId: 'p-deceased',
      personName: 'Sidney Jones',
      title: 'Sidney Homestead Documentary',
      summary: 'A narrated documentary remembering Sidney Jones with Alex Garcia.',
      publishedAt: '2026-05-20T12:00:00.000Z',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: {
        asset: '/media/audio/sidney-homestead-doc.mp3',
        durationMs: 125_000,
      },
      beats: [
        {
          id: 'b-1',
          title: 'Arrival',
          startMs: 0,
          durationMs: 125_000,
          narration: 'Sidney arrived in 1898.',
          caption: '1898 arrival',
          citationIds: [],
        },
      ],
    };

    const livingStoryJson = {
      schemaVersion: 1,
      id: 'doc-living',
      slug: 'alex-living-story',
      personId: 'p-living',
      personName: 'Alex Garcia',
      title: 'Alex Garcia Living Documentary',
      summary: 'Private living documentary.',
      publishedAt: '2026-05-21T12:00:00.000Z',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: {
        asset: '/media/audio/alex-living-doc.mp3',
        durationMs: 60_000,
      },
      beats: [
        {
          id: 'b-1',
          title: 'Today',
          startMs: 0,
          durationMs: 60_000,
          narration: 'Living person narration.',
          caption: 'Living caption',
          citationIds: [],
        },
      ],
    };

    const docServer = createKinloomServer({
      siteConfig: TEST_SITE_CONFIG,
      ports: {
        ...pubEnv.ports,
        assetHandler: {
          async fetch(req: Request): Promise<Response> {
            const path = new URL(req.url).pathname;
            if (path === '/stories/stories-manifest.json') {
              return new Response(JSON.stringify(manifest), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            if (path === '/stories/sidney-homestead.story.json') {
              return new Response(JSON.stringify(deceasedStoryJson), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            if (path === '/stories/alex-living-story.story.json') {
              return new Response(JSON.stringify(livingStoryJson), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
      },
      sessionSecret: SESSION_SECRET,
      mode: 'public',
    });

    const docOnlyRes = await docServer.fetch(new Request(`${ORIGIN}/api/podcast/feed.xml?kinds=documentary`));
    expect(docOnlyRes.status).toBe(200);
    const docXml = await docOnlyRes.text();
    expect(docXml).toContain('Sidney Homestead Documentary');
    expect(docXml).toContain('/api/podcast/audio/audio/sidney-homestead-doc.mp3');
    expect(docXml).not.toContain('Alex Garcia');
    expect(docXml).not.toContain('alex-living-doc.mp3');
    expect(docXml).not.toContain('Sidney Jones Biography');

    // Non-living documentary audio streams cleanly
    const okAudio = await docServer.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/sidney-homestead-doc.mp3`)
    );
    expect(okAudio.status).toBe(200);
    expect(new Uint8Array(await okAudio.arrayBuffer())).toEqual(docAudioBytes);

    // Living-person documentary audio returns 404
    const blockedAudio = await docServer.fetch(
      new Request(`${ORIGIN}/api/podcast/audio/audio/alex-living-doc.mp3`)
    );
    expect(blockedAudio.status).toBe(404);
  });
});
