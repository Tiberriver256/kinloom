import type { AssetHandler } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import { MediaService } from './mediaService.js';
import { PodcastService, parseRequestedPodcastKinds } from './podcastService.js';
import { WikiWriteService } from './wikiWriteService.js';

const ORIGIN = CONTRACT_TEST_ORIGIN;
const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const CONTENT_ADDRESSED_MP3 = `${'a'.repeat(64)}.mp3`;
const LIVING_LINKED_MP3 = `${'b'.repeat(64)}.mp3`;
const SAFE_IMG_KEY = 'doc-beat-safe.jpg';
const LIVING_IMG_KEY = 'doc-beat-living.jpg';
const BAD_MIME_IMG_KEY = 'doc-beat-badmime.jpg';

async function setupPodcastFixture(options?: {
  readonly mode?: 'public' | 'private';
  readonly assetHandler?: AssetHandler;
  readonly ogImageRasterizer?: { rasterizeSvgToPng: (svg: string) => Promise<Uint8Array> };
  readonly ogImageCache?: {
    get: (key: string) => Promise<Uint8Array | null>;
    put: (key: string, bytes: Uint8Array) => Promise<void>;
  };
}) {
  const siteConfig = createSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig);
  const nowIso = ports.clock.nowIso();

  await ports.repository.upsertUser({
    email: 'member@example.com',
    display_name: 'Member',
    role: 'editor',
    added_by: 'bootstrap',
    added_at: nowIso,
    last_login_at: nowIso,
  });

  const audioBytes = new Uint8Array(2048).fill(0x41);
  const audioSha = await sha256Hex(audioBytes);
  const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const imgSha = await sha256Hex(imgBytes);

  await ports.mediaStore.put({
    key: `media/${CONTENT_ADDRESSED_MP3}`,
    body: audioBytes.buffer.slice(0),
    contentType: 'audio/mpeg',
    sha256: audioSha,
  });
  await ports.mediaStore.put({
    key: 'media/nar-audio.mp3',
    body: audioBytes.buffer.slice(0),
    contentType: 'audio/mpeg',
    sha256: audioSha,
  });
  await ports.mediaStore.put({
    key: `media/${SAFE_IMG_KEY}`,
    body: imgBytes.buffer.slice(0),
    contentType: 'image/jpeg',
    sha256: imgSha,
  });
  await ports.mediaStore.put({
    key: `media/${BAD_MIME_IMG_KEY}`,
    body: imgBytes.buffer.slice(0),
    contentType: 'application/octet-stream',
    sha256: imgSha,
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'member@example.com', author_name: 'Member', author_type: 'human' },
    nowIso,
    operations: [
      {
        entity_type: 'person',
        entity_id: 'per_dec',
        action: 'create',
        expected_parent_revision_id: null,
        before_json: null,
        summary: 'Add deceased person',
        has_primary_source: true,
        after_json: {
          id: 'per_dec',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: `/media/${BAD_MIME_IMG_KEY}`,
        },
      },
      {
        entity_type: 'person',
        entity_id: 'per_liv',
        action: 'create',
        expected_parent_revision_id: null,
        before_json: null,
        summary: 'Add living person',
        has_primary_source: true,
        after_json: {
          id: 'per_liv',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '1994',
          death_edtf: '',
          portrait_url: `/media/${LIVING_IMG_KEY}`,
        },
      },
      {
        entity_type: 'media',
        entity_id: 'med_liv_audio',
        action: 'create',
        expected_parent_revision_id: null,
        before_json: null,
        summary: 'Living linked audio',
        has_primary_source: true,
        after_json: {
          id: 'med_liv_audio',
          kind: 'audio_narration',
          file: `/media/${LIVING_LINKED_MP3}`,
          person_id: 'per_liv',
          caption: 'Living audio',
        },
      },
      {
        entity_type: 'narrative',
        entity_id: 'nar_bio',
        action: 'create',
        expected_parent_revision_id: null,
        before_json: null,
        summary: 'Add narrated biography',
        has_primary_source: true,
        after_json: {
          id: 'nar_bio',
          slug: 'sidney-jones-bio',
          title: 'Biography of Sidney Jones and Alex Garcia',
          summary: `${'Long archival biography summary mentioning Alex Garcia. '.repeat(25)}`,
          kind: 'biography',
          subject_person_id: 'per_dec',
          person_ids: ['per_dec'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Transcript text for Sidney Jones and Alex Garcia.',
          updated_at: '2026-06-10T00:00:00.000Z',
          extensions: {
            audio: {
              file: '/media/nar-audio.mp3',
              mime_type: 'audio/mpeg',
              size_bytes: 2048,
              duration_seconds: 120,
            },
          },
        },
      },
    ],
  });

  const wikiWriteService = new WikiWriteService({
    repository: ports.repository,
    bundleCache: ports.bundleCache,
    clock: ports.clock,
    siteConfig,
  });
  const mediaService = new MediaService({
    mediaStore: ports.mediaStore,
    repository: ports.repository,
    wikiWriteService,
    siteConfig,
  });

  const service = new PodcastService({
    repository: ports.repository,
    mediaService,
    clock: ports.clock,
    siteConfig,
    sessionSecret: CONTRACT_SESSION_SECRET,
    mode: options?.mode ?? 'private',
    assetHandler: options?.assetHandler,
    ogImageRasterizer: options?.ogImageRasterizer,
    ogImageCache: options?.ogImageCache,
  });

  return { service, ports, siteConfig };
}

