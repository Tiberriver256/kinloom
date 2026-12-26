import {
  asRevisionId,
  type MediaItem,
  type MediaStore,
  type OgStoryMetadataInput,
  parseKinloomConfig,
  type RawPerson,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import type { OgEntityStore } from './ogContentResolvers.js';
import { createLivingMediaUrlChecker, loadLivingLinkedMediaKeySet } from './ogLivingMediaPrivacy.js';
import { resolveSafeMediaForOg } from './ogMediaResolver.js';
import {
  loadLivingLinkedMediaKeySet as reexportedLoadLivingLinkedMediaKeySet,
  resolveBookCoverVignetteDataUri,
  resolvePersonPortraitVignetteDataUri,
  resolvePodcastArtworkVignetteDataUri,
  resolveReadingScanVignetteDataUri,
  resolveStoryVignetteDataUri,
} from './routes/og/ogVignettePrivacy.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Example Family Archive',
    familyName: 'Jones Family',
    gedcomSourceName: 'OG_LIVING_MEDIA_PRIVACY_TEST',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
  },
});

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d,
  0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeEntityRow(
  entityType: StoredEntityRow['entity_type'],
  entityId: string,
  data: Record<string, unknown>,
  deletedAt: string | null = null
): StoredEntityRow {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug: null,
    data,
    current_revision_id: asRevisionId(1),
    has_primary_source: false,
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: deletedAt,
  };
}

function makePerson(overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id: 'per_dec',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'main',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1',
    kind: 'family_photo',
    file: '/media/photo-1.png',
    thumb_file: '/media/photo-1-thumb.png',
    caption: 'Farmstead gathering',
    date_edtf: '1890',
    provenance: 'Family trunk',
    ...overrides,
  };
}

function makeMediaStore(files: Record<string, Uint8Array>): MediaStore {
  return {
    async get(key: string) {
      const bytes = files[key] ?? files[`/${key}`];
      if (!bytes) {
        return null;
      }
      return {
        key,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        contentType: 'image/png',
        sizeBytes: bytes.byteLength,
      };
    },
    async put() {},
    async delete() {},
    async head() {
      return { exists: false };
    },
  };
}

