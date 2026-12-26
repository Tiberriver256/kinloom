import {
  asRevisionId,
  type EntityPayload,
  type MediaItem,
  type NonKinshipEntityType,
  type Place,
  parseKinloomConfig,
  type RawPerson,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { OgEntityStore } from './ogContentResolvers.js';
import { signOgPreviewKey } from './ogPreviewKey.js';
import { createKinloomServer } from './router.js';
import { createOgPreviewRouteHandler } from './routes/ogRoutes.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    canonicalUrl: 'https://archive.example.com',
  },
  privacy: {
    referenceYear: 2026,
    stripLivingPortraits: true,
    privateModeShowsBirthDate: false,
  },
  brand: {
    dynamicOg: true,
  },
});

const SESSION_SECRET = 'test-session-secret-0123456789abcdef';
const PREVIOUS_SESSION_SECRET = 'prev-session-secret-fedcba9876543210';

const DECEASED_PERSON: RawPerson = {
  id: 'per_arthur',
  slug: 'arthur-alder',
  given_name: 'Arthur',
  surname: 'Alder',
  full_name: 'Arthur Alder',
  alt_names: [],
  sex: 'M',
  lineage_group: 'alder',
  birth_edtf: '1898',
  death_edtf: '1974',
  is_living: false,
  portrait_url: null,
};

const LIVING_PERSON: RawPerson = {
  id: 'per_alex',
  slug: 'alex-garcia',
  given_name: 'Alex',
  surname: 'Garcia',
  full_name: 'Alex Garcia',
  alt_names: [],
  sex: 'U',
  lineage_group: 'alder',
  birth_edtf: '1992',
  death_edtf: '',
  is_living: true,
  portrait_url: null,
};

const SAFE_PLACE: Place = {
  id: 'pla_portland',
  slug: 'portland-oregon',
  name: 'Portland',
  full_name: 'Portland, Oregon',
  place_type: 'town',
  parent_id: null,
  lat: 45.5152,
  lng: -122.6784,
  summary: 'Historic shipwright port on the Willamette River.',
};

const LIVING_NAMED_PLACE: Place = {
  id: 'pla_alex_home',
  slug: 'alex-garcia-house',
  name: 'Alex Garcia House',
  full_name: 'Alex Garcia House, Oregon',
  place_type: 'town',
  parent_id: null,
  lat: 45.5,
  lng: -122.6,
  summary: 'Residence of Alex Garcia.',
};

async function createSeededServer(options?: {
  readonly mode?: 'private' | 'public';
  readonly previousSessionSecret?: string;
}) {
  const ports = createInMemoryServerPorts(SITE_CONFIG, { initialIso: '2026-06-15T00:00:00Z' });
  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
    nowIso: '2026-06-15T00:00:00Z',
    operations: [
      {
        entity_type: 'person',
        entity_id: DECEASED_PERSON.id,
        slug: DECEASED_PERSON.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed deceased person',
        has_primary_source: true,
        before_json: null,
        after_json: DECEASED_PERSON,
      },
      {
        entity_type: 'person',
        entity_id: LIVING_PERSON.id,
        slug: LIVING_PERSON.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living person',
        has_primary_source: true,
        before_json: null,
        after_json: LIVING_PERSON,
      },
      {
        entity_type: 'place',
        entity_id: SAFE_PLACE.id,
        slug: SAFE_PLACE.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed safe place',
        has_primary_source: true,
        before_json: null,
        after_json: SAFE_PLACE,
      },
      {
        entity_type: 'place',
        entity_id: LIVING_NAMED_PLACE.id,
        slug: LIVING_NAMED_PLACE.slug ?? null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living-named place',
        has_primary_source: true,
        before_json: null,
        after_json: LIVING_NAMED_PLACE,
      },
    ],
  });

  const server = createKinloomServer({
    siteConfig: SITE_CONFIG,
    ports,
    mode: options?.mode ?? 'private',
    sessionSecret: SESSION_SECRET,
    ...(options?.previousSessionSecret ? { previousSessionSecret: options.previousSessionSecret } : {}),
  });

  return { server, ports };
}

