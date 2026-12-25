import {
  asRevisionId,
  type KinshipEdge,
  parseKinloomConfig,
  type RawPerson,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { OgEntityStore } from './ogContentResolvers.js';
import { resolveRouteHeadTagsBlock } from './ogHeadRewrite.js';
import { resolveKinshipOgSummary } from './ogKinshipResolver.js';
import { signOgPreviewKey } from './ogPreviewKey.js';
import { createOgPreviewKeyRouteHandler } from './routes/og/ogAuth.js';
import { renderKinshipOgCardSvg } from './routes/og/ogExplorerCards.js';
import { handleDynamicOgRequest } from './routes/ogRoutes.js';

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
});

const FIXED_CLOCK = {
  now: () => new Date('2026-06-15T00:00:00Z'),
  nowIso: () => '2026-06-15T00:00:00Z',
  currentYear: () => 2026,
};

function makePerson(overrides: Partial<RawPerson> & { id: string; full_name: string }): RawPerson {
  return {
    slug: overrides.id.replaceAll('_', '-'),
    given_name: overrides.full_name.split(' ')[0] ?? 'Person',
    surname: overrides.full_name.split(' ').slice(1).join(' ') || 'Alder',
    alt_names: [],
    sex: 'U',
    lineage_group: 'alder',
    birth_edtf: '1850',
    death_edtf: '1920',
    is_living: false,
    portrait_url: null,
    ...overrides,
  };
}

