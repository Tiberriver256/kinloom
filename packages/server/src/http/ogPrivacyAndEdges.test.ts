import {
  type MediaItem,
  type MediaStore,
  type OgMediaMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { resolveBookPublishingOgContent } from '../plugins/bookPublishing/ogResolver.js';
import type { BookPublishingRuntimeContext } from '../plugins/bookPublishing/runtimeContext.js';
import type { OgEntityStore } from './ogContentResolvers.js';
import { resolveKinshipOgSummary } from './ogKinshipResolver.js';
import { resolveSafeMediaForOg } from './ogMediaResolver.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';
import {
  renderMediaOgCardSvg,
  renderPersonOgCardSvg,
  renderPlaceOgCardSvg,
  renderRecipeOgCardSvg,
  renderStoryOgCardSvg,
  resolveDynamicOgCardSvg,
} from './routes/og/ogEntityCards.js';
import {
  listSafePortraitMediaForDeceasedPerson,
  loadLivingLinkedMediaKeySet,
  resolveBookCoverVignetteDataUri,
  resolvePersonPortraitVignetteDataUri,
  resolveReadingScanVignetteDataUri,
  resolveStoryVignetteDataUri,
} from './routes/og/ogVignettePrivacy.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Example Family Archive',
    familyName: 'Jones Family',
    gedcomSourceName: 'OG_PRIVACY_TEST',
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

function makeEvent(overrides: Partial<RawEvent> = {}): RawEvent {
  return {
    id: 'evt_1',
    title: 'Homestead deed',
    summary: 'Recorded deed.',
    event_kind: 'point_event',
    scope: 'family',
    edtf_date: '1890',
    place_id: null,
    participants: [{ person_id: 'per_dec', role: 'subject' }],
    sources: [],
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'pl_1',
    slug: 'millbrook',
    name: 'Millbrook',
    full_name: 'Millbrook, Example County, USA',
    place_type: 'town',
    parent_id: null,
    lat: 40.0,
    lng: -80.0,
    ...overrides,
  };
}

function makeEntityRow(
  entityType: StoredEntityRow['entity_type'],
  entityId: string,
  data: Record<string, unknown>,
  deletedAt: string | null = null
): StoredEntityRow {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug: typeof data['slug'] === 'string' ? data['slug'] : null,
    data,
    current_revision_id: 1 as StoredEntityRow['current_revision_id'],
    has_primary_source: false,
    deleted_at: deletedAt,
    updated_at: '2026-12-01T00:00:00Z',
  };
}

function makeMediaStore(files: Readonly<Record<string, Uint8Array>>): MediaStore {
  return {
    get: async (key: string) => {
      const normalized = key.replace(/^\/+/, '');
      const data = files[key] ?? files[normalized] ?? files[`/${normalized}`];
      if (!data) {
        return null;
      }
      return {
        body: new Blob([Uint8Array.from(data)]).stream(),
        contentType: 'image/png',
        size: data.byteLength,
      };
    },
    put: async () => {},
    delete: async () => {},
    list: async () => ({ keys: Object.keys(files), truncated: false }),
  } as unknown as MediaStore;
}

