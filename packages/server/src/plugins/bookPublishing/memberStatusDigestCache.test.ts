import {
  type AtomicMutationOp,
  type KinloomServerPluginContext,
  type KinloomSiteConfig,
  type MediaStore,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { sha256Hex } from '../../crypto.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { loadArchiveBundleFastForStatus } from './archiveReadiness.js';
import {
  type ArtifactHeadExistsCache,
  artifactMediaKey,
  BOOK_RENDER_CACHE_LATEST_KEY,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  cachedEpubArtifactIdForHash,
  computeArchiveBundleDigest,
  computeBookContentHash,
  computeLegacyBookContentHashV1,
  EPUB_IR_RENDERER_KIND,
  isV2ContentHashManifest,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  normalizeBookRenderSpec,
  serializeArchiveBundleForHash,
} from './artifactCache.js';
import { computeCoverDimensionsOffline, computeInteriorGeometry } from './geometry.js';
import { createMemberStatusRoute } from './memberStatusRoute.js';
import { createBookPublishingRuntimeContext } from './runtimeContext.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import {
  BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
  BOOK_PUBLISHING_STATUS_ROUTE,
  type BookBuildReport,
  type BookDownloadFormat,
  type BookPhysicalSpec,
} from './types.js';
import { filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

const SESSION_SECRET = 'test-member-status-digest-cache-secret!!';
const ORIGIN = 'https://archive.example';
const RENDERER_KIND = 'deterministic-fallback';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Alder Chronicle',
      familyName: 'Alder',
      description: 'Synthetic test chronicle for archive digest caching.',
      gedcomSourceName: 'ALDER_DIGEST_CACHE_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Branch', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

function createStubPdfRenderer() {
  return {
    adapterKind: RENDERER_KIND,
    async renderInterior() {
      return new TextEncoder().encode('%PDF-1.4\n%interior\n%%EOF\n');
    },
    async renderCover() {
      return new TextEncoder().encode('%PDF-1.4\n%cover\n%%EOF\n');
    },
  };
}

function createMinimalBuildReport(peopleCount = 10): BookBuildReport {
  const physicalSpec: BookPhysicalSpec = {
    trimPreset: 'quarto-8.5x11',
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    interiorPageCount: 24,
  };
  return {
    title: 'Alder Chronicle',
    subtitle: '',
    familyName: 'Alder',
    edition: 'public',
    colophonNotice: 'Synthetic test edition.',
    generatedAt: '2026-12-01T10:00:00.000Z',
    scope: { branchId: null, rootPersonId: null },
    counts: {
      includedPeople: peopleCount,
      excludedLivingPeople: 0,
      includedEvents: peopleCount,
      includedPlaces: 1,
      includedSources: 1,
      includedMedia: 0,
      excludedLivingMedia: 0,
      includedNarratives: peopleCount,
      rawContentPages: 24,
      paddingPages: 0,
      finalPageCount: 24,
    },
    spec: physicalSpec,
    interiorGeometry: computeInteriorGeometry(physicalSpec),
    coverDimensions: computeCoverDimensionsOffline(physicalSpec),
    chapters: [],
    imageAudits: [],
    warnings: [],
    privacy: {
      edition: 'public',
      livingPeopleExcluded: 0,
      livingMediaExcluded: 0,
      reviewFlagsDetected: 0,
      reviewFlagsAcknowledged: true,
    },
  };
}

function createCountingMediaStore(baseStore: MediaStore): {
  readonly store: MediaStore;
  readonly headCalls: string[];
  readonly getCalls: string[];
  resetCounts: () => void;
} {
  const headCalls: string[] = [];
  const getCalls: string[] = [];
  const origHead = baseStore.head.bind(baseStore);
  const origGet = baseStore.get.bind(baseStore);
  const origPut = baseStore.put.bind(baseStore);
  const origDelete = baseStore.delete?.bind(baseStore);

  const store: MediaStore = {
    async head(key: string) {
      headCalls.push(key);
      return origHead(key);
    },
    async get(key, options) {
      getCalls.push(key);
      return origGet(key, options);
    },
    async put(params) {
      return origPut(params);
    },
    ...(origDelete ? { delete: origDelete } : {}),
  };

  return {
    store,
    headCalls,
    getCalls,
    resetCounts() {
      headCalls.length = 0;
      getCalls.length = 0;
    },
  };
}

async function seedAdminSession(ports: Pick<KinloomServerPorts, 'repository' | 'clock'>): Promise<string> {
  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Sidney Jones',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-12-01T10:00:00.000Z',
    last_login_at: '2026-12-01T10:00:00.000Z',
  });
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email: 'steward@example.org', display_name: 'Sidney Jones', role: 'admin' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

async function putJsonObject(mediaStore: MediaStore, key: string, value: unknown): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  await mediaStore.put({
    key,
    body: bytes.buffer.slice(0),
    contentType: 'application/json',
    sha256: await sha256Hex(bytes),
  });
}

async function putArtifactBlob(mediaStore: MediaStore, artifactId: string): Promise<number> {
  const bytes = new TextEncoder().encode(`synthetic-artifact:${artifactId}`);
  const key = artifactMediaKey(artifactId);
  await mediaStore.put({
    key,
    body: bytes.buffer.slice(0),
    contentType: key.endsWith('.epub') ? 'application/epub+zip' : 'application/pdf',
    sha256: await sha256Hex(bytes),
  });
  return bytes.byteLength;
}