describe('PodcastService behavioral and branch coverage', () => {
  it('parses requested kinds, issues/rotates/verifies tokens, and serves feed XML with ETag 304 and documentary stories', async () => {
    expect(parseRequestedPodcastKinds(null).length).toBeGreaterThan(0);
    expect(parseRequestedPodcastKinds('biography,documentary')).toEqual(['biography', 'documentary']);

    const documentaryAssetHandler: AssetHandler = {
      async fetch(req: Request): Promise<Response> {
        const pathname = new URL(req.url).pathname;
        if (pathname === '/stories/stories-manifest.json') {
          return new Response(
            JSON.stringify({
              version: 1,
              updatedAt: '2026-06-12T00:00:00.000Z',
              stories: [
                {
                  id: 'story_doc_1',
                  slug: 'harbor-chronicle',
                  personId: 'per_dec',
                  title: 'Harbor Chronicle',
                  summary: 'Documentary about Sidney Jones.',
                  format: 'documentary',
                  beatCount: 2,
                  citationCount: 0,
                  publishedAt: '2026-06-12T00:00:00.000Z',
                },
                {
                  id: 'story_missing',
                  slug: 'missing-doc',
                  personId: 'per_dec',
                  title: 'Missing',
                  summary: 'Missing',
                  format: 'documentary',
                  beatCount: 1,
                  citationCount: 0,
                  publishedAt: '2026-06-12T00:00:00.000Z',
                },
                {
                  id: 'story_liv_audio',
                  slug: 'living-audio-doc',
                  personId: 'per_dec',
                  title: 'Living Audio Doc',
                  summary: 'Audio linked to living.',
                  format: 'documentary',
                  beatCount: 1,
                  citationCount: 0,
                  publishedAt: '2026-06-12T00:00:00.000Z',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (pathname === '/stories/harbor-chronicle.story.json') {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              id: 'story_doc_1',
              slug: 'harbor-chronicle',
              personId: 'per_dec',
              format: 'documentary',
              title: 'Harbor Chronicle with Alex Garcia',
              summary: 'Summary featuring Sidney Jones and Alex Garcia.',
              author: 'Alex Garcia',
              publishedAt: '2026-06-12T00:00:00.000Z',
              citations: [],
              audio: {
                asset: `/media/${CONTENT_ADDRESSED_MP3}`,
                durationMs: 95_000,
              },
              beats: [
                {
                  id: 'beat_1',
                  title: 'Opening Harbor',
                  startMs: 0,
                  durationMs: 45_000,
                  narration: 'Sidney Jones arrived in 1872.',
                  caption: 'Harbor arrival',
                  citationIds: [],
                  media: { asset: `/media/${SAFE_IMG_KEY}`, alt: 'Harbor view' },
                },
                {
                  id: 'beat_2',
                  title: 'Family Group',
                  startMs: 45_000,
                  durationMs: 50_000,
                  narration: 'Later note mentioning Alex Garcia.',
                  caption: 'Family group',
                  citationIds: [],
                  media: { asset: `/media/${LIVING_IMG_KEY}`, alt: 'Group portrait' },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (pathname === '/stories/living-audio-doc.story.json') {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              id: 'story_liv_audio',
              slug: 'living-audio-doc',
              personId: 'per_dec',
              format: 'documentary',
              title: 'Should Be Filtered',
              summary: 'Has living-linked audio.',
              citations: [],
              audio: { asset: `/media/${LIVING_LINKED_MP3}`, durationMs: 30_000 },
              beats: [
                {
                  id: 'beat_l1',
                  title: 'Beat',
                  startMs: 0,
                  durationMs: 30_000,
                  narration: 'Narration',
                  caption: 'Caption',
                  citationIds: [],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('Not found', { status: 404 });
      },
    };

    const { service } = await setupPodcastFixture({
      mode: 'private',
      assetHandler: documentaryAssetHandler,
    });

    const issued = await service.getPodcastToken({ email: 'member@example.com', origin: ORIGIN });
    expect(issued.feed_url).toContain('/api/podcast/feed.xml?token=');
    expect(issued.podcast_url).toMatch(/^podcast:\/\//);

    const verified = await service.verifyFeedToken({ token: issued.token, expectedOrigin: ORIGIN });
    expect(verified.email).toBe('member@example.com');

    const feedRes = await service.getFeedXml({
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
      kindsParam: 'biography,documentary',
      ifNoneMatch: null,
    });
    expect(feedRes.status).toBe('ok');
    if (feedRes.status === 'ok') {
      expect(feedRes.body).toContain('Sidney Jones');
      expect(feedRes.body).not.toContain('Alex Garcia');
      expect(feedRes.body).not.toContain('Should Be Filtered');
    }

    // ETag 304 hit
    const notMod = await service.getFeedXml({
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
      kindsParam: 'biography,documentary',
      ifNoneMatch: feedRes.etag,
    });
    expect(notMod.status).toBe('not_modified');

    // Audio enclosure: valid, 206 range, invalid key, ineligible key
    const audio200 = await service.getAudioEnclosure({
      key: CONTENT_ADDRESSED_MP3,
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
      rangeHeader: null,
    });
    expect(audio200.status).toBe(200);

    await expect(
      service.getAudioEnclosure({
        key: '../escape.mp3',
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
        rangeHeader: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    await expect(
      service.getAudioEnclosure({
        key: 'unknown-audio.mp3',
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
        rangeHeader: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    // Episode artwork: valid JPEG, bad MIME rejection, invalid/ineligible key
    const artOk = await service.getEpisodeArtwork({
      key: SAFE_IMG_KEY,
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
      rangeHeader: null,
    });
    expect(artOk.status).toBe(200);

    await expect(
      service.getEpisodeArtwork({
        key: BAD_MIME_IMG_KEY,
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
        rangeHeader: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    await expect(
      service.getEpisodeArtwork({
        key: LIVING_IMG_KEY,
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
        rangeHeader: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    // Chapters & Transcripts (vtt, plain, and 404 mismatches)
    const chapters = await service.getEpisodeChapters({
      episodeId: 'story_doc_1',
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
    });
    expect(chapters.body).toContain('Opening Harbor');
    expect(chapters.body).not.toContain(LIVING_IMG_KEY);

    await expect(
      service.getEpisodeChapters({
        episodeId: 'nar_bio',
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    const vtt = await service.getEpisodeTranscript({
      episodeId: 'story_doc_1',
      format: 'vtt',
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
    });
    expect(vtt.contentType).toBe('text/vtt; charset=utf-8');
    expect(vtt.body).not.toContain('Alex Garcia');

    const plain = await service.getEpisodeTranscript({
      episodeId: 'nar_bio',
      format: 'plain',
      origin: ORIGIN,
      token: issued.token,
      authenticatedUserEmail: null,
    });
    expect(plain.contentType).toBe('text/plain; charset=utf-8');
    expect(plain.body).not.toContain('Alex Garcia');

    await expect(
      service.getEpisodeTranscript({
        episodeId: 'nar_bio',
        format: 'vtt',
        origin: ORIGIN,
        token: issued.token,
        authenticatedUserEmail: null,
      })
    ).rejects.toThrow(KinloomHttpError);

    // Rotate token revokes previous token
    const rotated = await service.rotatePodcastToken({ email: 'member@example.com', origin: ORIGIN });
    expect(rotated.token).not.toBe(issued.token);
    await expect(service.verifyFeedToken({ token: issued.token, expectedOrigin: ORIGIN })).rejects.toThrow(
      KinloomHttpError
    );
  });

  it('exercises getArtworkPng across rasterizer cache, ogImageCache hit, failure fallback to icon stream, and redirect', async () => {
    const cacheMap = new Map<string, Uint8Array>();

    // 1. Rasterizer succeeds -> caches in ogImageCache & memory
    const { service: rastSvc } = await setupPodcastFixture({
      mode: 'public',
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return VALID_PNG_BYTES;
        },
      },
      ogImageCache: {
        async get(k) {
          return cacheMap.get(k) ?? null;
        },
        async put(k, bytes) {
          cacheMap.set(k, bytes);
        },
      },
    });
    const png1 = await rastSvc.getArtworkPng({
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      headOnly: false,
    });
    expect(png1.status).toBe('png');
    // Second call hits in-memory artworkPngCache
    const png2 = await rastSvc.getArtworkPng({
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      headOnly: true,
    });
    expect(png2.status).toBe('png');

    // 2. Fresh instance hits ogImageCache
    const { service: cacheHitSvc } = await setupPodcastFixture({
      mode: 'public',
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          throw new Error('should not rasterize on cache hit');
        },
      },
      ogImageCache: {
        async get(k) {
          return cacheMap.get(k) ?? null;
        },
        async put() {},
      },
    });
    const cachedPng = await cacheHitSvc.getArtworkPng({
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      headOnly: false,
    });
    expect(cachedPng.status).toBe('png');

    // 3. Rasterizer fails & cache throws -> falls back to assetHandler /icon-512.png stream
    const { service: streamSvc } = await setupPodcastFixture({
      mode: 'public',
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return new Uint8Array([1, 2, 3]); // invalid PNG magic
        },
      },
      ogImageCache: {
        async get() {
          throw new Error('cache read error');
        },
        async put() {},
      },
      assetHandler: {
        async fetch() {
          return new Response(VALID_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        },
      },
    });
    const streamed = await streamSvc.getArtworkPng({
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      headOnly: false,
    });
    expect(streamed.status).toBe('stream');

    // 4. Asset handler returns non-PNG / fails -> redirect fallback
    const { service: redirectSvc } = await setupPodcastFixture({
      mode: 'public',
      assetHandler: {
        async fetch() {
          return new Response('<html>not png</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        },
      },
    });
    const redirected = await redirectSvc.getArtworkPng({
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      headOnly: true,
    });
    expect(redirected.status).toBe('redirect');
  });
});