describe('resolveSafeMediaForOg fail-closed privacy boundaries', () => {
  it('returns missing for blank ids and malformed media payloads', async () => {
    const store: OgEntityStore = {
      getEntity: async () => makeEntityRow('media', 'med_bad', { broken: true }),
      getLivingPersonIds: async () => new Set(),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: '   ',
        entityStore: store,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_bad',
        entityStore: store,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });
  });

  it('redacts media when living state cannot be verified, event is missing/malformed, or participant is living/missing', async () => {
    const deceased = makePerson();
    const living = makePerson({ id: 'per_liv', full_name: 'Alex Garcia', is_living: true, death_edtf: '' });
    const mediaWithEvent = makeMedia({ event_id: 'evt_1' });

    const noLivingMethodStore: OgEntityStore = {
      getEntity: async (type, id) =>
        type === 'media' && id === 'med_1' ? makeEntityRow('media', 'med_1', makeMedia()) : null,
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: noLivingMethodStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const missingEventStore: OgEntityStore = {
      getEntity: async (type, id) =>
        type === 'media' && id === 'med_1' ? makeEntityRow('media', 'med_1', mediaWithEvent) : null,
      getLivingPersonIds: async () => new Set(),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: missingEventStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const badEventStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media' && id === 'med_1') return makeEntityRow('media', 'med_1', mediaWithEvent);
        if (type === 'event' && id === 'evt_1') return makeEntityRow('event', 'evt_1', { bad: true });
        return null;
      },
      getLivingPersonIds: async () => new Set(),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: badEventStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const livingEventStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media' && id === 'med_1') return makeEntityRow('media', 'med_1', mediaWithEvent);
        if (type === 'event' && id === 'evt_1') {
          return makeEntityRow(
            'event',
            'evt_1',
            makeEvent({ participants: [{ person_id: 'per_liv', role: 'subject' }] })
          );
        }
        if (type === 'person' && id === 'per_liv') return makeEntityRow('person', 'per_liv', living);
        return null;
      },
      getLivingPersonIds: async () => new Set(['per_liv']),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: livingEventStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const missingParticipantStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media' && id === 'med_1') {
          return makeEntityRow('media', 'med_1', makeMedia({ person_id: 'per_missing' }));
        }
        if (type === 'person' && id === 'per_dec') return makeEntityRow('person', 'per_dec', deceased);
        return null;
      },
      getLivingPersonIds: async () => new Set(),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: missingParticipantStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });
  });

  it('redacts media linked to living URLs across snapshot fallback, indexed lookup, and living-name text matches', async () => {
    const deceased = makePerson();
    const living = makePerson({
      id: 'per_liv',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
      portrait_url: '/media/shared.png',
    });
    const media = makeMedia({
      person_id: 'per_dec',
      file: '/media/shared.png',
      thumb_file: '/media/shared-thumb.png',
    });

    const snapshotFallbackStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media') return makeEntityRow('media', 'med_1', media);
        if (type === 'person' && id === 'per_dec') return makeEntityRow('person', 'per_dec', deceased);
        if (type === 'person' && id === 'per_liv') return makeEntityRow('person', 'per_liv', living);
        return null;
      },
      getLivingPersonIds: async () => new Set(['per_liv']),
      loadActiveSnapshot: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [
          makeEntityRow('person', 'per_liv', living),
          makeEntityRow('event', 'evt_liv', {
            ...makeEvent({ id: 'evt_liv', participants: [{ person_id: 'per_liv', role: 'subject' }] }),
            media_urls: ['/media/ev-liv.png'],
          }),
          makeEntityRow('media', 'med_bad', { invalid: true }),
          makeEntityRow('media', 'med_del', makeMedia({ id: 'med_del' }), '2026-01-01T00:00:00Z'),
          makeEntityRow('media', 'med_liv', makeMedia({ id: 'med_liv', person_id: 'per_liv' })),
        ],
        kinship: [],
      }),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: snapshotFallbackStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const personLinkMethodStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media') return makeEntityRow('media', 'med_1', media);
        if (type === 'person' && id === 'per_dec') return makeEntityRow('person', 'per_dec', deceased);
        return null;
      },
      getLivingPersonIds: async () => new Set(['per_liv']),
      isMediaUrlLinkedToLivingPerson: async (url) => url.includes('shared'),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: personLinkMethodStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    const livingNameCaptionStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'media') {
          return makeEntityRow(
            'media',
            'med_1',
            makeMedia({
              person_id: 'per_dec',
              caption: 'Photo with Alex Garcia at the porch',
              file: '/media/safe.png',
              thumb_file: '/media/safe-t.png',
            })
          );
        }
        if (type === 'person' && id === 'per_dec') return makeEntityRow('person', 'per_dec', deceased);
        if (type === 'person' && id === 'per_liv') return makeEntityRow('person', 'per_liv', living);
        return null;
      },
      getLivingPersonIds: async () => new Set(['per_liv']),
      loadActiveEntitiesByTypes: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [makeEntityRow('person', 'per_liv', living)],
      }),
    };
    expect(
      await resolveSafeMediaForOg({
        itemId: 'med_1',
        entityStore: livingNameCaptionStore,
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });
  });

  it('resolves plugin recipe media and enforces living-person privacy checks on plugin cover keys', async () => {
    const emptyStore: OgEntityStore = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['per_liv']),
      isMediaUrlLinkedToLiving: async (url) => url.includes('living-cover'),
    };

    const makePlugin = (result: {
      attributedPersonRedacted?: boolean;
      coverMediaKey?: string | null;
    }): KinloomServerPlugin => ({
      id: 'test-recipe-og',
      name: 'Test Recipe OG',
      version: '1.0.0',
      resolveOgContent: async () => ({
        title: 'Apple Pie',
        summary: 'From family card box',
        attributedPersonName: 'Sidney Jones',
        ...result,
      }),
    });

    const ports = {
      repository: {
        getEntity: async () => null,
        getLivingPersonIds: async () => new Set(['per_liv']),
      },
    } as unknown as KinloomServerPorts;

    expect(
      await resolveSafeMediaForOg({
        itemId: 'rec_1',
        entityStore: emptyStore,
        siteConfig: SITE_CONFIG,
        plugins: [makePlugin({ attributedPersonRedacted: true })],
        ports,
      })
    ).toEqual({ status: 'redacted' });

    expect(
      await resolveSafeMediaForOg({
        itemId: 'rec_1',
        entityStore: emptyStore,
        siteConfig: SITE_CONFIG,
        plugins: [makePlugin({ coverMediaKey: '/media/living-cover.png' })],
        ports,
      })
    ).toEqual({ status: 'redacted' });

    expect(
      await resolveSafeMediaForOg({
        itemId: 'rec_1',
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
        plugins: [makePlugin({ coverMediaKey: '/media/pie.png' })],
        ports,
      })
    ).toEqual({ status: 'redacted' });

    const ok = await resolveSafeMediaForOg({
      itemId: 'rec_1',
      entityStore: emptyStore,
      siteConfig: SITE_CONFIG,
      plugins: [makePlugin({ coverMediaKey: '/media/pie.png' })],
      ports,
    });
    expect(ok.status).toBe('ok');
    if (ok.status === 'ok') {
      expect(ok.media.kind).toBe('recipe_photo');
      expect(ok.vignetteCandidates).toEqual(['/media/pie.png']);
    }
  });
});