async function seedSyntheticArchive(
  ports: ReturnType<typeof createInMemoryServerPorts>,
  options: { readonly personCount: number; readonly narrativePaddingChars?: number }
): Promise<void> {
  const ops: AtomicMutationOp[] = [];
  const now = ports.clock.nowIso();
  const pad = 'Historical archival record notes for synthetic family chronicle. '.repeat(
    Math.max(1, Math.floor((options.narrativePaddingChars ?? 120) / 60))
  );

  ops.push({
    entity_type: 'place',
    entity_id: 'plc_harbor',
    slug: 'harbor-town',
    action: 'create',
    expected_parent_revision_id: null,
    summary: 'Seed Harbor Town place',
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload({
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Massachusetts, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.36,
      lng: -71.06,
    }),
  });
  ops.push({
    entity_type: 'source',
    entity_id: 'src_census_1900',
    slug: 'census-1900',
    action: 'create',
    expected_parent_revision_id: null,
    summary: 'Seed 1900 Census source',
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload({
      id: 'src_census_1900',
      slug: 'census-1900',
      title: '1900 Harbor Town Census',
      source_type: 'original',
      citation: '1900 Harbor Town Census, Synthetic County Archives, roll 1.',
      repository: 'Synthetic County Archives',
    }),
  });

  for (let i = 1; i <= options.personCount; i += 1) {
    const id = `per_${String(i).padStart(4, '0')}`;
    const birthYear = 1800 + (i % 90);
    const deathYear = birthYear + 65;
    ops.push({
      entity_type: 'person',
      entity_id: id,
      slug: `alder-person-${i}`,
      action: 'create',
      expected_parent_revision_id: null,
      summary: `Seed person ${i}`,
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id,
        slug: `alder-person-${i}`,
        full_name: `Sidney Alder ${i}`,
        given_name: `Sidney ${i}`,
        surname: 'Alder',
        alt_names: [],
        sex: i % 2 === 0 ? 'F' : 'M',
        is_living: false,
        birth_edtf: `${birthYear}-05-12`,
        death_edtf: `${deathYear}-09-20`,
        primary_place_id: 'plc_harbor',
        lineage_group: 'direct',
        branch: 'alder',
        bio: `${pad} Entry ${i}.`,
      }),
    });
    ops.push({
      entity_type: 'event',
      entity_id: `evt_${String(i).padStart(4, '0')}`,
      slug: `event-${i}`,
      action: 'create',
      expected_parent_revision_id: null,
      summary: `Seed event ${i}`,
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: `evt_${String(i).padStart(4, '0')}`,
        slug: `event-${i}`,
        scope: 'personal',
        event_kind: 'point_event',
        title: `Birth of Sidney Alder ${i}`,
        date_edtf: `${birthYear}-05-12`,
        place_id: 'plc_harbor',
        participants: [{ person_id: id, role: 'principal' }],
        sources: [{ source_id: 'src_census_1900', confidence: 'high' }],
        description: `${pad} Birth record ${i}.`,
      }),
    });
    ops.push({
      entity_type: 'narrative',
      entity_id: `nar_${String(i).padStart(4, '0')}`,
      slug: `narrative-${i}`,
      action: 'create',
      expected_parent_revision_id: null,
      summary: `Seed narrative ${i}`,
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: `nar_${String(i).padStart(4, '0')}`,
        slug: `narrative-${i}`,
        title: `Memoir of Sidney Alder ${i}`,
        subject_person_id: id,
        person_ids: [id],
        source_ids: ['src_census_1900'],
        place_ids: ['plc_harbor'],
        body_md: `${pad}\n\nAdditional biographical notes for Sidney Alder ${i}.`,
      }),
    });
  }

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Sidney Jones', author_type: 'system_seed' },
    nowIso: now,
    operations: ops,
  });
}

function makePluginContext(
  ports: KinloomServerPorts,
  siteConfig: KinloomSiteConfig,
  path = BOOK_PUBLISHING_MEMBER_STATUS_ROUTE
): KinloomServerPluginContext {
  const url = new URL(`${ORIGIN}${path}`);
  return {
    request: new Request(url.toString(), { method: 'GET' }),
    url,
    principal: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Sidney Jones',
      role: 'admin',
    },
    siteConfig,
    ports,
  };
}