describe('GET /api/og/preview', () => {
  it('returns verified InvitePreviewDestination with relative authorized /og/*.png?og= imageUrl and strict privacy headers', async () => {
    const { server } = await createSeededServer();
    const personKey = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);

    const res = await server.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(personKey)}`
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');

    const body = (await res.json()) as {
      destination: { kind: string; title: string; description?: string; imageUrl?: string } | null;
    };
    expect(body.destination).not.toBeNull();
    expect(body.destination?.kind).toBe('person');
    expect(body.destination?.title).toContain('Arthur Alder');
    expect(body.destination?.title).not.toContain('| Alder Family Archive');
    expect(body.destination?.description).toContain('Arthur Alder');
    expect(body.destination?.imageUrl).toBe(
      `/og/person/${encodeURIComponent(DECEASED_PERSON.id)}.png?og=${encodeURIComponent(personKey)}`
    );

    // Direct ?og= key must never grant session or archive data access
    const archiveRes = await server.fetch(
      new Request(`https://archive.example.com/api/bundle?og=${encodeURIComponent(personKey)}`)
    );
    expect([401, 403]).toContain(archiveRes.status);
  });

  it('supports secret rotation via previousSessionSecret', async () => {
    const { server } = await createSeededServer({ previousSessionSecret: PREVIOUS_SESSION_SECRET });
    const rotatedKey = await signOgPreviewKey({ kind: 'place', id: SAFE_PLACE.id }, PREVIOUS_SESSION_SECRET);

    const res = await server.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/place/portland-oregon')}&og=${encodeURIComponent(rotatedKey)}`
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const body = (await res.json()) as {
      destination: { kind: string; title: string; imageUrl?: string } | null;
    };
    expect(body.destination).toMatchObject({
      kind: 'place',
      title: 'Portland, Oregon',
      imageUrl: `/og/place/${encodeURIComponent(SAFE_PLACE.id)}.png?og=${encodeURIComponent(rotatedKey)}`,
    });
  });

  it('fails closed with uniform { destination: null } for living people, living-named places, tampered keys, missing keys, and invalid paths', async () => {
    const { server } = await createSeededServer();
    const deceasedKey = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);
    const livingPersonKey = await signOgPreviewKey({ kind: 'person', id: LIVING_PERSON.id }, SESSION_SECRET);
    const livingPlaceKey = await signOgPreviewKey(
      { kind: 'place', id: LIVING_NAMED_PLACE.id },
      SESSION_SECRET
    );
    const tamperedKey = `${deceasedKey.slice(0, -1)}${deceasedKey.endsWith('a') ? 'b' : 'a'}`;

    const cases = [
      // Living person with valid key signed directly for them
      `/api/og/preview?path=${encodeURIComponent('/person/alex-garcia')}&og=${encodeURIComponent(livingPersonKey)}`,
      // Living person referenced in tree focus param
      `/api/og/preview?path=${encodeURIComponent('/tree?focus=alex-garcia')}&og=${encodeURIComponent(
        await signOgPreviewKey({ kind: 'tree', focus: LIVING_PERSON.id }, SESSION_SECRET)
      )}`,
      // Place naming a living person
      `/api/og/preview?path=${encodeURIComponent('/place/alex-garcia-house')}&og=${encodeURIComponent(livingPlaceKey)}`,
      // Tampered key on deceased person
      `/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(tamperedKey)}`,
      // Key minted for one entity used on another
      `/api/og/preview?path=${encodeURIComponent('/place/portland-oregon')}&og=${encodeURIComponent(deceasedKey)}`,
      // Missing entity
      `/api/og/preview?path=${encodeURIComponent('/person/missing-person')}&og=${encodeURIComponent(deceasedKey)}`,
      // Missing ?og= key
      `/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}`,
      // Missing path
      `/api/og/preview?og=${encodeURIComponent(deceasedKey)}`,
      // Root path
      `/api/og/preview?path=%2F&og=${encodeURIComponent(deceasedKey)}`,
      // External path
      `/api/og/preview?path=${encodeURIComponent('https://evil.example/person/arthur-alder')}&og=${encodeURIComponent(deceasedKey)}`,
    ];

    for (const reqPath of cases) {
      const res = await server.fetch(new Request(`https://archive.example.com${reqPath}`));
      expect(res.status, reqPath).toBe(200);
      expect(res.headers.get('cache-control'), reqPath).toBe('private, no-store');
      expect(res.headers.get('referrer-policy'), reqPath).toBe('no-referrer');
      const body = (await res.json()) as { destination: unknown };
      expect(body, reqPath).toEqual({ destination: null });
    }
  });

  it('returns { destination: null } in public mode and fails closed on store errors', async () => {
    const { server: publicServer } = await createSeededServer({ mode: 'public' });
    const key = await signOgPreviewKey({ kind: 'person', id: DECEASED_PERSON.id }, SESSION_SECRET);
    const pubRes = await publicServer.fetch(
      new Request(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(key)}`
      )
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('cache-control')).toBe('private, no-store');
    expect(pubRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await pubRes.json()).toEqual({ destination: null });

    const throwingHandler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: {
        getEntity: async () => {
          throw new Error('store unavailable');
        },
      },
      clock: {
        now: () => new Date('2026-06-15T00:00:00Z'),
        nowIso: () => '2026-06-15T00:00:00Z',
        currentYear: () => 2026,
      },
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });

    const errRes = await throwingHandler({
      request: new Request('https://archive.example.com/api/og/preview'),
      url: new URL(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(key)}`
      ),
      pathname: '/api/og/preview',
      segments: ['api', 'og', 'preview'],
      method: 'GET',
      isSecure: true,
      auth: {
        principal: { kind: 'anonymous' },
        authMethod: 'none',
        bearerRejected: false,
        inviteToken: null,
      },
    });
    expect(errRes).not.toBeNull();
    expect(errRes?.status).toBe(200);
    expect(errRes?.headers.get('cache-control')).toBe('private, no-store');
    expect(errRes?.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await errRes?.json()).toEqual({ destination: null });
  });

  it('fails closed on place previews when getLivingPersonIds is absent, falls back to getEntity without getEntitiesBatch, and reuses WeakMap cache per revision', async () => {
    const clock = {
      now: () => new Date('2026-06-15T00:00:00Z'),
      nowIso: () => '2026-06-15T00:00:00Z',
      currentYear: () => 2026,
    };
    const makeCtx = (reqPath: string) => ({
      request: new Request(`https://archive.example.com${reqPath}`),
      url: new URL(`https://archive.example.com${reqPath}`),
      pathname: '/api/og/preview',
      segments: ['api', 'og', 'preview'],
      method: 'GET',
      isSecure: true,
      auth: {
        principal: { kind: 'anonymous' as const },
        authMethod: 'none' as const,
        bearerRejected: false,
        inviteToken: null,
      },
    });
    const toRecord = (
      entity_type: NonKinshipEntityType,
      entity_id: string,
      data: unknown
    ): StoredEntityRow => ({
      entity_type,
      entity_id,
      slug: null,
      data: data as EntityPayload,
      current_revision_id: asRevisionId(1),
      has_primary_source: true,
      updated_at: '2026-06-15T00:00:00Z',
      deleted_at: null,
    });

    const safePlaceKey = await signOgPreviewKey({ kind: 'place', id: SAFE_PLACE.id }, SESSION_SECRET);
    const livingPlaceKey = await signOgPreviewKey(
      { kind: 'place', id: LIVING_NAMED_PLACE.id },
      SESSION_SECRET
    );

    // 1. Missing getLivingPersonIds -> fail closed even for a safe place
    const storeWithoutLivingIds: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'place' && id === SAFE_PLACE.id) {
          return toRecord('place', SAFE_PLACE.id, SAFE_PLACE);
        }
        return null;
      },
    };
    const noLivingIdsHandler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: storeWithoutLivingIds,
      clock,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });
    const failClosedRes = await noLivingIdsHandler(
      makeCtx(
        `/api/og/preview?path=${encodeURIComponent(`/place/${SAFE_PLACE.id}`)}&og=${encodeURIComponent(safePlaceKey)}`
      )
    );
    expect(failClosedRes?.status).toBe(200);
    expect(await failClosedRes?.json()).toEqual({ destination: null });

    // 2. Missing getEntitiesBatch but getLivingPersonIds present -> falls back to getEntity and scrubs living-named places
    const storeWithoutBatch: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'place' && id === LIVING_NAMED_PLACE.id) {
          return toRecord('place', LIVING_NAMED_PLACE.id, LIVING_NAMED_PLACE);
        }
        if (type === 'place' && id === SAFE_PLACE.id) {
          return toRecord('place', SAFE_PLACE.id, SAFE_PLACE);
        }
        if (type === 'person' && id === LIVING_PERSON.id) {
          return toRecord('person', LIVING_PERSON.id, LIVING_PERSON);
        }
        return null;
      },
      getLivingPersonIds: async () => new Set([LIVING_PERSON.id]),
    };
    const noBatchHandler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: storeWithoutBatch,
      clock,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });
    const scrubbedRes = await noBatchHandler(
      makeCtx(
        `/api/og/preview?path=${encodeURIComponent(`/place/${LIVING_NAMED_PLACE.id}`)}&og=${encodeURIComponent(livingPlaceKey)}`
      )
    );
    expect(scrubbedRes?.status).toBe(200);
    expect(await scrubbedRes?.json()).toEqual({ destination: null });

    const safeNoBatchRes = await noBatchHandler(
      makeCtx(
        `/api/og/preview?path=${encodeURIComponent(`/place/${SAFE_PLACE.id}`)}&og=${encodeURIComponent(safePlaceKey)}`
      )
    );
    expect(safeNoBatchRes?.status).toBe(200);
    expect(await safeNoBatchRes?.json()).toMatchObject({
      destination: { kind: 'place', title: 'Portland, Oregon' },
    });

    // 3. Direct entityStore pass-through preserves WeakMap cache per head revision
    const getEntitiesBatchSpy = vi.fn(async () => {
      return new Map([[`person:${LIVING_PERSON.id}`, toRecord('person', LIVING_PERSON.id, LIVING_PERSON)]]);
    });
    const cachedStore: OgEntityStore = {
      getEntity: async (type, id) => {
        if (type === 'place' && id === SAFE_PLACE.id) {
          return toRecord('place', SAFE_PLACE.id, SAFE_PLACE);
        }
        return null;
      },
      getEntitiesBatch: getEntitiesBatchSpy,
      getLivingPersonIds: async () => new Set([LIVING_PERSON.id]),
      getHeadRevisionId: async () => asRevisionId(42),
    };
    const cachedHandler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: cachedStore,
      clock,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });
    const reqPath = `/api/og/preview?path=${encodeURIComponent(`/place/${SAFE_PLACE.id}`)}&og=${encodeURIComponent(safePlaceKey)}`;
    const firstRes = await cachedHandler(makeCtx(reqPath));
    const secondRes = await cachedHandler(makeCtx(reqPath));
    expect(firstRes?.status).toBe(200);
    expect(secondRes?.status).toBe(200);
    expect(await secondRes?.json()).toMatchObject({
      destination: { kind: 'place', title: 'Portland, Oregon' },
    });
    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(1);
  });

  it('pre-verifies HMAC before touching entityStore or assetHandler on expensive canonical-ID media and evidence routes', async () => {
    const getEntitySpy = vi.fn<OgEntityStore['getEntity']>(async () => null);
    const getLivingPersonIdsSpy = vi.fn<NonNullable<OgEntityStore['getLivingPersonIds']>>(
      async () => new Set<string>()
    );
    const loadActiveSnapshotSpy = vi.fn<NonNullable<OgEntityStore['loadActiveSnapshot']>>(async () => {
      throw new Error('loadActiveSnapshot should not be called before HMAC pre-verification');
    });
    const loadReadingSourceLinkedEntitiesSpy = vi.fn<
      NonNullable<OgEntityStore['loadReadingSourceLinkedEntities']>
    >(async () => {
      throw new Error('loadReadingSourceLinkedEntities should not be called before HMAC pre-verification');
    });
    const fetchAssetSpy = vi.fn(async () => new Response(null, { status: 404 }));

    const handler = createOgPreviewRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: {
        getEntity: getEntitySpy,
        getLivingPersonIds: getLivingPersonIdsSpy,
        loadActiveSnapshot: loadActiveSnapshotSpy,
        loadReadingSourceLinkedEntities: loadReadingSourceLinkedEntitiesSpy,
      },
      assetHandler: {
        fetch: fetchAssetSpy,
      },
      clock: {
        now: () => new Date('2026-06-15T00:00:00Z'),
        nowIso: () => '2026-06-15T00:00:00Z',
        currentYear: () => 2026,
      },
      mode: 'private',
      sessionSecret: SESSION_SECRET,
    });

    const junkKey = `v1.${'A'.repeat(43)}`;
    const expensivePaths = [
      '/media/med_historic_photo',
      '/media/med_historic_photo?callout=c1',
      '/evidence?item=med_historic_photo',
      '/evidence?item=med_historic_photo&callout=c1',
      '/evidence?read=src_diary_1901',
      '/evidence?read=src_diary_1901&page=2',
      '/evidence/src_diary_1901',
      '/evidence/src_diary_1901?page=2',
    ];

    for (const targetPath of expensivePaths) {
      const reqUrl = new URL(
        `https://archive.example.com/api/og/preview?path=${encodeURIComponent(targetPath)}&og=${encodeURIComponent(junkKey)}`
      );
      const res = await handler({
        request: new Request(reqUrl),
        url: reqUrl,
        pathname: '/api/og/preview',
        segments: ['api', 'og', 'preview'],
        method: 'GET',
        isSecure: true,
        auth: {
          principal: { kind: 'anonymous' },
          authMethod: 'none',
          bearerRejected: false,
          inviteToken: null,
        },
      });
      expect(res?.status, targetPath).toBe(200);
      expect(res?.headers.get('cache-control'), targetPath).toBe('private, no-store');
      expect(res?.headers.get('referrer-policy'), targetPath).toBe('no-referrer');
      expect(await res?.json(), targetPath).toEqual({ destination: null });
    }

    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(getLivingPersonIdsSpy).not.toHaveBeenCalled();
    expect(loadActiveSnapshotSpy).not.toHaveBeenCalled();
    expect(loadReadingSourceLinkedEntitiesSpy).not.toHaveBeenCalled();
    expect(fetchAssetSpy).not.toHaveBeenCalled();

    // Valid signed media key still passes pre-HMAC verification on both /media/:id and /evidence?item=
    const { server, ports } = await createSeededServer();
    const safeMedia: MediaItem = {
      id: 'med_shipyard_1912',
      kind: 'family_photo',
      file: '/media/shipyard-1912.jpg',
      caption: 'Portland shipyard crew in 1912',
      person_id: DECEASED_PERSON.id,
      date_edtf: '1912',
      provenance: 'Alder family album',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-15T00:00:00Z',
      operations: [
        {
          entity_type: 'media',
          entity_id: safeMedia.id,
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed safe media item',
          has_primary_source: true,
          before_json: null,
          after_json: safeMedia,
        },
      ],
    });
    const mediaKey = await signOgPreviewKey({ kind: 'media', id: safeMedia.id }, SESSION_SECRET);
    for (const validPath of [`/media/${safeMedia.id}`, `/evidence?item=${safeMedia.id}`]) {
      const res = await server.fetch(
        new Request(
          `https://archive.example.com/api/og/preview?path=${encodeURIComponent(validPath)}&og=${encodeURIComponent(mediaKey)}`
        )
      );
      expect(res.status, validPath).toBe(200);
      const body = (await res.json()) as { destination: { kind: string; title: string } | null };
      expect(body.destination, validPath).not.toBeNull();
      expect(body.destination?.kind, validPath).toBe('media');
      expect(body.destination?.title, validPath).toContain('Portland shipyard crew in 1912');
    }
  });
});