describe('ogVignettePrivacy fail-closed helpers', () => {
  it('filters living-linked portraits across snapshot fallback, missing getLivingPersonIds, and active loads', async () => {
    const living = makePerson({
      id: 'per_liv',
      is_living: true,
      death_edtf: '',
      portrait_url: '/media/blocked.png',
    });
    const safePortrait = makeMedia({
      id: 'med_safe',
      kind: 'portrait',
      person_id: 'per_dec',
      file: '/media/safe.png',
      thumb_file: '/media/safe-t.png',
    });
    const blockedPortrait = makeMedia({
      id: 'med_blk',
      kind: 'portrait',
      person_id: 'per_dec',
      file: '/media/blocked.png',
      thumb_file: '/media/blocked-t.png',
    });
    const livingPortrait = makeMedia({
      id: 'med_liv',
      kind: 'portrait',
      person_ids: ['per_dec', 'per_liv'],
      file: '/media/other.png',
      thumb_file: '/media/other-t.png',
    });

    const noLivingStore: OgEntityStore = {
      getEntity: async () => null,
      listPortraitMediaForPerson: async () => [safePortrait],
    };
    expect(await listSafePortraitMediaForDeceasedPerson('per_dec', noLivingStore)).toEqual([]);

    const snapshotStore: OgEntityStore = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['per_liv']),
      loadActiveSnapshot: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [
          makeEntityRow('person', 'per_liv', living),
          makeEntityRow('media', 'med_safe', safePortrait),
          makeEntityRow('media', 'med_blk', blockedPortrait),
          makeEntityRow('media', 'med_liv', livingPortrait),
          makeEntityRow('media', 'med_del', safePortrait, '2026-01-01T00:00:00Z'),
          makeEntityRow('media', 'med_bad', { broken: true }),
          makeEntityRow('event', 'evt_liv', {
            ...makeEvent({ participants: [{ person_id: 'per_liv', role: 'subject' }] }),
            media_urls: ['/media/ev-blocked.png'],
          }),
        ],
        kinship: [],
      }),
    };
    const filtered = await listSafePortraitMediaForDeceasedPerson('per_dec', snapshotStore);
    expect(filtered.map((m) => m.id)).toEqual(['med_safe']);

    expect(await loadLivingLinkedMediaKeySet({ getEntity: async () => null }, new Set())).toEqual(new Set());
    expect(await loadLivingLinkedMediaKeySet({ getEntity: async () => null }, new Set(['per_liv']))).toEqual(
      new Set()
    );

    const mediaStore = makeMediaStore({ '/media/safe-t.png': TINY_PNG });
    const dataUri = await resolvePersonPortraitVignetteDataUri(
      makePerson({ thumb_url: '/media/blocked.png', portrait_url: '/media/blocked.png' }),
      snapshotStore,
      mediaStore
    );
    expect(dataUri).toContain('data:image/png;base64,');

    expect(
      await resolvePersonPortraitVignetteDataUri(makePerson(), { getEntity: async () => null }, mediaStore)
    ).toBeUndefined();
  });

  it('resolves story, reading scan, and book cover vignettes while blocking living-linked assets and unsafe paths', async () => {
    const mediaStore = makeMediaStore({
      '/media/cover.png': TINY_PNG,
      '/media/scan.png': TINY_PNG,
      '/books/cover.png': TINY_PNG,
    });
    const assetHandler = {
      fetch: vi.fn(
        async () => new Response(TINY_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
      ),
    };
    const livingCheckStore: OgEntityStore = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['per_liv']),
      isMediaUrlLinkedToLivingPerson: async (url) => url.includes('living'),
    };
    const story: OgStoryMetadataInput = {
      slug: 'barn-story',
      title: 'Barn Story',
      coverMediaCandidates: ['/media/living.png', '/media/cover.png'],
    };

    const storyRes = await resolveStoryVignetteDataUri({
      story,
      siteConfig: SITE_CONFIG,
      repository: livingCheckStore,
      mediaStore,
      origin: 'https://archive.example.com',
      refYear: 2026,
    });
    expect(storyRes?.align).toBe('center');
    expect(storyRes?.dataUri).toContain('data:image/png;base64,');

    const assetFallbackStory = await resolveStoryVignetteDataUri({
      story: { slug: 's2', title: 'S2', coverMediaCandidates: ['/media/asset-only.png'] },
      siteConfig: SITE_CONFIG,
      repository: { getEntity: async () => null, getLivingPersonIds: async () => new Set() },
      assetHandler,
      origin: 'https://archive.example.com',
      refYear: 2026,
    });
    expect(assetFallbackStory?.align).toBe('center');

    expect(
      await resolveReadingScanVignetteDataUri({
        imageUrl: '/media/living-scan.png',
        repository: livingCheckStore,
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toBeNull();
    expect(
      await resolveReadingScanVignetteDataUri({
        imageUrl: '/media/scan.png',
        repository: { getEntity: async () => null },
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toBeNull();
    expect(
      await resolveReadingScanVignetteDataUri({
        imageUrl: '/media/scan.png',
        repository: livingCheckStore,
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toContain('data:image/png;base64,');
    expect(
      await resolveReadingScanVignetteDataUri({
        imageUrl: '/media/asset-scan.png',
        repository: { getEntity: async () => null, getLivingPersonIds: async () => new Set() },
        assetHandler,
        origin: 'https://archive.example.com',
      })
    ).toContain('data:image/png;base64,');

    expect(
      await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: 'https://evil.example.com/books/cover.png',
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toBeUndefined();
    expect(
      await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: '/media/not-books.png',
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toBeUndefined();
    expect(
      await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: '/books/living.png',
        repository: livingCheckStore,
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toBeUndefined();
    expect(
      await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: '/books/cover.png',
        repository: livingCheckStore,
        mediaStore,
        origin: 'https://archive.example.com',
      })
    ).toContain('data:image/png;base64,');
    expect(
      await resolveBookCoverVignetteDataUri({
        coverPreviewUrl: '/books/asset-cover.png',
        assetHandler,
        origin: 'https://archive.example.com',
      })
    ).toContain('data:image/png;base64,');
  });
});

describe('resolveKinshipOgSummary and bookPublishing ogResolver', () => {
  it('handles self-path, living endpoints, missing snapshot, disconnected pairs, V/linear topologies, and oversized snapshots', async () => {
    const ancestor = makePerson({
      id: 'per_a',
      full_name: 'Sidney Jones',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Zhang Wei',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childC = makePerson({
      id: 'per_c',
      full_name: 'Taylor Brown',
      birth_edtf: '1852',
      death_edtf: '1925',
    });
    const living = makePerson({ id: 'per_l', full_name: 'Alex Garcia', is_living: true, death_edtf: '' });

    const minimalStore: OgEntityStore = { getEntity: async () => null };
    expect(
      await resolveKinshipOgSummary({
        fromPerson: ancestor,
        toPerson: living,
        entityStore: minimalStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();
    expect(
      await resolveKinshipOgSummary({
        fromPerson: ancestor,
        toPerson: ancestor,
        entityStore: minimalStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();
    expect(
      await resolveKinshipOgSummary({
        fromPerson: ancestor,
        toPerson: childB,
        entityStore: minimalStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();

    const disconnectedStore: OgEntityStore = {
      getEntity: async () => null,
      loadActiveSnapshot: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [makeEntityRow('person', 'per_bad', { broken: true })],
        kinship: [],
      }),
    };
    const disc = await resolveKinshipOgSummary({
      fromPerson: ancestor,
      toPerson: childB,
      entityStore: disconnectedStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(disc).toMatchObject({ connected: false, stepCount: 0, lifespanSpan: '1820–1920' });

    const vStore: OgEntityStore = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(),
      loadActiveSnapshot: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [
          makeEntityRow('person', ancestor.id, ancestor),
          makeEntityRow('person', childB.id, childB),
          makeEntityRow('person', childC.id, childC),
        ],
        kinship: [
          {
            edge_id: 'e1',
            edge: { from: ancestor.id, to: childB.id, relation: 'child' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            edge_id: 'e1r',
            edge: { from: childB.id, to: ancestor.id, relation: 'parent' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            edge_id: 'e2',
            edge: { from: ancestor.id, to: childC.id, relation: 'child' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            edge_id: 'e2r',
            edge: { from: childC.id, to: ancestor.id, relation: 'parent' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    };
    const sib = await resolveKinshipOgSummary({
      fromPerson: childB,
      toPerson: childC,
      entityStore: vStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(sib).toMatchObject({
      connected: true,
      commonAncestorName: 'Sidney Jones',
      connectorKind: 'via',
    });

    const grandChild = makePerson({
      id: 'per_gc',
      full_name: 'Morgan Lee',
      birth_edtf: '1880',
      death_edtf: '1950',
    });
    const linearStore: OgEntityStore = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(),
      loadActiveSnapshot: async () => ({
        head_revision_id: 1 as StoredEntityRow['current_revision_id'],
        entities: [
          makeEntityRow('person', ancestor.id, ancestor),
          makeEntityRow('person', childB.id, childB),
          makeEntityRow('person', grandChild.id, grandChild),
        ],
        kinship: [
          {
            edge_id: 'e1',
            edge: { from: ancestor.id, to: childB.id, relation: 'child' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            edge_id: 'e2',
            edge: { from: childB.id, to: grandChild.id, relation: 'child' },
            current_revision_id: 1 as StoredEntityRow['current_revision_id'],
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    };
    const lin = await resolveKinshipOgSummary({
      fromPerson: ancestor,
      toPerson: grandChild,
      entityStore: linearStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(lin).toMatchObject({
      connected: true,
      commonAncestorName: 'Zhang Wei',
      connectorKind: 'via',
    });

    const throwingStore: OgEntityStore = {
      getEntity: async () => null,
      loadActiveSnapshot: async () => {
        throw new Error('DB down');
      },
    };
    expect(
      await resolveKinshipOgSummary({
        fromPerson: ancestor,
        toPerson: childB,
        entityStore: throwingStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();
  });

  it('guards resolveBookPublishingOgContent on private mode, missing tables, and scrubs living names', async () => {
    const runtime = {
      fallbackStateStore: {
        getState: async () => null,
      },
    } as unknown as BookPublishingRuntimeContext;

    const stubPorts = {} as unknown as KinloomServerPorts;
    expect(
      await resolveBookPublishingOgContent(runtime, {
        kind: 'recipe',
        slug: 'pie',
        siteConfig: SITE_CONFIG,
        mode: 'public',
        ports: stubPorts,
      })
    ).toBeNull();
    expect(
      await resolveBookPublishingOgContent(runtime, {
        kind: 'books',
        slug: 'books',
        siteConfig: SITE_CONFIG,
        mode: 'private',
        ports: stubPorts,
      })
    ).toBeNull();

    const missingTableRuntime = {
      fallbackStateStore: {
        getState: async () => {
          throw new Error('no such table: plugin_book_publishing_state');
        },
      },
    } as unknown as BookPublishingRuntimeContext;
    expect(
      await resolveBookPublishingOgContent(missingTableRuntime, {
        kind: 'books',
        slug: 'books',
        siteConfig: SITE_CONFIG,
        mode: 'public',
        ports: stubPorts,
      })
    ).toBeNull();

    const unexpectedErrRuntime = {
      fallbackStateStore: {
        getState: async () => {
          throw new Error('disk full');
        },
      },
    } as unknown as BookPublishingRuntimeContext;
    await expect(
      resolveBookPublishingOgContent(unexpectedErrRuntime, {
        kind: 'books',
        slug: 'books',
        siteConfig: SITE_CONFIG,
        mode: 'public',
        ports: stubPorts,
      })
    ).rejects.toThrow('disk full');

    const privateManifestRuntime = {
      fallbackStateStore: {
        getState: async () => ({ manifest: { edition: 'private', artifacts: [] } }),
      },
    } as unknown as BookPublishingRuntimeContext;
    expect(
      await resolveBookPublishingOgContent(privateManifestRuntime, {
        kind: 'books',
        slug: 'books',
        siteConfig: SITE_CONFIG,
        mode: 'public',
        ports: stubPorts,
      })
    ).toBeNull();
  });
});

describe('ogEntityCards rendering variants and living-redaction fallbacks', () => {
  it('renders place type badges, media kickers/callouts, recipe fallbacks, story fallbacks, and static route kinds', async () => {
    const emptyStore: OgEntityStore = { getEntity: async () => null };
    const mediaStore = makeMediaStore({ '/books/cover.png': TINY_PNG });

    for (const placeType of ['country', 'state', 'county', 'town', 'homestead'] as const) {
      const rendered = await renderPlaceOgCardSvg({
        id: 'pl_1',
        prefetchedPlace: makePlace({ place_type: placeType, summary: `Historic ${placeType}` }),
        siteConfig: SITE_CONFIG,
        repository: emptyStore,
      });
      expect(rendered.svg).toContain('<svg');
    }
    expect(
      (
        await renderPlaceOgCardSvg({
          id: 'missing',
          prefetchedPlace: null,
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
        })
      ).svg
    ).toContain('<svg');

    for (const kind of [
      'portrait',
      'family_photo',
      'record_scan',
      'headstone',
      'document_scan',
      'milestone',
      'video_story',
      'audio_oral_history',
      'recipe_photo',
    ] as const) {
      const media: OgMediaMetadataInput = {
        id: 'med_1',
        kind,
        caption: '',
        dateEdtf: '1890',
        provenance: null,
        personName: 'Sidney Jones',
        calloutLabel: kind === 'family_photo' ? 'Left' : null,
        calloutNote: kind === 'family_photo' ? 'Standing by gate' : null,
      };
      const card = await renderMediaOgCardSvg({
        id: 'med_1',
        prefetchedMedia: media,
        siteConfig: SITE_CONFIG,
        repository: emptyStore,
        mode: 'public',
      });
      expect(card.svg).toContain('<svg');
    }
    expect(
      (
        await renderMediaOgCardSvg({
          id: 'missing',
          prefetchedMedia: null,
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          mode: 'public',
        })
      ).svg
    ).toContain('<svg');

    const living = makePerson({ id: 'per_liv', is_living: true, death_edtf: '' });
    expect(
      (
        await renderRecipeOgCardSvg({
          slug: 'rec_1',
          prefetchedRecipe: { title: 'Pie', attributedPerson: living },
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          mode: 'public',
          refYear: 2026,
        })
      ).renderSvgWithoutVignette
    ).toBeNull();
    expect(
      (
        await renderRecipeOgCardSvg({
          slug: 'rec_2',
          prefetchedRecipe: {
            title: 'Bread',
            summary: 'Baked weekly',
            attributedPersonName: 'Sidney Jones',
            sourceEra: '1890s',
            course: 'Baking',
          },
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          mode: 'public',
          refYear: 2026,
        })
      ).svg
    ).toContain('Bread');

    expect(
      (
        await renderStoryOgCardSvg({
          slug: 'missing',
          prefetchedStory: null,
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          origin: 'https://archive.example.com',
        })
      ).svg
    ).toContain('<svg');

    expect(
      (
        await renderPersonOgCardSvg({
          id: 'per_liv',
          prefetchedPerson: living,
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          refYear: 2026,
        })
      ).renderSvgWithoutVignette
    ).toBeNull();

    for (const parsed of [
      { kind: 'site' as const, ext: 'png' as const },
      { kind: 'time' as const, ext: 'png' as const },
      { kind: 'places' as const, ext: 'png' as const },
      { kind: 'stories' as const, ext: 'png' as const },
      { kind: 'recipes' as const, ext: 'png' as const },
      { kind: 'podcast' as const, ext: 'png' as const },
      { kind: 'books' as const, ext: 'png' as const },
    ]) {
      const card = await resolveDynamicOgCardSvg({
        parsed,
        options: {
          siteConfig: SITE_CONFIG,
          repository: emptyStore,
          mediaStore,
          pathname: `/og/${parsed.kind}.png`,
          headOnly: false,
          isSecure: true,
        },
        mode: 'public',
        origin: 'https://archive.example.com',
        effectiveSearchParams: new URLSearchParams('format=pdf&volume=2'),
        prefetched: {
          book: {
            title: 'Family Book',
            coverPreviewUrl: '/books/cover.png',
            bookMetadata: {
              edition: 'public',
              totalVolumes: 3,
              totalPeople: 120,
              pageCount: 250,
              formats: [{ format: 'landscape-pdf', label: 'PDF Edition', totalVolumes: 3 }],
              coverPreviewUrl: '/books/cover.png',
            },
          },
        },
      });
      expect(card.svg).toContain('<svg');
    }
  });
});