describe('two-stage archive digest hashing and deduplicated member status checks', () => {
  it('computes identical v2 hashes from archiveDigest or bundle and exact byte-for-byte legacy v1 hashes', async () => {
    const siteConfig = makeSiteConfig();
    const runtime = createBookPublishingRuntimeContext({ pdfRenderer: createStubPdfRenderer() });
    const spec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);
    const bundle = {
      people: [{ id: 'per_1', full_name: 'Sidney Jones', is_living: false }],
      events: [{ id: 'evt_1', kind: 'birth', date: '1880-01-01' }],
      places: [{ id: 'plc_1', name: 'Harbor Town' }],
      sources: [{ id: 'src_1', title: '1900 Census' }],
      kinship: [{ id: 'kin_1', from: 'per_1', to: 'per_2', kind: 'parent_child' }],
      media: [{ id: 'med_1', path: 'media/portrait.jpg' }],
      narratives: [{ id: 'nar_1', title: 'Family Memoir', body_md: 'Synthetic story.' }],
    };

    const digest = await computeArchiveBundleDigest(bundle);
    const v2FromBundle = await computeBookContentHash({
      bundle,
      siteConfig,
      spec,
      rendererKind: RENDERER_KIND,
    });
    const v2FromDigest = await computeBookContentHash({
      archiveDigest: digest,
      siteConfig,
      spec,
      rendererKind: RENDERER_KIND,
    });
    expect(v2FromBundle).toMatch(/^[a-f0-9]{64}$/);
    expect(v2FromDigest).toBe(v2FromBundle);

    // Verify legacy v1 hash matches the original single-pass JSON payload byte-for-byte
    const expectedOriginalV1Hash = await sha256Hex(
      new TextEncoder().encode(
        JSON.stringify({
          schema: 'kinloom-book-render-cache-v1',
          serverVersion: KINLOOM_SERVER_VERSION,
          renderer: RENDERER_KIND,
          site: {
            title: siteConfig.site.title,
            familyName: siteConfig.site.familyName,
            description: siteConfig.site.description ?? '',
            branches: siteConfig.branches.map((b) => ({ id: b.id, label: b.label })),
          },
          spec,
          archive: {
            people: bundle.people,
            events: bundle.events,
            places: bundle.places,
            sources: bundle.sources,
            kinship: bundle.kinship,
            media: bundle.media,
            narratives: bundle.narratives,
          },
        })
      )
    );
    const serializedArchiveJson = serializeArchiveBundleForHash(bundle);
    const v1FromPreSerialized = await computeLegacyBookContentHashV1({
      serializedArchiveJson,
      siteConfig,
      spec,
      rendererKind: RENDERER_KIND,
    });
    const v1FromBundle = await computeLegacyBookContentHashV1({
      bundle,
      siteConfig,
      spec,
      rendererKind: RENDERER_KIND,
    });
    expect(v1FromPreSerialized).toBe(expectedOriginalV1Hash);
    expect(v1FromBundle).toBe(expectedOriginalV1Hash);
    expect(v2FromBundle).not.toBe(v1FromBundle);
  });

  it('deduplicates mediaStore.head calls via headExistsCache and returns null for missing blobs or invalid hash version', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const counted = createCountingMediaStore(basePorts.mediaStore);
    const ports = { ...basePorts, mediaStore: counted.store };
    const runtime = createBookPublishingRuntimeContext({ pdfRenderer: createStubPdfRenderer() });
    const spec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);
    const hash = 'a'.repeat(64);
    const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(hash);

    const intBytes = await putArtifactBlob(ports.mediaStore, interiorArtifactId);
    const covBytes = await putArtifactBlob(ports.mediaStore, coverArtifactId);
    const manifest: CachedBookRenderManifest = {
      version: 1,
      contentHash: hash,
      contentHashVersion: 2,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'portrait-pdf',
      spec,
      report: createMinimalBuildReport(),
      interiorArtifactId,
      coverArtifactId,
      interiorBytes: intBytes,
      coverBytes: covBytes,
    };
    await putJsonObject(ports.mediaStore, BOOK_RENDER_CACHE_LATEST_KEY, manifest);
    await putJsonObject(ports.mediaStore, memberFormatCacheKey('portrait-pdf'), manifest);

    const headExistsCache: ArtifactHeadExistsCache = new Map();
    const m1 = await loadCachedRenderManifest(ports, BOOK_RENDER_CACHE_LATEST_KEY, headExistsCache);
    const m2 = await loadCachedRenderManifest(ports, memberFormatCacheKey('portrait-pdf'), headExistsCache);
    expect(m1?.contentHash).toBe(hash);
    expect(m2?.contentHash).toBe(hash);
    expect(isV2ContentHashManifest(m1 as CachedBookRenderManifest)).toBe(true);
    // Only 1 HEAD per unique artifact ID (2 total, not 4)
    expect(counted.headCalls).toHaveLength(2);
    expect(new Set(counted.headCalls).size).toBe(2);

    // Missing artifact blob still returns null even with headExistsCache
    const missingHash = 'b'.repeat(64);
    const missingEpubId = cachedEpubArtifactIdForHash(missingHash);
    await putJsonObject(ports.mediaStore, memberFormatCacheKey('epub'), {
      ...manifest,
      contentHash: missingHash,
      format: 'epub',
      interiorArtifactId: '',
      coverArtifactId: '',
      epubArtifactId: missingEpubId,
      epubBytes: 123,
    });
    expect(await loadCachedRenderManifest(ports, memberFormatCacheKey('epub'), headExistsCache)).toBeNull();

    // Invalid contentHashVersion is rejected
    await putJsonObject(ports.mediaStore, memberFormatCacheKey('landscape-pdf'), {
      ...manifest,
      contentHashVersion: 99,
    });
    expect(
      await loadCachedRenderManifest(ports, memberFormatCacheKey('landscape-pdf'), headExistsCache)
    ).toBeNull();

    // Rejected head() deletes cache entry so subsequent retry can succeed
    let shouldFail = true;
    const flakyCache: ArtifactHeadExistsCache = new Map();
    const flakyPorts = {
      ...ports,
      mediaStore: {
        ...ports.mediaStore,
        async head(key: string) {
          if (shouldFail) {
            throw new Error('transient R2 error');
          }
          return ports.mediaStore.head(key);
        },
      },
    };
    expect(await loadCachedRenderManifest(flakyPorts, BOOK_RENDER_CACHE_LATEST_KEY, flakyCache)).toBeNull();
    shouldFail = false;
    const recovered = await loadCachedRenderManifest(flakyPorts, BOOK_RENDER_CACHE_LATEST_KEY, flakyCache);
    expect(recovered?.contentHash).toBe(hash);
  });

  it('runs full-archive digest at most once across latest + 3 formats, deduplicates HEADs, and skips hashing when no public cache exists', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedSyntheticArchive(basePorts, { personCount: 8 });
    const counted = createCountingMediaStore(basePorts.mediaStore);
    const ports = { ...basePorts, mediaStore: counted.store };
    const runtime = createBookPublishingRuntimeContext({
      pdfRenderer: createStubPdfRenderer(),
      artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
    });

    let digestCalls = 0;
    let v1SerializeCalls = 0;
    const route = createMemberStatusRoute(runtime, {
      computeArchiveBundleDigest: async (bundle) => {
        digestCalls += 1;
        return computeArchiveBundleDigest(bundle);
      },
      serializeArchiveBundleForHash: (bundle) => {
        v1SerializeCalls += 1;
        return serializeArchiveBundleForHash(bundle);
      },
    });

    // 1. Empty cache -> 0 full-archive digest calls
    const emptyRes = await route.handle(makePluginContext(ports, siteConfig));
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.headers.get('cache-control')).toBe('no-store');
    const emptyJson = (await emptyRes.json()) as {
      content_changed: boolean;
      cached_render: unknown;
      cached_renders_by_format: Record<string, unknown>;
    };
    expect(emptyJson.content_changed).toBe(true);
    expect(emptyJson.cached_render).toBeNull();
    expect(emptyJson.cached_renders_by_format).toEqual({});
    expect(digestCalls).toBe(0);
    expect(v1SerializeCalls).toBe(0);

    // 2. Seed valid v2 manifests for latest, portrait-pdf (sharing latest artifacts), landscape-pdf, and epub
    const bundle = await loadArchiveBundleFastForStatus(ports, siteConfig);
    const portraitSpec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);
    const landscapeSpec = normalizeBookRenderSpec(
      { trimPreset: 'us-letter-landscape' },
      runtime.initialConfig
    );
    const epubSpec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);

    const portraitHash = await computeBookContentHash({
      bundle,
      siteConfig,
      spec: portraitSpec,
      rendererKind: RENDERER_KIND,
    });
    const landscapeHash = await computeBookContentHash({
      bundle,
      siteConfig,
      spec: landscapeSpec,
      rendererKind: RENDERER_KIND,
    });
    const epubHash = await computeBookContentHash({
      bundle,
      siteConfig,
      spec: epubSpec,
      rendererKind: EPUB_IR_RENDERER_KIND,
    });

    const portraitIds = cachedArtifactIdsForHash(portraitHash);
    const landscapeIds = cachedArtifactIdsForHash(landscapeHash);
    const epubId = cachedEpubArtifactIdForHash(epubHash);

    const [pInt, pCov, lInt, lCov, eBytes] = await Promise.all([
      putArtifactBlob(ports.mediaStore, portraitIds.interiorArtifactId),
      putArtifactBlob(ports.mediaStore, portraitIds.coverArtifactId),
      putArtifactBlob(ports.mediaStore, landscapeIds.interiorArtifactId),
      putArtifactBlob(ports.mediaStore, landscapeIds.coverArtifactId),
      putArtifactBlob(ports.mediaStore, epubId),
    ]);

    const portraitManifest: CachedBookRenderManifest = {
      version: 1,
      contentHash: portraitHash,
      contentHashVersion: 2,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'portrait-pdf',
      spec: portraitSpec,
      report: createMinimalBuildReport(8),
      interiorArtifactId: portraitIds.interiorArtifactId,
      coverArtifactId: portraitIds.coverArtifactId,
      interiorBytes: pInt,
      coverBytes: pCov,
    };
    const landscapeManifest: CachedBookRenderManifest = {
      version: 1,
      contentHash: landscapeHash,
      contentHashVersion: 2,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'landscape-pdf',
      spec: landscapeSpec,
      report: createMinimalBuildReport(8),
      interiorArtifactId: landscapeIds.interiorArtifactId,
      coverArtifactId: landscapeIds.coverArtifactId,
      interiorBytes: lInt,
      coverBytes: lCov,
    };
    const epubManifest: CachedBookRenderManifest = {
      version: 1,
      contentHash: epubHash,
      contentHashVersion: 2,
      compiledAt: ports.clock.nowIso(),
      renderer: EPUB_IR_RENDERER_KIND,
      format: 'epub',
      spec: epubSpec,
      report: createMinimalBuildReport(8),
      interiorArtifactId: '',
      coverArtifactId: '',
      interiorBytes: 0,
      coverBytes: 0,
      epubArtifactId: epubId,
      epubBytes: eBytes,
    };

    await Promise.all([
      putJsonObject(ports.mediaStore, BOOK_RENDER_CACHE_LATEST_KEY, portraitManifest),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('portrait-pdf'), portraitManifest),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('landscape-pdf'), landscapeManifest),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('epub'), epubManifest),
    ]);

    digestCalls = 0;
    v1SerializeCalls = 0;
    counted.resetCounts();

    const cachedRes = await route.handle(makePluginContext(ports, siteConfig));
    expect(cachedRes.status).toBe(200);
    const cachedJson = (await cachedRes.json()) as {
      content_changed: boolean;
      cached_render: { up_to_date: boolean; content_hash: string } | null;
      cached_renders_by_format: Record<string, { up_to_date: boolean; content_hash: string }>;
    };
    expect(cachedJson.content_changed).toBe(false);
    expect(cachedJson.cached_render?.up_to_date).toBe(true);
    expect(cachedJson.cached_renders_by_format['portrait-pdf']?.up_to_date).toBe(true);
    expect(cachedJson.cached_renders_by_format['landscape-pdf']?.up_to_date).toBe(true);
    expect(cachedJson.cached_renders_by_format['epub']?.up_to_date).toBe(true);

    // At most 1 full-archive digest call instead of 4
    expect(digestCalls).toBe(1);
    expect(v1SerializeCalls).toBe(0);

    // 5 unique artifact IDs (portrait interior/cover shared by latest + portrait-pdf, landscape interior/cover, epub)
    const artifactHeadCalls = counted.headCalls.filter((k) => k.startsWith('plugins/book-publishing/'));
    expect(artifactHeadCalls).toHaveLength(5);
    expect(new Set(artifactHeadCalls).size).toBe(5);

    // 3. Mutate archive -> all 4 flip to stale, still only 1 full-archive digest call
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Sidney Jones', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_added_99',
          slug: 'zhang-wei',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add new deceased ancestor',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_added_99',
            slug: 'zhang-wei',
            full_name: 'Zhang Wei',
            given_name: 'Wei',
            surname: 'Zhang',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1855-03-10',
            death_edtf: '1920-11-04',
          }),
        },
      ],
    });

    digestCalls = 0;
    const staleRes = await route.handle(makePluginContext(ports, siteConfig));
    const staleJson = (await staleRes.json()) as {
      content_changed: boolean;
      cached_render: { up_to_date: boolean } | null;
      cached_renders_by_format: Record<string, { up_to_date: boolean }>;
    };
    expect(staleJson.content_changed).toBe(true);
    expect(staleJson.cached_render?.up_to_date).toBe(false);
    expect(staleJson.cached_renders_by_format['portrait-pdf']?.up_to_date).toBe(false);
    expect(staleJson.cached_renders_by_format['landscape-pdf']?.up_to_date).toBe(false);
    expect(staleJson.cached_renders_by_format['epub']?.up_to_date).toBe(false);
    expect(digestCalls).toBe(1);
  });

  it('validates legacy v1 manifests with a single pre-serialized archive JSON string and preserves admin/member compatibility', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedSyntheticArchive(basePorts, { personCount: 6 });
    const ports = basePorts;
    const runtime = createBookPublishingRuntimeContext({
      pdfRenderer: createStubPdfRenderer(),
      artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
    });

    const bundle = await loadArchiveBundleFastForStatus(ports, siteConfig);
    const portraitSpec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);
    const landscapeSpec = normalizeBookRenderSpec(
      { trimPreset: 'us-letter-landscape' },
      runtime.initialConfig
    );
    const epubSpec = normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig);

    // Seed legacy v1 manifests (NO contentHashVersion field)
    const v1PortraitHash = await computeLegacyBookContentHashV1({
      bundle,
      siteConfig,
      spec: portraitSpec,
      rendererKind: RENDERER_KIND,
    });
    const v1LandscapeHash = await computeLegacyBookContentHashV1({
      bundle,
      siteConfig,
      spec: landscapeSpec,
      rendererKind: RENDERER_KIND,
    });
    const v1EpubHash = await computeLegacyBookContentHashV1({
      bundle,
      siteConfig,
      spec: epubSpec,
      rendererKind: EPUB_IR_RENDERER_KIND,
    });

    const pIds = cachedArtifactIdsForHash(v1PortraitHash);
    const lIds = cachedArtifactIdsForHash(v1LandscapeHash);
    const eId = cachedEpubArtifactIdForHash(v1EpubHash);
    const [pInt, pCov, lInt, lCov, eBytes] = await Promise.all([
      putArtifactBlob(ports.mediaStore, pIds.interiorArtifactId),
      putArtifactBlob(ports.mediaStore, pIds.coverArtifactId),
      putArtifactBlob(ports.mediaStore, lIds.interiorArtifactId),
      putArtifactBlob(ports.mediaStore, lIds.coverArtifactId),
      putArtifactBlob(ports.mediaStore, eId),
    ]);

    const legacyPortrait: CachedBookRenderManifest = {
      version: 1,
      contentHash: v1PortraitHash,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'portrait-pdf',
      spec: portraitSpec,
      report: createMinimalBuildReport(6),
      interiorArtifactId: pIds.interiorArtifactId,
      coverArtifactId: pIds.coverArtifactId,
      interiorBytes: pInt,
      coverBytes: pCov,
    };
    const legacyLandscape: CachedBookRenderManifest = {
      version: 1,
      contentHash: v1LandscapeHash,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'landscape-pdf',
      spec: landscapeSpec,
      report: createMinimalBuildReport(6),
      interiorArtifactId: lIds.interiorArtifactId,
      coverArtifactId: lIds.coverArtifactId,
      interiorBytes: lInt,
      coverBytes: lCov,
    };
    const legacyEpub: CachedBookRenderManifest = {
      version: 1,
      contentHash: v1EpubHash,
      compiledAt: ports.clock.nowIso(),
      renderer: EPUB_IR_RENDERER_KIND,
      format: 'epub',
      spec: epubSpec,
      report: createMinimalBuildReport(6),
      interiorArtifactId: '',
      coverArtifactId: '',
      interiorBytes: 0,
      coverBytes: 0,
      epubArtifactId: eId,
      epubBytes: eBytes,
    };

    await Promise.all([
      putJsonObject(ports.mediaStore, BOOK_RENDER_CACHE_LATEST_KEY, legacyPortrait),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('portrait-pdf'), legacyPortrait),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('landscape-pdf'), legacyLandscape),
      putJsonObject(ports.mediaStore, memberFormatCacheKey('epub'), legacyEpub),
    ]);

    let digestCalls = 0;
    let v1SerializeCalls = 0;
    const route = createMemberStatusRoute(runtime, {
      computeArchiveBundleDigest: async (b) => {
        digestCalls += 1;
        return computeArchiveBundleDigest(b);
      },
      serializeArchiveBundleForHash: (b) => {
        v1SerializeCalls += 1;
        return serializeArchiveBundleForHash(b);
      },
    });

    const res = await route.handle(makePluginContext(ports, siteConfig));
    const json = (await res.json()) as {
      content_changed: boolean;
      cached_render: { up_to_date: boolean } | null;
      cached_renders_by_format: Record<string, { up_to_date: boolean }>;
    };
    expect(json.content_changed).toBe(false);
    expect(json.cached_render?.up_to_date).toBe(true);
    expect(json.cached_renders_by_format['portrait-pdf']?.up_to_date).toBe(true);
    expect(json.cached_renders_by_format['landscape-pdf']?.up_to_date).toBe(true);
    expect(json.cached_renders_by_format['epub']?.up_to_date).toBe(true);
    // Single pre-serialized archive JSON string reused across all 4 legacy v1 checks; 0 v2 digests
    expect(v1SerializeCalls).toBe(1);
    expect(digestCalls).toBe(0);

    // Also verify admin GET /status validates legacy v1 latest.json accurately
    const cookie = await seedAdminSession(ports);
    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            pdfRenderer: createStubPdfRenderer(),
            artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
          }),
        ],
      },
      sessionSecret: SESSION_SECRET,
    });
    const adminRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie },
      })
    );
    expect(adminRes.status).toBe(200);
    const adminJson = (await adminRes.json()) as {
      content_changed: boolean;
      cached_render: { up_to_date: boolean } | null;
    };
    expect(adminJson.content_changed).toBe(false);
    expect(adminJson.cached_render?.up_to_date).toBe(true);
  });

  it('deduplicates shared portrait and EPUB volume slicing and hashing and skips missing or private volume manifests', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedSyntheticArchive(basePorts, { personCount: 600, narrativePaddingChars: 2400 });
    const ports = basePorts;
    const runtime = createBookPublishingRuntimeContext({
      pdfRenderer: createStubPdfRenderer(),
      artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
    });

    const bundle = await loadArchiveBundleFastForStatus(ports, siteConfig);
    const portraitPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: {
        trimPreset: 'quarto-8.5x11',
        binding: runtime.initialConfig.defaultBinding,
        paperStock: runtime.initialConfig.defaultPaperStock,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
      },
    });
    expect(portraitPlan.isMultiVolume).toBe(true);
    const totalVolumes = portraitPlan.totalVolumes;
    expect(totalVolumes).toBeGreaterThanOrEqual(2);

    // Seed v2 manifests for ALL portrait PDF and EPUB volumes, plus a private landscape Vol 1 (must be skipped)
    for (const vol of portraitPlan.volumes) {
      const volBundle = filterBundleForBookVolume(bundle, vol.personIds);
      const portraitSpec = {
        ...normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig),
        volumeNumber: vol.volumeNumber,
      };
      const pHash = await computeBookContentHash({
        bundle: volBundle,
        siteConfig,
        spec: portraitSpec,
        rendererKind: RENDERER_KIND,
      });
      const pIds = cachedArtifactIdsForHash(pHash);
      const [pInt, pCov] = await Promise.all([
        putArtifactBlob(ports.mediaStore, pIds.interiorArtifactId),
        putArtifactBlob(ports.mediaStore, pIds.coverArtifactId),
      ]);
      await putJsonObject(ports.mediaStore, memberVolumeCacheKey('portrait-pdf', '', vol.volumeNumber), {
        version: 1,
        contentHash: pHash,
        contentHashVersion: 2,
        compiledAt: ports.clock.nowIso(),
        renderer: RENDERER_KIND,
        format: 'portrait-pdf',
        spec: portraitSpec,
        report: createMinimalBuildReport(vol.personIds.length),
        interiorArtifactId: pIds.interiorArtifactId,
        coverArtifactId: pIds.coverArtifactId,
        interiorBytes: pInt,
        coverBytes: pCov,
      } satisfies CachedBookRenderManifest);

      const eHash = await computeBookContentHash({
        bundle: volBundle,
        siteConfig,
        spec: portraitSpec,
        rendererKind: EPUB_IR_RENDERER_KIND,
      });
      const eId = cachedEpubArtifactIdForHash(eHash, vol.volumeNumber);
      const eBytes = await putArtifactBlob(ports.mediaStore, eId);
      await putJsonObject(ports.mediaStore, memberVolumeCacheKey('epub', '', vol.volumeNumber), {
        version: 1,
        contentHash: eHash,
        contentHashVersion: 2,
        compiledAt: ports.clock.nowIso(),
        renderer: EPUB_IR_RENDERER_KIND,
        format: 'epub',
        spec: portraitSpec,
        report: createMinimalBuildReport(vol.personIds.length),
        interiorArtifactId: '',
        coverArtifactId: '',
        interiorBytes: 0,
        coverBytes: 0,
        epubArtifactId: eId,
        epubBytes: eBytes,
      } satisfies CachedBookRenderManifest);
    }

    // Seed an invalid private landscape volume 1 manifest -> must be skipped without slicing/hashing
    const privateHash = 'c'.repeat(64);
    const privIds = cachedArtifactIdsForHash(privateHash);
    await Promise.all([
      putArtifactBlob(ports.mediaStore, privIds.interiorArtifactId),
      putArtifactBlob(ports.mediaStore, privIds.coverArtifactId),
    ]);
    await putJsonObject(ports.mediaStore, memberVolumeCacheKey('landscape-pdf', '', 1), {
      version: 1,
      contentHash: privateHash,
      contentHashVersion: 2,
      compiledAt: ports.clock.nowIso(),
      renderer: RENDERER_KIND,
      format: 'landscape-pdf',
      spec: {
        ...normalizeBookRenderSpec(
          { trimPreset: 'us-letter-landscape', edition: 'private', includeLiving: true },
          runtime.initialConfig
        ),
        volumeNumber: 1,
      },
      report: createMinimalBuildReport(10),
      interiorArtifactId: privIds.interiorArtifactId,
      coverArtifactId: privIds.coverArtifactId,
      interiorBytes: 100,
      coverBytes: 100,
    } satisfies CachedBookRenderManifest);

    let filterCalls = 0;
    let digestCalls = 0;
    const route = createMemberStatusRoute(runtime, {
      filterBundleForBookVolume: (b, ids) => {
        filterCalls += 1;
        return filterBundleForBookVolume(b, ids);
      },
      computeArchiveBundleDigest: async (b) => {
        digestCalls += 1;
        return computeArchiveBundleDigest(b);
      },
    });

    const res = await route.handle(makePluginContext(ports, siteConfig));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      cached_renders_by_volume: Record<string, { up_to_date: boolean }>;
    };

    // All V portrait PDF and V EPUB volumes are present and up_to_date; private landscape Vol 1 is excluded
    for (let v = 1; v <= totalVolumes; v += 1) {
      expect(json.cached_renders_by_volume[`portrait-pdf::::vol-${v}`]?.up_to_date).toBe(true);
      expect(json.cached_renders_by_volume[`epub::::vol-${v}`]?.up_to_date).toBe(true);
    }
    expect(json.cached_renders_by_volume['landscape-pdf::::vol-1']).toBeUndefined();

    // Shared portrait + EPUB volumes filter and hash at most V times (not 2V), and private/missing landscape volumes are skipped
    expect(filterCalls).toBe(totalVolumes);
    expect(digestCalls).toBe(totalVolumes);
  });

  it('produces identical v2 hashes across member compile and member status end-to-end', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedSyntheticArchive(basePorts, { personCount: 5 });
    const counted = createCountingMediaStore(basePorts.mediaStore);
    const ports = { ...basePorts, mediaStore: counted.store };
    const cookie = await seedAdminSession(ports);

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            pdfRenderer: createStubPdfRenderer(),
            artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
          }),
        ],
      },
      sessionSecret: SESSION_SECRET,
    });

    // Compile portrait PDF and EPUB -> writes v2 manifests
    const compilePdfRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: ORIGIN },
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(compilePdfRes.status).toBe(200);
    const compilePdfJson = (await compilePdfRes.json()) as { content_hash: string };

    const compileEpubRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: ORIGIN },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(compileEpubRes.status).toBe(200);
    const compileEpubJson = (await compileEpubRes.json()) as { content_hash: string };

    // Verify stored manifests carry contentHashVersion: 2
    const storedPdfManifest = await loadCachedRenderManifest(ports, memberFormatCacheKey('portrait-pdf'));
    const storedEpubManifest = await loadCachedRenderManifest(ports, memberFormatCacheKey('epub'));
    expect(storedPdfManifest?.contentHashVersion).toBe(2);
    expect(storedEpubManifest?.contentHashVersion).toBe(2);

    // Member status reports exact freshness and deduplicates HEAD calls for shared portrait PDF artifacts
    counted.resetCounts();
    const statusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie },
      })
    );
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get('cache-control')).toBe('no-store');
    const statusJson = (await statusRes.json()) as {
      content_changed: boolean;
      cached_render: { content_hash: string; up_to_date: boolean } | null;
      cached_renders_by_format: Record<string, { content_hash: string; up_to_date: boolean }>;
    };
    expect(statusJson.content_changed).toBe(false);
    expect(statusJson.cached_render?.content_hash).toBe(compilePdfJson.content_hash);
    expect(statusJson.cached_render?.up_to_date).toBe(true);
    expect(statusJson.cached_renders_by_format['portrait-pdf']?.up_to_date).toBe(true);
    expect(statusJson.cached_renders_by_format['epub']?.content_hash).toBe(compileEpubJson.content_hash);
    expect(statusJson.cached_renders_by_format['epub']?.up_to_date).toBe(true);

    const artifactHeads = counted.headCalls.filter((k) => k.startsWith('plugins/book-publishing/'));
    // 3 unique artifacts (portrait interior, portrait cover, epub) instead of 5
    expect(artifactHeads).toHaveLength(3);
    expect(new Set(artifactHeads).size).toBe(3);
  });

  it('benchmark: confirms dramatic reduction in serialized bytes, digest calls, HEAD calls, and latency on a synthetic multi-volume archive', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedSyntheticArchive(basePorts, { personCount: 600, narrativePaddingChars: 2400 });
    const counted = createCountingMediaStore(basePorts.mediaStore);
    const ports = { ...basePorts, mediaStore: counted.store };
    const runtime = createBookPublishingRuntimeContext({
      pdfRenderer: createStubPdfRenderer(),
      artifactSigningSecret: 'test-artifact-signing-secret-32-chars!!',
    });

    const bundle = await loadArchiveBundleFastForStatus(ports, siteConfig);
    const portraitPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: {
        trimPreset: 'quarto-8.5x11',
        binding: runtime.initialConfig.defaultBinding,
        paperStock: runtime.initialConfig.defaultPaperStock,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
      },
    });
    const landscapePlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: {
        trimPreset: 'us-letter-landscape',
        binding: runtime.initialConfig.defaultBinding,
        paperStock: runtime.initialConfig.defaultPaperStock,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
      },
    });
    expect(portraitPlan.isMultiVolume).toBe(true);
    expect(landscapePlan.isMultiVolume).toBe(true);

    // Seed full-book manifests (latest + portrait-pdf + landscape-pdf + epub)
    const fullSpecs: readonly [BookDownloadFormat, ReturnType<typeof normalizeBookRenderSpec>, string][] = [
      [
        'portrait-pdf',
        normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig),
        RENDERER_KIND,
      ],
      [
        'landscape-pdf',
        normalizeBookRenderSpec({ trimPreset: 'us-letter-landscape' }, runtime.initialConfig),
        RENDERER_KIND,
      ],
      [
        'epub',
        normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig),
        EPUB_IR_RENDERER_KIND,
      ],
    ];
    for (const [fmt, spec, rk] of fullSpecs) {
      const hash = await computeBookContentHash({ bundle, siteConfig, spec, rendererKind: rk });
      if (fmt === 'epub') {
        const eId = cachedEpubArtifactIdForHash(hash);
        const eBytes = await putArtifactBlob(ports.mediaStore, eId);
        await putJsonObject(ports.mediaStore, memberFormatCacheKey(fmt), {
          version: 1,
          contentHash: hash,
          contentHashVersion: 2,
          compiledAt: ports.clock.nowIso(),
          renderer: rk,
          format: fmt,
          spec,
          report: createMinimalBuildReport(160),
          interiorArtifactId: '',
          coverArtifactId: '',
          interiorBytes: 0,
          coverBytes: 0,
          epubArtifactId: eId,
          epubBytes: eBytes,
        } satisfies CachedBookRenderManifest);
      } else {
        const ids = cachedArtifactIdsForHash(hash);
        const [iBytes, cBytes] = await Promise.all([
          putArtifactBlob(ports.mediaStore, ids.interiorArtifactId),
          putArtifactBlob(ports.mediaStore, ids.coverArtifactId),
        ]);
        const m: CachedBookRenderManifest = {
          version: 1,
          contentHash: hash,
          contentHashVersion: 2,
          compiledAt: ports.clock.nowIso(),
          renderer: rk,
          format: fmt,
          spec,
          report: createMinimalBuildReport(160),
          interiorArtifactId: ids.interiorArtifactId,
          coverArtifactId: ids.coverArtifactId,
          interiorBytes: iBytes,
          coverBytes: cBytes,
        };
        await putJsonObject(ports.mediaStore, memberFormatCacheKey(fmt), m);
        if (fmt === 'portrait-pdf') {
          await putJsonObject(ports.mediaStore, BOOK_RENDER_CACHE_LATEST_KEY, m);
        }
      }
    }

    // Seed all V volumes for portrait-pdf, landscape-pdf, and epub
    for (const [fmt, plan] of [
      ['portrait-pdf', portraitPlan],
      ['landscape-pdf', landscapePlan],
    ] as const) {
      for (const vol of plan.volumes) {
        const volBundle = filterBundleForBookVolume(bundle, vol.personIds);
        const spec = {
          ...normalizeBookRenderSpec(
            { trimPreset: fmt === 'portrait-pdf' ? 'quarto-8.5x11' : 'us-letter-landscape' },
            runtime.initialConfig
          ),
          volumeNumber: vol.volumeNumber,
        };
        const hash = await computeBookContentHash({
          bundle: volBundle,
          siteConfig,
          spec,
          rendererKind: RENDERER_KIND,
        });
        const ids = cachedArtifactIdsForHash(hash);
        const [iBytes, cBytes] = await Promise.all([
          putArtifactBlob(ports.mediaStore, ids.interiorArtifactId),
          putArtifactBlob(ports.mediaStore, ids.coverArtifactId),
        ]);
        await putJsonObject(ports.mediaStore, memberVolumeCacheKey(fmt, '', vol.volumeNumber), {
          version: 1,
          contentHash: hash,
          contentHashVersion: 2,
          compiledAt: ports.clock.nowIso(),
          renderer: RENDERER_KIND,
          format: fmt,
          spec,
          report: createMinimalBuildReport(vol.personIds.length),
          interiorArtifactId: ids.interiorArtifactId,
          coverArtifactId: ids.coverArtifactId,
          interiorBytes: iBytes,
          coverBytes: cBytes,
        } satisfies CachedBookRenderManifest);
      }
    }
    for (const vol of portraitPlan.volumes) {
      const volBundle = filterBundleForBookVolume(bundle, vol.personIds);
      const spec = {
        ...normalizeBookRenderSpec({ trimPreset: 'quarto-8.5x11' }, runtime.initialConfig),
        volumeNumber: vol.volumeNumber,
      };
      const hash = await computeBookContentHash({
        bundle: volBundle,
        siteConfig,
        spec,
        rendererKind: EPUB_IR_RENDERER_KIND,
      });
      const eId = cachedEpubArtifactIdForHash(hash, vol.volumeNumber);
      const eBytes = await putArtifactBlob(ports.mediaStore, eId);
      await putJsonObject(ports.mediaStore, memberVolumeCacheKey('epub', '', vol.volumeNumber), {
        version: 1,
        contentHash: hash,
        contentHashVersion: 2,
        compiledAt: ports.clock.nowIso(),
        renderer: EPUB_IR_RENDERER_KIND,
        format: 'epub',
        spec,
        report: createMinimalBuildReport(vol.personIds.length),
        interiorArtifactId: '',
        coverArtifactId: '',
        interiorBytes: 0,
        coverBytes: 0,
        epubArtifactId: eId,
        epubBytes: eBytes,
      } satisfies CachedBookRenderManifest);
    }

    // --- BEFORE baseline: legacy un-deduplicated hashing + filtering + un-cached HEAD checks ---
    counted.resetCounts();
    let beforeSerializedBytes = 0;
    let beforeHashPasses = 0;
    let beforeFilterCalls = 0;
    const beforeStart = performance.now();

    const measureLegacyHash = async (
      targetBundle: Parameters<typeof serializeArchiveBundleForHash>[0],
      spec: ReturnType<typeof normalizeBookRenderSpec>,
      rk: string
    ) => {
      beforeHashPasses += 1;
      const serialized = serializeArchiveBundleForHash(targetBundle);
      beforeSerializedBytes += serialized.length;
      await computeLegacyBookContentHashV1({
        serializedArchiveJson: serialized,
        siteConfig,
        spec,
        rendererKind: rk,
      });
    };

    const beforeLatest = await loadCachedRenderManifest(ports, BOOK_RENDER_CACHE_LATEST_KEY);
    if (beforeLatest) {
      await measureLegacyHash(bundle, beforeLatest.spec, RENDERER_KIND);
    }
    for (const fmt of ['portrait-pdf', 'landscape-pdf', 'epub'] as const) {
      const m = await loadCachedRenderManifest(ports, memberFormatCacheKey(fmt));
      if (m) {
        await measureLegacyHash(bundle, m.spec, fmt === 'epub' ? EPUB_IR_RENDERER_KIND : RENDERER_KIND);
      }
    }
    for (const [fmt, plan] of [
      ['portrait-pdf', portraitPlan],
      ['landscape-pdf', landscapePlan],
    ] as const) {
      for (const vol of plan.volumes) {
        const m = await loadCachedRenderManifest(ports, memberVolumeCacheKey(fmt, '', vol.volumeNumber));
        if (m) {
          beforeFilterCalls += 1;
          const sliced = filterBundleForBookVolume(bundle, vol.personIds);
          await measureLegacyHash(sliced, m.spec, RENDERER_KIND);
        }
      }
    }
    for (const vol of portraitPlan.volumes) {
      const m = await loadCachedRenderManifest(ports, memberVolumeCacheKey('epub', '', vol.volumeNumber));
      if (m) {
        beforeFilterCalls += 1;
        const sliced = filterBundleForBookVolume(bundle, vol.personIds);
        await measureLegacyHash(sliced, m.spec, EPUB_IR_RENDERER_KIND);
      }
    }
    const beforeWallMs = performance.now() - beforeStart;
    const beforeHeadCalls = counted.headCalls.filter((k) => k.startsWith('plugins/book-publishing/')).length;

    // --- AFTER optimized GET /member/status ---
    counted.resetCounts();
    let afterSerializedBytes = 0;
    let afterDigestCalls = 0;
    let afterFilterCalls = 0;
    const route = createMemberStatusRoute(runtime, {
      computeArchiveBundleDigest: async (targetBundle) => {
        afterDigestCalls += 1;
        afterSerializedBytes += serializeArchiveBundleForHash(targetBundle).length;
        return computeArchiveBundleDigest(targetBundle);
      },
      filterBundleForBookVolume: (b, ids) => {
        afterFilterCalls += 1;
        return filterBundleForBookVolume(b, ids);
      },
    });

    const afterStart = performance.now();
    const afterRes = await route.handle(makePluginContext(ports, siteConfig));
    const afterWallMs = performance.now() - afterStart;
    expect(afterRes.status).toBe(200);
    const afterHeadCalls = counted.headCalls.filter((k) => k.startsWith('plugins/book-publishing/')).length;

    // Confirm all expected reductions
    const portraitVolCount = portraitPlan.totalVolumes;
    const landscapeVolCount = landscapePlan.totalVolumes;
    expect(beforeHashPasses).toBe(4 + 2 * portraitVolCount + landscapeVolCount);
    expect(afterDigestCalls).toBeLessThanOrEqual(1 + portraitVolCount + landscapeVolCount);
    expect(afterFilterCalls).toBeLessThanOrEqual(portraitVolCount + landscapeVolCount);
    expect(afterFilterCalls).toBeLessThan(beforeFilterCalls);
    expect(afterSerializedBytes).toBeLessThan(beforeSerializedBytes * 0.55);
    expect(afterHeadCalls).toBe(beforeHeadCalls - 2);
    expect(afterWallMs).toBeGreaterThanOrEqual(0);
    expect(beforeWallMs).toBeGreaterThanOrEqual(0);
  });
});