describe('ogLivingMediaPrivacy', () => {
  it('re-exports loadLivingLinkedMediaKeySet from ogVignettePrivacy', () => {
    expect(reexportedLoadLivingLinkedMediaKeySet).toBe(loadLivingLinkedMediaKeySet);
  });

  describe('loadLivingLinkedMediaKeySet', () => {
    it('returns an empty set when livingIds is empty or no loader method exists', async () => {
      const loadActiveEntitiesByTypes = vi.fn();
      const repoWithLoader: OgEntityStore = {
        getEntity: async () => null,
        loadActiveEntitiesByTypes,
      };
      expect(await loadLivingLinkedMediaKeySet(repoWithLoader, new Set())).toEqual(new Set());
      expect(loadActiveEntitiesByTypes).not.toHaveBeenCalled();

      expect(
        await loadLivingLinkedMediaKeySet({ getEntity: async () => null }, new Set(['per_liv']))
      ).toEqual(new Set());
    });

    it('prefers loadActiveEntitiesByTypes over loadActiveSnapshot and extracts living-linked keys', async () => {
      const loadActiveSnapshot = vi.fn();
      const loadActiveEntitiesByTypes = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          makeEntityRow('person', 'per_liv', {
            portrait_url: '/media/living-portrait.png',
            thumb_url: '/media/living-thumb.png',
          }),
          makeEntityRow('person', 'per_dec', {
            portrait_url: '/media/deceased-portrait.png',
          }),
          makeEntityRow(
            'person',
            'per_liv_del',
            { portrait_url: '/media/deleted-living.png' },
            '2026-01-01T00:00:00Z'
          ),
          makeEntityRow('event', 'evt_liv', {
            id: 'evt_liv',
            title: 'Family reunion',
            summary: 'Gathering.',
            event_kind: 'point_event',
            scope: 'family',
            edtf_date: '2015',
            place_id: null,
            participants: [{ person_id: 'per_liv', role: 'subject' }],
            sources: [],
            photo_url: '/media/living-event.png',
          }),
          makeEntityRow('media', 'med_liv', {
            ...makeMedia({
              id: 'med_liv',
              person_id: 'per_liv',
              file: '/media/living-file.png',
              thumb_file: '/media/living-file-thumb.png',
              poster_url: '/media/living-poster.png',
            }),
          }),
          makeEntityRow('media', 'med_dec', {
            ...makeMedia({
              id: 'med_dec',
              person_id: 'per_dec',
              file: '/media/deceased-file.png',
              thumb_file: '/media/deceased-thumb.png',
            }),
          }),
          makeEntityRow('media', 'med_invalid', { invalid: true }),
          makeEntityRow('place', 'pl_1', { name: 'Millbrook' }),
        ],
      }));

      const blocked = await loadLivingLinkedMediaKeySet(
        {
          getEntity: async () => null,
          loadActiveEntitiesByTypes,
          loadActiveSnapshot,
        },
        new Set(['per_liv', 'per_liv_del'])
      );

      expect(loadActiveEntitiesByTypes).toHaveBeenCalledWith(['person', 'media', 'event']);
      expect(loadActiveSnapshot).not.toHaveBeenCalled();

      expect(blocked.has('media/living-portrait.png')).toBe(true);
      expect(blocked.has('media/living-thumb.png')).toBe(true);
      expect(blocked.has('media/living-event.png')).toBe(true);
      expect(blocked.has('media/living-file.png')).toBe(true);
      expect(blocked.has('media/living-file-thumb.png')).toBe(true);
      expect(blocked.has('media/living-poster.png')).toBe(true);

      expect(blocked.has('media/deceased-portrait.png')).toBe(false);
      expect(blocked.has('media/deceased-file.png')).toBe(false);
      expect(blocked.has('media/deleted-living.png')).toBe(false);
    });

    it('falls back to loadActiveSnapshot when loadActiveEntitiesByTypes is unavailable', async () => {
      const loadActiveSnapshot = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          makeEntityRow('person', 'per_liv', {
            portrait_url: '/media/snapshot-living.png',
          }),
        ],
        kinship: [],
      }));

      const blocked = await loadLivingLinkedMediaKeySet(
        {
          getEntity: async () => null,
          loadActiveSnapshot,
        },
        new Set(['per_liv'])
      );

      expect(loadActiveSnapshot).toHaveBeenCalledTimes(1);
      expect(blocked.has('media/snapshot-living.png')).toBe(true);
    });
  });

  describe('createLivingMediaUrlChecker', () => {
    it('tier 1: invokes isMediaUrlLinkedToLiving without falling through even when livingIds is empty or null', async () => {
      const isMediaUrlLinkedToLiving = vi.fn(async (url: string) => url.includes('blocked'));
      const isMediaUrlLinkedToLivingPerson = vi.fn(async () => true);
      const loadActiveSnapshot = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [],
        kinship: [],
      }));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        isMediaUrlLinkedToLiving,
        isMediaUrlLinkedToLivingPerson,
        loadActiveSnapshot,
      };

      const checkerEmpty = createLivingMediaUrlChecker(repo, new Set());
      expect(await checkerEmpty('/media/blocked.png')).toBe(true);
      expect(await checkerEmpty('/media/safe.png')).toBe(false);

      const checkerNull = createLivingMediaUrlChecker(repo, null);
      expect(await checkerNull('/media/blocked.png')).toBe(true);
      expect(await checkerNull('/media/safe.png')).toBe(false);

      expect(isMediaUrlLinkedToLiving).toHaveBeenCalledTimes(4);
      expect(isMediaUrlLinkedToLivingPerson).not.toHaveBeenCalled();
      expect(loadActiveSnapshot).not.toHaveBeenCalled();
    });

    it('tier 2: invokes isMediaUrlLinkedToLivingPerson when livingIds is non-empty and skips when empty or null', async () => {
      const isMediaUrlLinkedToLivingPerson = vi.fn(async (url: string) => url.includes('living'));
      const loadActiveSnapshot = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [],
        kinship: [],
      }));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        isMediaUrlLinkedToLivingPerson,
        loadActiveSnapshot,
      };

      const livingIds = new Set(['per_liv']);
      const checker = createLivingMediaUrlChecker(repo, livingIds);
      expect(await checker('/media/living.png')).toBe(true);
      expect(await checker('/media/safe.png')).toBe(false);
      expect(isMediaUrlLinkedToLivingPerson).toHaveBeenCalledTimes(2);
      expect(isMediaUrlLinkedToLivingPerson).toHaveBeenCalledWith('/media/living.png', livingIds);
      expect(loadActiveSnapshot).not.toHaveBeenCalled();

      const checkerEmpty = createLivingMediaUrlChecker(repo, new Set());
      expect(await checkerEmpty('/media/living.png')).toBe(false);

      const checkerNull = createLivingMediaUrlChecker(repo, null);
      expect(await checkerNull('/media/living.png')).toBe(false);

      expect(isMediaUrlLinkedToLivingPerson).toHaveBeenCalledTimes(2);
    });

    it('tier 3: lazily loads and caches blocked keys once across multiple URL checks', async () => {
      const loadActiveEntitiesByTypes = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          makeEntityRow('person', 'per_liv', {
            portrait_url: '/media/blocked-a.png',
          }),
        ],
      }));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        loadActiveEntitiesByTypes,
      };

      const checker = createLivingMediaUrlChecker(repo, new Set(['per_liv']));
      expect(loadActiveEntitiesByTypes).not.toHaveBeenCalled();

      expect(await checker('/media/safe.png')).toBe(false);
      expect(await checker('/media/blocked-a.png')).toBe(true);
      expect(await checker('/media/other.png', ['media/blocked-a.png'])).toBe(true);
      expect(await checker('https://external.example.com/disallowed.png')).toBe(false);

      expect(loadActiveEntitiesByTypes).toHaveBeenCalledTimes(1);
    });

    it('tier 3: skips loading blocked keys when livingIds is empty or null', async () => {
      const loadActiveEntitiesByTypes = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [],
      }));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        loadActiveEntitiesByTypes,
      };

      expect(await createLivingMediaUrlChecker(repo, new Set())('/media/a.png')).toBe(false);
      expect(await createLivingMediaUrlChecker(repo, null)('/media/a.png')).toBe(false);
      expect(loadActiveEntitiesByTypes).not.toHaveBeenCalled();
    });
  });

  describe('caller edge-case contracts', () => {
    it('missing getLivingPersonIds: fails closed in reading scan and media resolver, fails open in story vignette', async () => {
      const mediaStore = makeMediaStore({
        '/media/cover.png': TINY_PNG,
        '/media/scan.png': TINY_PNG,
      });
      const repoWithoutLivingIds: OgEntityStore = {
        getEntity: async (type, id) =>
          type === 'media' && id === 'med_1' ? makeEntityRow('media', 'med_1', makeMedia()) : null,
      };

      // resolveReadingScanVignetteDataUri fails closed -> null
      expect(
        await resolveReadingScanVignetteDataUri({
          imageUrl: '/media/scan.png',
          repository: repoWithoutLivingIds,
          mediaStore,
          origin: 'https://archive.example.com',
        })
      ).toBeNull();

      // resolveSafeMediaForOg fails closed -> redacted
      expect(
        await resolveSafeMediaForOg({
          itemId: 'med_1',
          entityStore: repoWithoutLivingIds,
          siteConfig: SITE_CONFIG,
        })
      ).toEqual({ status: 'redacted' });

      // resolveStoryVignetteDataUri fails open -> resolves cover
      const story: OgStoryMetadataInput = {
        slug: 'homestead-story',
        title: 'Homestead Story',
        coverMediaCandidates: ['/media/cover.png'],
      };
      const storyRes = await resolveStoryVignetteDataUri({
        story,
        siteConfig: SITE_CONFIG,
        repository: repoWithoutLivingIds,
        mediaStore,
        origin: 'https://archive.example.com',
        refYear: 2026,
      });
      expect(storyRes?.align).toBe('center');
      expect(storyRes?.dataUri).toContain('data:image/png;base64,');

      // resolveStoryVignetteDataUri still invokes isMediaUrlLinkedToLiving when getLivingPersonIds is absent
      const isMediaUrlLinkedToLiving = vi.fn(async () => true);
      const blockedStoryRes = await resolveStoryVignetteDataUri({
        story,
        siteConfig: SITE_CONFIG,
        repository: {
          getEntity: async () => null,
          isMediaUrlLinkedToLiving,
        },
        mediaStore,
        origin: 'https://archive.example.com',
        refYear: 2026,
      });
      expect(isMediaUrlLinkedToLiving).toHaveBeenCalledWith('/media/cover.png');
      expect(blockedStoryRes).toBeNull();
    });

    it('empty livingIds with isMediaUrlLinkedToLiving: invoked by media, story, portrait, and book cover; skipped by reading scan', async () => {
      const mediaStore = makeMediaStore({
        '/media/cover.png': TINY_PNG,
        '/media/scan.png': TINY_PNG,
        '/media/portrait.png': TINY_PNG,
        '/books/cover.png': TINY_PNG,
      });

      // 1. resolveSafeMediaForOg still invokes isMediaUrlLinkedToLiving when livingIds is empty
      const mediaCheck = vi.fn(async () => true);
      const mediaResult = await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: {
          getEntity: async (type, id) =>
            type === 'media' && id === 'med_1' ? makeEntityRow('media', 'med_1', makeMedia()) : null,
          getLivingPersonIds: async () => new Set(),
          isMediaUrlLinkedToLiving: mediaCheck,
        },
        siteConfig: SITE_CONFIG,
      });
      expect(mediaCheck).toHaveBeenCalled();
      expect(mediaResult).toEqual({ status: 'redacted' });

      // 2. resolveStoryVignetteDataUri still invokes isMediaUrlLinkedToLiving when livingIds is empty
      const storyCheck = vi.fn(async () => true);
      const storyResult = await resolveStoryVignetteDataUri({
        story: {
          slug: 'barn-story',
          title: 'Barn Story',
          coverMediaCandidates: ['/media/cover.png'],
        },
        siteConfig: SITE_CONFIG,
        repository: {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(),
          isMediaUrlLinkedToLiving: storyCheck,
        },
        mediaStore,
        origin: 'https://archive.example.com',
        refYear: 2026,
      });
      expect(storyCheck).toHaveBeenCalledWith('/media/cover.png');
      expect(storyResult).toBeNull();

      // 3. resolveReadingScanVignetteDataUri skips isMediaUrlLinkedToLiving when livingIds is empty
      const scanCheck = vi.fn(async () => true);
      const scanResult = await resolveReadingScanVignetteDataUri({
        imageUrl: '/media/scan.png',
        repository: {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(),
          isMediaUrlLinkedToLiving: scanCheck,
        },
        mediaStore,
        origin: 'https://archive.example.com',
      });
      expect(scanCheck).not.toHaveBeenCalled();
      expect(scanResult).toContain('data:image/png;base64,');

      // 4. resolvePersonPortraitVignetteDataUri still invokes isMediaUrlLinkedToLiving when livingIds is empty
      const portraitCheck = vi.fn(async () => true);
      const portraitResult = await resolvePersonPortraitVignetteDataUri(
        makePerson({ portrait_url: '/media/portrait.png' }),
        {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(),
          isMediaUrlLinkedToLiving: portraitCheck,
        },
        mediaStore
      );
      expect(portraitCheck).toHaveBeenCalledWith('/media/portrait.png');
      expect(portraitResult).toBeUndefined();

      // 5. resolveBookCoverVignetteDataUri still invokes isMediaUrlLinkedToLiving when livingIds is empty
      const bookCoverCheck = vi.fn(async () => true);
      const bookCoverResult = await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: '/books/cover.png',
        repository: {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(),
          isMediaUrlLinkedToLiving: bookCoverCheck,
        },
        mediaStore,
        origin: 'https://archive.example.com',
      });
      expect(bookCoverCheck).toHaveBeenCalledWith('/books/cover.png');
      expect(bookCoverResult).toBeUndefined();
    });
  });

  describe('resolvePodcastArtworkVignetteDataUri', () => {
    it('returns undefined when artworkMediaKey is missing, invalid, or mediaStore is absent', async () => {
      const mediaStore = makeMediaStore({ '/media/podcast-art.png': TINY_PNG });
      const repo: OgEntityStore = {
        getEntity: async () => null,
        isMediaUrlLinkedToLiving: async () => false,
      };

      expect(
        await resolvePodcastArtworkVignetteDataUri({
          artworkMediaKey: null,
          repository: repo,
          mediaStore,
        })
      ).toBeUndefined();
      expect(
        await resolvePodcastArtworkVignetteDataUri({
          artworkMediaKey: 'podcast-art.png',
          repository: repo,
        })
      ).toBeUndefined();
      expect(
        await resolvePodcastArtworkVignetteDataUri({
          artworkMediaKey: 'https://external.example.com/art.png',
          repository: repo,
          mediaStore,
        })
      ).toBeUndefined();
    });

    it('uses tier 1 isMediaUrlLinkedToLiving without calling getLivingPersonIds', async () => {
      const mediaStore = makeMediaStore({
        '/media/podcast-safe.png': TINY_PNG,
        '/media/podcast-blocked.png': TINY_PNG,
      });
      const getLivingPersonIds = vi.fn(async () => new Set(['per_liv']));
      const isMediaUrlLinkedToLiving = vi.fn(async (url: string) => url.includes('blocked'));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        getLivingPersonIds,
        isMediaUrlLinkedToLiving,
      };

      const safe = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-safe.png',
        repository: repo,
        mediaStore,
      });
      expect(safe).toContain('data:image/png;base64,');
      expect(isMediaUrlLinkedToLiving).toHaveBeenCalledWith('/media/podcast-safe.png');

      const blocked = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-blocked.png',
        repository: repo,
        mediaStore,
      });
      expect(blocked).toBeUndefined();
      expect(isMediaUrlLinkedToLiving).toHaveBeenCalledWith('/media/podcast-blocked.png');
      expect(getLivingPersonIds).not.toHaveBeenCalled();
    });

    it('fails closed when isMediaUrlLinkedToLiving and getLivingPersonIds are both absent', async () => {
      const mediaStore = makeMediaStore({ '/media/podcast-art.png': TINY_PNG });
      const result = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-art.png',
        repository: { getEntity: async () => null },
        mediaStore,
      });
      expect(result).toBeUndefined();
    });

    it('resolves safe artwork when getLivingPersonIds returns an empty set', async () => {
      const mediaStore = makeMediaStore({ '/media/podcast-art.png': TINY_PNG });
      const result = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-art.png',
        repository: {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(),
        },
        mediaStore,
      });
      expect(result).toContain('data:image/png;base64,');
    });

    it('fails closed without scanning snapshot when livingIds is non-empty and isMediaUrlLinkedToLivingPerson is absent', async () => {
      const mediaStore = makeMediaStore({ '/media/podcast-art.png': TINY_PNG });
      const loadActiveSnapshot = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [],
        kinship: [],
      }));
      const loadActiveEntitiesByTypes = vi.fn(async () => ({
        head_revision_id: asRevisionId(1),
        entities: [],
      }));

      const result = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-art.png',
        repository: {
          getEntity: async () => null,
          getLivingPersonIds: async () => new Set(['per_liv']),
          loadActiveSnapshot,
          loadActiveEntitiesByTypes,
        },
        mediaStore,
      });

      expect(result).toBeUndefined();
      expect(loadActiveSnapshot).not.toHaveBeenCalled();
      expect(loadActiveEntitiesByTypes).not.toHaveBeenCalled();
    });

    it('uses tier 2 isMediaUrlLinkedToLivingPerson when livingIds is non-empty', async () => {
      const mediaStore = makeMediaStore({
        '/media/podcast-safe.png': TINY_PNG,
        '/media/podcast-living.png': TINY_PNG,
      });
      const livingIds = new Set(['per_liv']);
      const isMediaUrlLinkedToLivingPerson = vi.fn(async (url: string) => url.includes('living'));
      const repo: OgEntityStore = {
        getEntity: async () => null,
        getLivingPersonIds: async () => livingIds,
        isMediaUrlLinkedToLivingPerson,
      };

      const safe = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-safe.png',
        repository: repo,
        mediaStore,
      });
      expect(safe).toContain('data:image/png;base64,');
      expect(isMediaUrlLinkedToLivingPerson).toHaveBeenCalledWith('/media/podcast-safe.png', livingIds);

      const blocked = await resolvePodcastArtworkVignetteDataUri({
        artworkMediaKey: 'podcast-living.png',
        repository: repo,
        mediaStore,
      });
      expect(blocked).toBeUndefined();
      expect(isMediaUrlLinkedToLivingPerson).toHaveBeenCalledWith('/media/podcast-living.png', livingIds);
    });
  });
});