function makeStoredPersonRow(person: RawPerson, rev = 1): StoredEntityRow {
  return {
    entity_type: 'person',
    entity_id: person.id,
    slug: person.slug ?? null,
    data: person,
    current_revision_id: asRevisionId(rev),
    has_primary_source: true,
    deleted_at: null,
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('edge-only kinship OG loader, revision cache, and caller deduplication', () => {
  it('uses loadActiveKinshipEdges instead of loadActiveSnapshot, caches by head_revision_id, and fetches at most one connector person', async () => {
    const parent = makePerson({
      id: 'per_parent',
      full_name: 'Sidney Jones',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const childA = makePerson({
      id: 'per_a',
      full_name: 'Zhang Wei',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Taylor Brown',
      birth_edtf: '1852',
      death_edtf: '1925',
    });

    const loadEdgesSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(10),
      edges: [
        { from: childA.id, to: parent.id, relation: 'child' as const },
        { from: parent.id, to: childB.id, relation: 'parent' as const },
      ],
    }));
    const loadSnapshotSpy = vi.fn(async () => {
      throw new Error('loadActiveSnapshot must not be called when loadActiveKinshipEdges is present');
    });
    const getEntitySpy = vi.fn(async (entityType: string, entityId: string) => {
      if (entityType === 'person' && entityId === parent.id) {
        return makeStoredPersonRow(parent, 10);
      }
      return null;
    });
    const getHeadRevisionIdSpy = vi.fn(async () => asRevisionId(10));

    const store: OgEntityStore = {
      getEntity: getEntitySpy,
      getHeadRevisionId: getHeadRevisionIdSpy,
      getLivingPersonIds: async () => new Set(),
      loadActiveKinshipEdges: loadEdgesSpy,
      loadActiveSnapshot: loadSnapshotSpy,
    };

    const first = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    const second = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      connected: true,
      stepCount: 2,
      commonAncestorName: 'Sidney Jones',
      connectorKind: 'mrca',
      overlapYears: { start: 1852, end: 1920, durationYears: 68 },
      lifespanSpan: '1850–1925',
    });
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadEdgesSpy).toHaveBeenCalledTimes(1);
    // One connector person lookup per call (2 calls = 2 lookups of per_parent only)
    expect(getEntitySpy).toHaveBeenCalledTimes(2);
    expect(getEntitySpy).toHaveBeenCalledWith('person', parent.id);
  });

  it('invalidates cached kinship graph immediately when head_revision_id advances and bypasses cache when head_revision_id <= 0 or absent', async () => {
    const p1 = makePerson({ id: 'per_1', full_name: 'Sidney Jones', birth_edtf: '1820', death_edtf: '1890' });
    const p2 = makePerson({ id: 'per_2', full_name: 'Zhang Wei', birth_edtf: '1850', death_edtf: '1920' });

    let headRev = 1;
    let edges: KinshipEdge[] = [];

    const loadEdgesSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(headRev),
      edges: [...edges],
    }));

    const store: OgEntityStore = {
      getEntity: async () => null,
      getHeadRevisionId: async () => asRevisionId(headRev),
      getLivingPersonIds: async () => new Set(),
      loadActiveKinshipEdges: loadEdgesSpy,
    };

    // Revision 1: disconnected
    const r1 = await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(r1?.connected).toBe(false);
    expect(loadEdgesSpy).toHaveBeenCalledTimes(1);

    // Revision 2: edge added -> reloads and becomes connected
    headRev = 2;
    edges = [{ from: p1.id, to: p2.id, relation: 'parent' }];
    const r2 = await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(r2).toMatchObject({ connected: true, stepCount: 1 });
    expect(loadEdgesSpy).toHaveBeenCalledTimes(2);

    // Revision 3: edge deleted -> reloads and becomes disconnected again
    headRev = 3;
    edges = [];
    const r3 = await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(r3?.connected).toBe(false);
    expect(loadEdgesSpy).toHaveBeenCalledTimes(3);

    // head_revision_id <= 0 bypasses cache
    headRev = 0;
    await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(loadEdgesSpy).toHaveBeenCalledTimes(5);

    // Absent getHeadRevisionId also bypasses cache
    const noHeadRevSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(5),
      edges: [{ from: p1.id, to: p2.id, relation: 'spouse' as const }],
    }));
    const noHeadStore: OgEntityStore = {
      getEntity: async () => null,
      loadActiveKinshipEdges: noHeadRevSpy,
    };
    await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: noHeadStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    await resolveKinshipOgSummary({
      fromPerson: p1,
      toPerson: p2,
      entityStore: noHeadStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(noHeadRevSpy).toHaveBeenCalledTimes(2);
  });

  it('redacts connector ancestor name when flagged by getLivingPersonIds or isOgPersonRedacted', async () => {
    const connector = makePerson({
      id: 'per_conn',
      full_name: 'Alex Garcia',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const livingConnector = makePerson({
      id: 'per_conn',
      full_name: 'Alex Garcia',
      birth_edtf: '1980',
      death_edtf: '',
      is_living: true,
    });
    const childA = makePerson({
      id: 'per_a',
      full_name: 'Sidney Jones',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Zhang Wei',
      birth_edtf: '1852',
      death_edtf: '1925',
    });
    const edges: KinshipEdge[] = [
      { from: childA.id, to: connector.id, relation: 'child' },
      { from: connector.id, to: childB.id, relation: 'parent' },
    ];

    // Redacted via getLivingPersonIds even if raw record looks deceased
    const livingIdStore: OgEntityStore = {
      getEntity: async (_t, id) => (id === connector.id ? makeStoredPersonRow(connector) : null),
      getLivingPersonIds: async () => new Set([connector.id]),
      loadActiveKinshipEdges: async () => ({ head_revision_id: asRevisionId(1), edges }),
    };
    const res1 = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: livingIdStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(res1).toMatchObject({ connected: true, commonAncestorName: null, connectorKind: null });

    // Redacted via isOgPersonRedacted even if getLivingPersonIds is empty
    const livingRecordStore: OgEntityStore = {
      getEntity: async (_t, id) => (id === livingConnector.id ? makeStoredPersonRow(livingConnector) : null),
      getLivingPersonIds: async () => new Set(),
      loadActiveKinshipEdges: async () => ({ head_revision_id: asRevisionId(1), edges }),
    };
    const res2 = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: livingRecordStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(res2).toMatchObject({ connected: true, commonAncestorName: null, connectorKind: null });
  });

  it('resolves kinship on archives with >50,000 non-person entities and enforces MAX_KINSHIP_OG_EDGES (100,000)', async () => {
    const pA = makePerson({ id: 'per_a', full_name: 'Sidney Jones', birth_edtf: '1820', death_edtf: '1890' });
    const pB = makePerson({ id: 'per_b', full_name: 'Zhang Wei', birth_edtf: '1850', death_edtf: '1920' });

    // Even in the fallback snapshot path with 55,000 non-person entities, kinship resolves cleanly
    const nonPersonEntities: StoredEntityRow[] = Array.from({ length: 55_000 }, (_, i) => ({
      entity_type: 'event' as const,
      entity_id: `evt_${i}`,
      slug: null,
      data: { id: `evt_${i}` },
      current_revision_id: asRevisionId(1),
      has_primary_source: false,
      deleted_at: null,
      updated_at: '2026-01-01T00:00:00Z',
    }));

    const largeArchiveStore: OgEntityStore = {
      getEntity: async () => null,
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(1),
        entities: nonPersonEntities,
        kinship: [
          {
            edge_id: 'e1',
            edge: { from: pA.id, to: pB.id, relation: 'parent' },
            current_revision_id: asRevisionId(1),
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    };

    const resolved = await resolveKinshipOgSummary({
      fromPerson: pA,
      toPerson: pB,
      entityStore: largeArchiveStore,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(resolved).toMatchObject({ connected: true, stepCount: 1 });

    // Exceeding 100,000 active kinship edges fails closed to null and caches the limit state
    const oversizedEdges: KinshipEdge[] = Array.from({ length: 100_001 }, (_, i) => ({
      from: `per_${i}`,
      to: `per_${i + 1}`,
      relation: 'parent',
    }));
    const oversizedLoadSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(42),
      edges: oversizedEdges,
    }));
    const oversizedStore: OgEntityStore = {
      getEntity: async () => null,
      getHeadRevisionId: async () => asRevisionId(42),
      loadActiveKinshipEdges: oversizedLoadSpy,
    };

    expect(
      await resolveKinshipOgSummary({
        fromPerson: pA,
        toPerson: pB,
        entityStore: oversizedStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();
    // Second call at same revision hits cached exceededEdgeLimit without reloading
    expect(
      await resolveKinshipOgSummary({
        fromPerson: pA,
        toPerson: pB,
        entityStore: oversizedStore,
        siteConfig: SITE_CONFIG,
        refYear: 2026,
      })
    ).toBeNull();
    expect(oversizedLoadSpy).toHaveBeenCalledTimes(1);
  });

  it('skips kinship graph loads on POST /api/og/preview-key and invalid ?og= HTML/PNG requests, and deduplicates private /og/kinship.png', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG, { initialIso: FIXED_CLOCK.nowIso() });
    const parent = makePerson({
      id: 'per_parent',
      full_name: 'Sidney Jones',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const childA = makePerson({
      id: 'per_a',
      full_name: 'Zhang Wei',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Taylor Brown',
      birth_edtf: '1852',
      death_edtf: '1925',
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: FIXED_CLOCK.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: parent.id,
          slug: parent.slug ?? null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed parent',
          has_primary_source: true,
          before_json: null,
          after_json: parent,
        },
        {
          entity_type: 'person',
          entity_id: childA.id,
          slug: childA.slug ?? null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed childA',
          has_primary_source: true,
          before_json: null,
          after_json: childA,
        },
        {
          entity_type: 'person',
          entity_id: childB.id,
          slug: childB.slug ?? null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed childB',
          has_primary_source: true,
          before_json: null,
          after_json: childB,
        },
        {
          entity_type: 'kinship_edge',
          entity_id: 'edge_a_p',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Link A -> parent',
          has_primary_source: true,
          before_json: null,
          after_json: { from: childA.id, to: parent.id, relation: 'child' },
        },
        {
          entity_type: 'kinship_edge',
          entity_id: 'edge_p_b',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Link parent -> B',
          has_primary_source: true,
          before_json: null,
          after_json: { from: parent.id, to: childB.id, relation: 'parent' },
        },
      ],
    });

    const loadEdgesSpy = vi.spyOn(ports.repository, 'loadActiveKinshipEdges');
    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const secret = 'test-kinship-preview-secret-0123456789abcdef';

    // 1. POST /api/og/preview-key executes zero kinship graph loads
    const previewKeyHandler = createOgPreviewKeyRouteHandler({
      siteConfig: SITE_CONFIG,
      entityStore: ports.repository,
      clock: FIXED_CLOCK,
      mode: 'private',
      sessionSecret: secret,
    });
    const previewReq = new Request('https://archive.example.com/api/og/preview-key', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://archive.example.com' },
      body: JSON.stringify({ path: `/kinship?from=${childA.id}&to=${childB.id}` }),
    });
    const previewRes = await previewKeyHandler({
      request: previewReq,
      url: new URL(previewReq.url),
      pathname: '/api/og/preview-key',
      method: 'POST',
      isSecure: true,
      segments: ['api', 'og', 'preview-key'],
      auth: {
        principal: { kind: 'user', email: 'steward@example.org', role: 'admin', display_name: 'Steward' },
        authMethod: 'cookie',
        inviteToken: null,
      },
      telemetry: undefined,
    });
    expect(previewRes?.status).toBe(200);
    const previewJson = (await previewRes?.json()) as { key: string | null };
    expect(previewJson.key).toMatch(/^v1\./);
    expect(loadEdgesSpy).not.toHaveBeenCalled();
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // 2. Invalid ?og= HTML head rewrite executes zero kinship graph loads
    const invalidKey = 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    await resolveRouteHeadTagsBlock({
      url: new URL(`https://archive.example.com/kinship?from=${childA.id}&to=${childB.id}&og=${invalidKey}`),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: FIXED_CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: secret,
    });
    expect(loadEdgesSpy).not.toHaveBeenCalled();
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // 3. Invalid ?og= private /og/kinship.png executes zero kinship graph loads
    const invalidPngRes = await handleDynamicOgRequest({
      pathname: '/og/kinship.png',
      searchParams: new URLSearchParams({ from: childA.id, to: childB.id }),
      origin: 'https://archive.example.com',
      headOnly: false,
      isSecure: true,
      mode: 'private',
      principal: { kind: 'anonymous' },
      ogPreviewKey: invalidKey,
      sessionSecret: secret,
      siteConfig: SITE_CONFIG,
      repository: ports.repository,
      clock: FIXED_CLOCK,
    });
    expect(invalidPngRes?.status).toBe(403);
    expect(loadEdgesSpy).not.toHaveBeenCalled();
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // 4. Valid private signed /og/kinship.png resolves kinship once and matches direct render output
    const validKey = await signOgPreviewKey({ kind: 'kinship', from: childA.id, to: childB.id }, secret);
    let capturedSvg = '';
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getEntityBySlugSpy = vi.spyOn(ports.repository, 'getEntityBySlug');
    const validPngRes = await handleDynamicOgRequest({
      pathname: '/og/kinship.png',
      searchParams: new URLSearchParams({ from: childA.id, to: childB.id }),
      origin: 'https://archive.example.com',
      headOnly: false,
      isSecure: true,
      mode: 'private',
      principal: { kind: 'anonymous' },
      ogPreviewKey: validKey,
      sessionSecret: secret,
      siteConfig: SITE_CONFIG,
      repository: ports.repository,
      clock: FIXED_CLOCK,
      ogImageRasterizer: {
        rasterizeSvgToPng: async (svg) => {
          capturedSvg = svg;
          return new Uint8Array([137, 80, 78, 71]);
        },
      },
    });
    expect(validPngRes?.status).toBe(200);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadEdgesSpy).toHaveBeenCalledTimes(1);
    // Endpoints (per_a, per_b) looked up once in auth and reused via prefetched; connector (per_parent) looked up once
    const endpointLookups = [
      ...getEntityBySlugSpy.mock.calls.filter(([t]) => t === 'person').map(([, id]) => id),
      ...getEntitySpy.mock.calls.filter(([t]) => t === 'person').map(([, id]) => id),
    ];
    expect(endpointLookups.filter((id) => id === childA.id)).toHaveLength(1);
    expect(endpointLookups.filter((id) => id === childB.id)).toHaveLength(1);
    expect(endpointLookups.filter((id) => id === parent.id)).toHaveLength(1);

    // Compare against un-prefetched direct renderKinshipOgCardSvg output
    const directCard = await renderKinshipOgCardSvg({
      siteConfig: SITE_CONFIG,
      repository: ports.repository,
      effectiveSearchParams: new URLSearchParams({ from: childA.id, to: childB.id }),
      refYear: 2026,
    });
    expect(capturedSvg).toBe(directCard.svg);
    expect(capturedSvg).toContain('Sidney Jones');

    // Also verify valid signed-preview HTML head rewrite resolves kinship after HMAC verification
    const validHtmlHead = await resolveRouteHeadTagsBlock({
      url: new URL(
        `https://archive.example.com/kinship?from=${childA.id}&to=${childB.id}&og=${encodeURIComponent(validKey)}`
      ),
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      clock: FIXED_CLOCK,
      mode: 'private',
      principal: { kind: 'anonymous' },
      sessionSecret: secret,
    });
    expect(validHtmlHead).toContain('Sidney Jones');
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    // Graph cache was already warm at the same head_revision_id -> still 1 call!
    expect(loadEdgesSpy).toHaveBeenCalledTimes(1);
  });

  it('shares the compiled kinship graph cache across per-request store wrappers via getCacheIdentity()', async () => {
    const parent = makePerson({
      id: 'per_parent',
      full_name: 'Sidney Jones',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const childA = makePerson({
      id: 'per_a',
      full_name: 'Zhang Wei',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Taylor Brown',
      birth_edtf: '1852',
      death_edtf: '1925',
    });

    const sharedDbIdentity = { kind: 'd1-binding-stub' };
    let headRev = 42;
    let edges: KinshipEdge[] = [
      { from: childA.id, to: parent.id, relation: 'child' },
      { from: parent.id, to: childB.id, relation: 'parent' },
    ];
    const loadEdgesSpy = vi.fn(async () => ({
      head_revision_id: asRevisionId(headRev),
      edges: [...edges],
    }));

    const makePerRequestWrapper = (): OgEntityStore => ({
      getCacheIdentity: () => sharedDbIdentity,
      getEntity: async (entityType, entityId) =>
        entityType === 'person' && entityId === parent.id ? makeStoredPersonRow(parent, headRev) : null,
      getHeadRevisionId: async () => asRevisionId(headRev),
      getLivingPersonIds: async () => new Set(),
      loadActiveKinshipEdges: loadEdgesSpy,
    });

    const wrapper1 = makePerRequestWrapper();
    const wrapper2 = makePerRequestWrapper();
    expect(wrapper1).not.toBe(wrapper2);

    const r1 = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: wrapper1,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    const r2 = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: wrapper2,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });

    expect(r1).toEqual(r2);
    expect(r1?.commonAncestorName).toBe('Sidney Jones');
    // Distinct wrapper objects sharing getCacheIdentity() hit the same WeakMap cache entry.
    expect(loadEdgesSpy).toHaveBeenCalledTimes(1);

    // Advancing head_revision_id invalidates the shared cache entry on a third fresh wrapper.
    headRev = 43;
    edges = [];
    const wrapper3 = makePerRequestWrapper();
    const r3 = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: wrapper3,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });
    expect(r3?.connected).toBe(false);
    expect(loadEdgesSpy).toHaveBeenCalledTimes(2);
  });

  it('does not resurrect a soft-deleted connector from a stale fallbackSnapshot', async () => {
    const parent = makePerson({
      id: 'per_deleted_parent',
      full_name: 'Sidney Jones',
      birth_edtf: '1820',
      death_edtf: '1890',
    });
    const childA = makePerson({
      id: 'per_a',
      full_name: 'Zhang Wei',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const childB = makePerson({
      id: 'per_b',
      full_name: 'Taylor Brown',
      birth_edtf: '1852',
      death_edtf: '1925',
    });

    const staleActiveRow = makeStoredPersonRow(parent, 10);
    const softDeletedRow: StoredEntityRow = {
      ...staleActiveRow,
      current_revision_id: asRevisionId(11),
      deleted_at: '2026-06-15T00:00:00Z',
    };

    const store: OgEntityStore = {
      getEntity: async (entityType, entityId) => {
        if (entityType === 'person' && entityId === parent.id) {
          return softDeletedRow;
        }
        return null;
      },
      getLivingPersonIds: async () => new Set(),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(10),
        entities: [staleActiveRow],
        kinship: [
          {
            edge_id: 'e1',
            edge: { from: childA.id, to: parent.id, relation: 'child' },
            family_xref: null,
            current_revision_id: asRevisionId(10),
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            edge_id: 'e2',
            edge: { from: parent.id, to: childB.id, relation: 'parent' },
            family_xref: null,
            current_revision_id: asRevisionId(10),
            deleted_at: null,
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    };

    const summary = await resolveKinshipOgSummary({
      fromPerson: childA,
      toPerson: childB,
      entityStore: store,
      siteConfig: SITE_CONFIG,
      refYear: 2026,
    });

    expect(summary).toMatchObject({
      connected: true,
      stepCount: 2,
      commonAncestorName: null,
      connectorKind: null,
    });
  });
});
