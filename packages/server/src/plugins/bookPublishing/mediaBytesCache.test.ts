import {
  type AtomicMutationOp,
  type KinloomSiteConfig,
  type MediaStore,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import {
  artifactMediaKey,
  BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
  BOOK_RENDER_CACHE_PREFIX,
  cachedArtifactIdsForHash,
} from './artifactCache.js';
import {
  BOOK_MEDIA_BYTES_CACHE_MAX_BYTES,
  hasMutableArchiveMediaPaths,
  isContentAddressedMediaPath,
  probeArchiveMediaBytes,
  readCachedArchiveMediaBytes,
} from './mediaHydration.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import { BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE, BOOK_PUBLISHING_MEMBER_STATUS_ROUTE } from './types.js';

const SESSION_SECRET = 'test-media-bytes-cache-secret-32-chars!!';
const ORIGIN = 'https://archive.example';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Alder Chronicle',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_MEDIA_CACHE_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Branch', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

function makeContentAddressedKey(index: number, ext = 'jpg'): string {
  const hex = index.toString(16).padStart(64, '0');
  return `media/${hex}.${ext}`;
}

async function seedAdminSession(ports: ReturnType<typeof createInMemoryServerPorts>): Promise<string> {
  await ports.repository.upsertUser({
    email: 'admin@archive.example',
    display_name: 'Admin',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-12-01T10:00:00.000Z',
    last_login_at: '2026-12-01T10:00:00.000Z',
  });
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function createCountingMediaStore(
  baseStore: MediaStore,
  sizeOverride?: (key: string) => number | undefined
): {
  readonly store: MediaStore;
  readonly headCalls: string[];
  readonly getCalls: string[];
  readonly putCalls: string[];
  resetCounts: () => void;
} {
  const headCalls: string[] = [];
  const getCalls: string[] = [];
  const putCalls: string[] = [];
  const origHead = baseStore.head.bind(baseStore);
  const origGet = baseStore.get.bind(baseStore);
  const origPut = baseStore.put.bind(baseStore);
  const origDelete = baseStore.delete?.bind(baseStore);

  const store: MediaStore = {
    async head(key: string) {
      headCalls.push(key);
      const override = sizeOverride?.(key);
      if (override !== undefined) {
        return { exists: true, sizeBytes: override, contentType: 'image/jpeg' };
      }
      return origHead(key);
    },
    async get(key, options) {
      getCalls.push(key);
      return origGet(key, options);
    },
    async put(params) {
      putCalls.push(params.key);
      return origPut(params);
    },
    ...(origDelete ? { delete: origDelete } : {}),
  };

  return {
    store,
    headCalls,
    getCalls,
    putCalls,
    resetCounts() {
      headCalls.length = 0;
      getCalls.length = 0;
      putCalls.length = 0;
    },
  };
}

function isArchiveMediaKey(key: string): boolean {
  return (
    key.startsWith('media/') || key.startsWith('sources/') || !key.startsWith('plugins/book-publishing/')
  );
}

function createStubPdfRenderer() {
  return {
    adapterKind: 'deterministic-fallback',
    async renderInterior() {
      return new TextEncoder().encode('%PDF-1.4\n%interior\n%%EOF\n');
    },
    async renderCover() {
      return new TextEncoder().encode('%PDF-1.4\n%cover\n%%EOF\n');
    },
  };
}

describe('book publishing media byte map cache and render-cache-first compile', () => {
  it('cuts 200-image archive HEAD subrequests from 200 to 0 on warm status and compile, and probes only 1-2 paths on incremental upload', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const ops: AtomicMutationOp[] = [
      {
        entity_type: 'person',
        entity_id: 'p-ancestor-1',
        slug: 'sidney-jones',
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed Sidney Jones',
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: 'p-ancestor-1',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: `/${makeContentAddressedKey(1)}`,
        }),
      },
    ];

    for (let i = 1; i <= 200; i += 1) {
      const key = makeContentAddressedKey(i);
      ops.push({
        entity_type: 'media',
        entity_id: `m-img-${i}`,
        slug: `m-img-${i}`,
        action: 'create',
        expected_parent_revision_id: null,
        summary: `Seed image ${i}`,
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: `m-img-${i}`,
          kind: 'family_photo',
          person_id: 'p-ancestor-1',
          file: `/${key}`,
          caption: `Archival plate ${i}`,
        }),
      });
    }

    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: ops,
    });

    const counting = createCountingMediaStore(basePorts.mediaStore, (key) => {
      if (key.startsWith('media/')) {
        return 80_000;
      }
      return undefined;
    });

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'cache-200-images-signing-secret-32-chars!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: counting.store, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // 1. Cold GET /member/status probes all 200 images once and caches the byte map
    const coldStatusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(coldStatusRes.status).toBe(200);
    const coldStatusJson = (await coldStatusRes.json()) as Record<string, unknown>;
    const coldArchiveHeads = counting.headCalls.filter(isArchiveMediaKey);
    expect(coldArchiveHeads.length).toBe(200);

    // 2. Warm GET /member/status issues 0 archive media HEAD calls and 1 R2 GET for the cached byte map
    counting.resetCounts();
    const warmStatusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(warmStatusRes.status).toBe(200);
    const warmStatusJson = (await warmStatusRes.json()) as Record<string, unknown>;
    expect(warmStatusJson).toEqual(coldStatusJson);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);
    const mediaBytesCacheGets = counting.getCalls.filter((k) =>
      k.startsWith(`${BOOK_RENDER_CACHE_PREFIX}media-bytes-`)
    );
    expect(mediaBytesCacheGets.length).toBe(1);

    // 3. First POST /member/compile renders and caches the PDF (using warm media-bytes cache -> 0 archive HEADs)
    counting.resetCounts();
    const coldCompileRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(coldCompileRes.status).toBe(200);
    const coldCompileJson = (await coldCompileRes.json()) as {
      cached: boolean;
      content_hash: string;
      artifacts: { interior_pdf_url: string; cover_pdf_url: string };
    };
    expect(coldCompileJson.cached).toBe(false);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);

    // 4. Warm POST /member/compile returns cached: true with 0 archive HEADs and O(1) R2 subrequests
    counting.resetCounts();
    const warmCompileRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(warmCompileRes.status).toBe(200);
    const warmCompileJson = (await warmCompileRes.json()) as {
      cached: boolean;
      content_hash: string;
      artifacts: { interior_pdf_url: string; cover_pdf_url: string };
    };
    expect(warmCompileJson.cached).toBe(true);
    expect(warmCompileJson.content_hash).toBe(coldCompileJson.content_hash);
    expect(warmCompileJson.artifacts.interior_pdf_url).toBeTruthy();
    expect(warmCompileJson.artifacts.cover_pdf_url).toBeTruthy();
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);
    // O(1) total R2 subrequests: 1 media-bytes GET + 1 render manifest GET + 2 PDF artifact HEADs
    expect(counting.getCalls.length + counting.headCalls.length).toBeLessThanOrEqual(6);

    // 5. Adding 1 new content-addressed media item probes only that 1 item (not all 201)
    const newKey = makeContentAddressedKey(201);
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T01:00:00.000Z',
      operations: [
        {
          entity_type: 'media',
          entity_id: 'm-img-201',
          slug: 'm-img-201',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add image 201',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-img-201',
            kind: 'family_photo',
            person_id: 'p-ancestor-1',
            file: `/${newKey}`,
            caption: 'Archival plate 201',
          }),
        },
      ],
    });

    counting.resetCounts();
    const incrementalStatusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(incrementalStatusRes.status).toBe(200);
    const incrementalArchiveHeads = counting.headCalls.filter(isArchiveMediaKey);
    expect(incrementalArchiveHeads).toEqual([newKey]);

    // 6. Adding 1 unprefixed media path probes at most 2 candidate keys
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T02:00:00.000Z',
      operations: [
        {
          entity_type: 'media',
          entity_id: 'm-img-legacy',
          slug: 'm-img-legacy',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add unprefixed photo',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-img-legacy',
            kind: 'family_photo',
            person_id: 'p-ancestor-1',
            file: 'legacy-scan.jpg',
            caption: 'Legacy scan',
          }),
        },
      ],
    });

    counting.resetCounts();
    const unprefixedStatusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(unprefixedStatusRes.status).toBe(200);
    const unprefixedHeads = counting.headCalls.filter(isArchiveMediaKey);
    expect(unprefixedHeads.length).toBeGreaterThanOrEqual(1);
    expect(unprefixedHeads.length).toBeLessThanOrEqual(2);
  });

  it('re-probes mutable non-content-addressed paths on fingerprint miss while reusing content-addressed paths', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const contentAddressedKey = makeContentAddressedKey(42);
    let legacySize = 100_000;

    const counting = createCountingMediaStore(basePorts.mediaStore, (key) => {
      if (key === contentAddressedKey) return 250_000;
      if (key === 'media/legacy-portrait.jpg') return legacySize;
      if (key === makeContentAddressedKey(43)) return 300_000;
      return undefined;
    });
    const ports = { ...basePorts, mediaStore: counting.store };

    expect(isContentAddressedMediaPath(`/${contentAddressedKey}`, ORIGIN)).toBe(true);
    expect(isContentAddressedMediaPath('/media/legacy-portrait.jpg', ORIGIN)).toBe(false);
    expect(isContentAddressedMediaPath('legacy-portrait.jpg', ORIGIN)).toBe(false);

    const bundle1 = {
      people: [
        {
          id: 'p-1',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          is_living: false,
          portrait_url: '/media/legacy-portrait.jpg',
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [{ id: 'm-1', file: `/${contentAddressedKey}` }],
      narratives: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    const first = await probeArchiveMediaBytes({ bundle: bundle1, ports, origin: ORIGIN });
    expect(first).toEqual({
      '/media/legacy-portrait.jpg': 100_000,
      [`/${contentAddressedKey}`]: 250_000,
    });

    // Replace legacy file size WITHOUT changing the fingerprint (same bundle1) -> must still re-probe mutable path
    legacySize = 777_000;
    counting.resetCounts();
    expect(await readCachedArchiveMediaBytes({ bundle: bundle1, ports, origin: ORIGIN })).toBeNull();
    expect(counting.headCalls).toEqual([]);

    const sameFpProbe = await probeArchiveMediaBytes({ bundle: bundle1, ports, origin: ORIGIN });
    expect(sameFpProbe).toEqual({
      '/media/legacy-portrait.jpg': 777_000,
      [`/${contentAddressedKey}`]: 250_000,
    });
    expect(counting.headCalls).toEqual(['media/legacy-portrait.jpg']);
    expect(counting.putCalls).toEqual([]);

    // Replace legacy file size and change fingerprint by adding a new media item
    legacySize = 999_000;
    const newCaKey = makeContentAddressedKey(43);
    const bundle2 = {
      ...bundle1,
      media: [...(bundle1.media ?? []), { id: 'm-2', file: `/${newCaKey}` }],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    counting.resetCounts();
    const second = await probeArchiveMediaBytes({ bundle: bundle2, ports, origin: ORIGIN });
    expect(second).toEqual({
      '/media/legacy-portrait.jpg': 999_000,
      [`/${contentAddressedKey}`]: 250_000,
      [`/${newCaKey}`]: 300_000,
    });
    // Content-addressed key 42 was reused (NOT re-probed); legacy key and new key 43 WERE probed
    expect(counting.headCalls).not.toContain(contentAddressedKey);
    expect(counting.headCalls).toContain('media/legacy-portrait.jpg');
    expect(counting.headCalls).toContain(newCaKey);
    // Persisted cache only writes to BOOK_MEDIA_BYTES_CACHE_LATEST_KEY and omits mutable paths
    expect(counting.putCalls).toEqual([BOOK_MEDIA_BYTES_CACHE_LATEST_KEY]);
    const persistedObj = await basePorts.mediaStore.get(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY);
    expect(persistedObj).not.toBeNull();
    const persistedJson = (await new Response(persistedObj?.body).json()) as {
      bytesByFile: Record<string, number>;
    };
    expect(Object.hasOwn(persistedJson.bytesByFile, '/media/legacy-portrait.jpg')).toBe(false);
    expect(persistedJson.bytesByFile[`/${contentAddressedKey}`]).toBe(250_000);
    expect(persistedJson.bytesByFile[`/${newCaKey}`]).toBe(300_000);
  });

  it('short-circuits cached single-volume and volume-specific PDF manifests before uncached probing when media-bytes cache is missing', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const imgKey = makeContentAddressedKey(7);
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-sv-1',
          slug: 'zhang-wei',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Zhang Wei',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-sv-1',
            slug: 'zhang-wei',
            full_name: 'Zhang Wei',
            given_name: 'Zhang',
            surname: 'Wei',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1860',
            death_edtf: '1935',
            portrait_url: `/${imgKey}`,
          }),
        },
      ],
    });

    // Track keys written so we can evict only the media-bytes cache objects
    const writtenKeys = new Set<string>();
    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key === imgKey ? 120_000 : undefined
    );
    const origPut = counting.store.put.bind(counting.store);
    const trackedStore: MediaStore = {
      ...counting.store,
      async put(params) {
        writtenKeys.add(params.key);
        return origPut(params);
      },
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'short-circuit-render-cache-secret-32!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: trackedStore, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // Compile single-volume PDF once
    const firstCompile = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(firstCompile.status).toBe(200);
    const firstJson = (await firstCompile.json()) as { cached: boolean; content_hash: string };
    expect(firstJson.cached).toBe(false);

    // Evict all media-bytes cache entries while keeping render manifest & PDFs intact
    for (const key of writtenKeys) {
      if (key.startsWith(`${BOOK_RENDER_CACHE_PREFIX}media-bytes-`)) {
        await basePorts.mediaStore.delete?.(key);
      }
    }

    // Re-request compile: should short-circuit to cached single-volume manifest with 0 archive media HEAD calls
    counting.resetCounts();
    const secondCompile = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(secondCompile.status).toBe(200);
    const secondJson = (await secondCompile.json()) as { cached: boolean; content_hash: string };
    expect(secondJson.cached).toBe(true);
    expect(secondJson.content_hash).toBe(firstJson.content_hash);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);

    // Out-of-range volumeNumber must still return 422 INVALID_VOLUME_NUMBER even when media-bytes cache is cold
    const badVolRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf', volumeNumber: 3 }),
      })
    );
    expect(badVolRes.status).toBe(422);
    const badVolBody = (await badVolRes.json()) as { error?: { code?: string }; code?: string };
    expect(badVolBody.error?.code ?? badVolBody.code).toBe('INVALID_VOLUME_NUMBER');
  });

  it('short-circuits cached volume-specific PDF manifests before uncached probing on multi-volume archives', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const ops: AtomicMutationOp[] = [];
    for (let i = 1; i <= 80; i += 1) {
      const pid = `p-mv-cache-${i}`;
      const portraitKey = i <= 20 ? makeContentAddressedKey(1000 + i) : null;
      ops.push(
        {
          entity_type: 'person',
          entity_id: pid,
          slug: `mv-cache-person-${i}`,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed person ${i}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: pid,
            slug: `mv-cache-person-${i}`,
            full_name: `Sidney Jones ${i}`,
            given_name: `Sidney ${i}`,
            surname: 'Jones',
            alt_names: [],
            sex: i % 2 === 0 ? 'F' : 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: `${1750 + i * 2}`,
            death_edtf: `${1815 + i * 2}`,
            portrait_url: portraitKey ? `/${portraitKey}` : null,
          }),
        },
        {
          entity_type: 'narrative',
          entity_id: `nar-mv-cache-${i}`,
          slug: `nar-mv-cache-${i}`,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed biography ${i}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: `nar-mv-cache-${i}`,
            slug: `nar-mv-cache-${i}`,
            kind: 'biography',
            subject_person_id: pid,
            title: `Biography of Sidney Jones ${i}`,
            summary: `Biography ${i}`,
            body_md: `Documented Riverbend Township biography for Sidney Jones ${i}. `.repeat(155),
            person_ids: [pid],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          }),
        }
      );
    }

    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: ops,
    });

    const writtenKeys = new Set<string>();
    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key.startsWith('media/') ? 60_000 : undefined
    );
    const origPut = counting.store.put.bind(counting.store);
    const trackedStore: MediaStore = {
      ...counting.store,
      async put(params) {
        writtenKeys.add(params.key);
        return origPut(params);
      },
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'multivol-short-circuit-secret-32-chars!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: trackedStore, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // Compile Volume 1 once
    const firstVol = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 1 }),
      })
    );
    expect(firstVol.status).toBe(200);
    const firstVolJson = (await firstVol.json()) as {
      cached: boolean;
      volume_number: number | null;
      total_volumes: number;
      content_hash: string;
    };
    expect(firstVolJson.cached).toBe(false);
    expect(firstVolJson.total_volumes).toBeGreaterThanOrEqual(2);
    expect(firstVolJson.volume_number).toBe(1);

    // Warm Volume 1 with media-bytes cache intact -> 0 archive media HEAD calls
    counting.resetCounts();
    const warmVol = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 1 }),
      })
    );
    expect(warmVol.status).toBe(200);
    const warmVolJson = (await warmVol.json()) as { cached: boolean; content_hash: string };
    expect(warmVolJson.cached).toBe(true);
    expect(warmVolJson.content_hash).toBe(firstVolJson.content_hash);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);

    // Evict all media-bytes cache objects while keeping the volume render manifest intact
    for (const key of writtenKeys) {
      if (key.startsWith(`${BOOK_RENDER_CACHE_PREFIX}media-bytes-`)) {
        await basePorts.mediaStore.delete?.(key);
      }
    }

    // Re-request Volume 1: short-circuits to cached volume manifest with 0 archive media HEAD calls
    counting.resetCounts();
    const secondVol = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 1 }),
      })
    );
    expect(secondVol.status).toBe(200);
    const secondVolJson = (await secondVol.json()) as {
      cached: boolean;
      volume_number: number | null;
      total_volumes: number;
      content_hash: string;
    };
    expect(secondVolJson.cached).toBe(true);
    expect(secondVolJson.volume_number).toBe(1);
    expect(secondVolJson.total_volumes).toBe(firstVolJson.total_volumes);
    expect(secondVolJson.content_hash).toBe(firstVolJson.content_hash);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);
  }, 45_000);

  it('recovers gracefully from corrupt cache objects, throwing get/put, and missing get/put methods', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const imgKey = makeContentAddressedKey(99);
    const bundle = {
      people: [
        {
          id: 'p-1',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          is_living: false,
          portrait_url: `/${imgKey}`,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    const emptyBundle = {
      ...bundle,
      people: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key === imgKey ? 54_321 : undefined
    );
    const ports = { ...basePorts, mediaStore: counting.store };

    // 1. Empty archive returns {} with 0 R2 calls
    expect(await readCachedArchiveMediaBytes({ bundle: emptyBundle, ports, origin: ORIGIN })).toEqual({});
    expect(await probeArchiveMediaBytes({ bundle: emptyBundle, ports, origin: ORIGIN })).toEqual({});
    expect(counting.getCalls).toEqual([]);
    expect(counting.headCalls).toEqual([]);

    // 2. Seed valid cache first and verify only BOOK_MEDIA_BYTES_CACHE_LATEST_KEY is written (no per-fingerprint keys)
    const initial = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(initial).toEqual({ [`/${imgKey}`]: 54_321 });
    expect(counting.putCalls).toEqual([BOOK_MEDIA_BYTES_CACHE_LATEST_KEY]);
    const seededObj = await basePorts.mediaStore.get(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY);
    expect(seededObj).not.toBeNull();
    const seededJson = (await new Response(seededObj?.body).json()) as { fingerprint: string };
    const validFp = seededJson.fingerprint;
    expect(validFp.length).toBeGreaterThan(0);

    // 3. Corrupt the latest cache with invalid JSON -> live probe recovers & repopulates
    await basePorts.mediaStore.put({
      key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
      body: new TextEncoder().encode('{not-valid-json').buffer,
      contentType: 'application/json',
    });

    counting.resetCounts();
    const recovered = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(recovered).toEqual({ [`/${imgKey}`]: 54_321 });
    expect(counting.headCalls).toEqual([imgKey]);
    expect(counting.putCalls).toEqual([BOOK_MEDIA_BYTES_CACHE_LATEST_KEY]);

    // Also recover when cached byte map contains negative values
    await basePorts.mediaStore.put({
      key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
      body: new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          schema: 'kinloom-book-media-bytes-v1',
          fingerprint: validFp,
          origin: ORIGIN,
          bytesByFile: { [`/${imgKey}`]: -5 },
        })
      ).buffer,
      contentType: 'application/json',
    });
    counting.resetCounts();
    expect(await readCachedArchiveMediaBytes({ bundle, ports, origin: ORIGIN })).toBeNull();
    expect(await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN })).toEqual({
      [`/${imgKey}`]: 54_321,
    });
    expect(counting.headCalls).toEqual([imgKey]);

    // After repopulation, a warm call uses 0 HEAD calls and 0 PUT calls
    counting.resetCounts();
    const warmAfterRecovery = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(warmAfterRecovery).toEqual({ [`/${imgKey}`]: 54_321 });
    expect(counting.headCalls).toEqual([]);
    expect(counting.putCalls).toEqual([]);

    // 4. Throwing get and put fall back cleanly to live probing
    const throwingPorts = {
      ...basePorts,
      mediaStore: {
        async head(key: string) {
          return key === imgKey
            ? { exists: true, sizeBytes: 54_321, contentType: 'image/jpeg' }
            : { exists: false };
        },
        async get() {
          throw new Error('Simulated R2 GET outage');
        },
        async put() {
          throw new Error('Simulated R2 PUT outage');
        },
      },
    };
    expect(await readCachedArchiveMediaBytes({ bundle, ports: throwingPorts, origin: ORIGIN })).toBeNull();
    expect(await probeArchiveMediaBytes({ bundle, ports: throwingPorts, origin: ORIGIN })).toEqual({
      [`/${imgKey}`]: 54_321,
    });

    // 5. Missing get and put methods fall back cleanly to live probing
    const headOnlyPorts = {
      ...basePorts,
      mediaStore: {
        async head(key: string) {
          return key === imgKey
            ? { exists: true, sizeBytes: 54_321, contentType: 'image/jpeg' }
            : { exists: false };
        },
      } as unknown as MediaStore,
    };
    expect(await readCachedArchiveMediaBytes({ bundle, ports: headOnlyPorts, origin: ORIGIN })).toBeNull();
    expect(await probeArchiveMediaBytes({ bundle, ports: headOnlyPorts, origin: ORIGIN })).toEqual({
      [`/${imgKey}`]: 54_321,
    });

    // 6. Missing head method returns {} immediately
    const noHeadPorts = {
      ...basePorts,
      mediaStore: {} as unknown as MediaStore,
    };
    expect(await probeArchiveMediaBytes({ bundle, ports: noHeadPorts, origin: ORIGIN })).toEqual({});

    // 7. Rejects array JSON, wrong version/origin, mismatched fingerprint, non-object bytesByFile, and skips forbidden keys
    for (const badPayload of [
      JSON.stringify(['not-an-object']),
      JSON.stringify({
        version: 2,
        schema: 'kinloom-book-media-bytes-v1',
        fingerprint: validFp,
        origin: ORIGIN,
        bytesByFile: {},
      }),
      JSON.stringify({
        version: 1,
        schema: 'kinloom-book-media-bytes-v1',
        fingerprint: 'wrong-fp',
        origin: ORIGIN,
        bytesByFile: {},
      }),
      JSON.stringify({
        version: 1,
        schema: 'kinloom-book-media-bytes-v1',
        fingerprint: validFp,
        origin: ORIGIN,
        bytesByFile: [],
      }),
      JSON.stringify({
        version: 1,
        schema: 'kinloom-book-media-bytes-v1',
        fingerprint: validFp,
        origin: ORIGIN,
        bytesByFile: {},
      }),
    ]) {
      await basePorts.mediaStore.put({
        key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
        body: new TextEncoder().encode(badPayload).buffer,
        contentType: 'application/json',
      });
      expect(await readCachedArchiveMediaBytes({ bundle, ports, origin: ORIGIN })).toBeNull();
    }

    await basePorts.mediaStore.put({
      key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
      body: new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          schema: 'kinloom-book-media-bytes-v1',
          fingerprint: validFp,
          origin: ORIGIN,
          bytesByFile: { [`/${imgKey}`]: 54_321, constructor: 1 },
        })
      ).buffer,
      contentType: 'application/json',
    });
    const sanitized = await readCachedArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(sanitized).toEqual({ [`/${imgKey}`]: 54_321 });
    expect(Object.hasOwn(sanitized ?? {}, 'constructor')).toBe(false);
  });

  it('excludes living-person media from R2 cache and shares exact fingerprint between member/status and member/compile', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const deceasedKey = makeContentAddressedKey(501);
    const livingPortraitKey = makeContentAddressedKey(502);
    const livingMediaKey = makeContentAddressedKey(503);
    const livingEventMediaKey = makeContentAddressedKey(504);
    const cutoffLivingMediaKey = makeContentAddressedKey(505);

    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-deceased-1',
          slug: 'sidney-jones',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased Sidney Jones',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-deceased-1',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1860',
            death_edtf: '1930',
            portrait_url: `/${deceasedKey}`,
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'p-living-1',
          slug: 'alex-garcia',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living Alex Garcia',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-living-1',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'X',
            is_living: true,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1992',
            portrait_url: `/${livingPortraitKey}`,
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'p-cutoff-living-1',
          slug: 'zhang-wei',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed cutoff-living Zhang Wei',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-cutoff-living-1',
            slug: 'zhang-wei',
            full_name: 'Zhang Wei',
            given_name: 'Zhang',
            surname: 'Wei',
            alt_names: [],
            sex: 'F',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1990',
          }),
        },
        {
          entity_type: 'event',
          entity_id: 'ev-living-1',
          slug: 'ev-living-1',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living event',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'ev-living-1',
            title: 'Birth of Alex Garcia',
            scope: 'family',
            event_kind: 'point_event',
            edtf_date: '1992',
            participants: [{ person_id: 'p-living-1', role: 'principal' }],
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-deceased',
          slug: 'm-deceased',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-deceased',
            kind: 'family_photo',
            person_id: 'p-deceased-1',
            file: `/${deceasedKey}`,
            caption: 'Sidney Jones archival photo',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-living',
          slug: 'm-living',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-living',
            kind: 'family_photo',
            person_id: 'p-living-1',
            file: `/${livingMediaKey}`,
            caption: 'Alex Garcia photo',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-living-event',
          slug: 'm-living-event',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living event media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-living-event',
            kind: 'family_photo',
            event_id: 'ev-living-1',
            file: `/${livingEventMediaKey}`,
            caption: 'Living event photo',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-cutoff-living',
          slug: 'm-cutoff-living',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed cutoff-living media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-cutoff-living',
            kind: 'family_photo',
            person_id: 'p-cutoff-living-1',
            file: `/${cutoffLivingMediaKey}`,
            caption: 'Zhang Wei photo',
          }),
        },
      ],
    });

    const counting = createCountingMediaStore(basePorts.mediaStore, (key) => {
      if (key.startsWith('media/')) return 42_000;
      return undefined;
    });

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'living-privacy-cache-signing-secret-32-chars!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: counting.store, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // 1. Cold GET /member/status probes ONLY deceased media and writes ONLY deceased paths to R2 cache
    const statusRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([deceasedKey]);
    const cacheAfterStatus = await basePorts.mediaStore.get(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY);
    expect(cacheAfterStatus).not.toBeNull();
    const cacheTextAfterStatus = await new Response(cacheAfterStatus?.body).text();
    expect(cacheTextAfterStatus).toContain(deceasedKey);
    expect(cacheTextAfterStatus).not.toContain(livingPortraitKey);
    expect(cacheTextAfterStatus).not.toContain(livingMediaKey);
    expect(cacheTextAfterStatus).not.toContain(livingEventMediaKey);
    expect(cacheTextAfterStatus).not.toContain(cutoffLivingMediaKey);

    // 2. POST /member/compile uses the EXACT SAME public-redacted fingerprint -> 0 archive HEADs, 0 cache PUTs
    counting.resetCounts();
    const compileRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(compileRes.status).toBe(200);
    expect(counting.headCalls.filter(isArchiveMediaKey)).toEqual([]);
    expect(counting.putCalls).not.toContain(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY);

    // 3. Direct defense-in-depth check on probeArchiveMediaBytes with raw unredacted bundle
    const rawBundle = {
      people: [
        { id: 'p-d', is_living: false, portrait_url: `/${deceasedKey}` },
        { id: 'p-l', is_living: true, portrait_url: `/${livingPortraitKey}` },
      ],
      events: [{ id: 'ev-l', participants: [{ person_id: 'p-l', role: 'principal' }] }],
      places: [],
      sources: [],
      kinship: [],
      media: [
        { id: 'm-1', person_id: 'p-l', file: `/${livingMediaKey}` },
        { id: 'm-2', event_id: 'ev-l', file: `/${livingEventMediaKey}` },
      ],
      narratives: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    await basePorts.mediaStore.delete?.(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY);
    counting.resetCounts();
    const directRes = await probeArchiveMediaBytes({
      bundle: rawBundle,
      ports: { ...basePorts, mediaStore: counting.store },
      origin: ORIGIN,
    });
    expect(directRes).toEqual({ [`/${deceasedKey}`]: 42_000 });
    expect(counting.headCalls).toEqual([deceasedKey]);
  });

  it('skips persisting incomplete probe runs on transient R2 HEAD errors or missing objects', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const key1 = makeContentAddressedKey(601);
    const key2 = makeContentAddressedKey(602);
    const bundle = {
      people: [
        { id: 'p-1', is_living: false, portrait_url: `/${key1}` },
        { id: 'p-2', is_living: false, portrait_url: `/${key2}` },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    let mode: 'throw' | 'missing' | 'ok' = 'throw';
    const putCalls: string[] = [];
    const headCalls: string[] = [];
    const customStore: MediaStore = {
      async head(key) {
        headCalls.push(key);
        if (key === key1) {
          return { exists: true, sizeBytes: 11_111, contentType: 'image/jpeg' };
        }
        if (key === key2) {
          if (mode === 'throw') {
            throw new Error('Transient R2 HEAD failure');
          }
          if (mode === 'missing') {
            return { exists: false };
          }
          return { exists: true, sizeBytes: 22_222, contentType: 'image/jpeg' };
        }
        return { exists: false };
      },
      async get(key, options) {
        return basePorts.mediaStore.get(key, options);
      },
      async put(params) {
        putCalls.push(params.key);
        return basePorts.mediaStore.put(params);
      },
    };
    const ports = { ...basePorts, mediaStore: customStore };

    // 1. Transient HEAD throw -> partial result returned, cache NOT written
    const partialOnThrow = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(partialOnThrow).toEqual({ [`/${key1}`]: 11_111 });
    expect(putCalls).toEqual([]);
    expect(await basePorts.mediaStore.get(BOOK_MEDIA_BYTES_CACHE_LATEST_KEY)).toBeNull();

    // 2. Missing object -> partial result returned, cache STILL NOT written
    mode = 'missing';
    const partialOnMissing = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(partialOnMissing).toEqual({ [`/${key1}`]: 11_111 });
    expect(putCalls).toEqual([]);

    // 3. Recovery -> complete probe persists cache once
    mode = 'ok';
    headCalls.length = 0;
    const complete = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(complete).toEqual({ [`/${key1}`]: 11_111, [`/${key2}`]: 22_222 });
    expect(putCalls).toEqual([BOOK_MEDIA_BYTES_CACHE_LATEST_KEY]);

    // 4. Warm call after recovery -> 0 HEAD calls, 0 PUT calls
    headCalls.length = 0;
    putCalls.length = 0;
    const warm = await probeArchiveMediaBytes({ bundle, ports, origin: ORIGIN });
    expect(warm).toEqual({ [`/${key1}`]: 11_111, [`/${key2}`]: 22_222 });
    expect(headCalls).toEqual([]);
    expect(putCalls).toEqual([]);
  });

  it('bounds cache JSON reads to BOOK_MEDIA_BYTES_CACHE_MAX_BYTES and keeps R2 cache keys bounded to 1 latest key', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const key1 = makeContentAddressedKey(701);
    const bundle = {
      people: [{ id: 'p-1', is_living: false, portrait_url: `/${key1}` }],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
    } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];

    // 1. Oversized cache object with declared sizeBytes > cap is cancelled without reading
    let cancelledOnSizeBytes = false;
    const oversizedMetaStore: MediaStore = {
      async head(key) {
        return key === key1
          ? { exists: true, sizeBytes: 33_333, contentType: 'image/jpeg' }
          : { exists: false };
      },
      async get() {
        return {
          key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
          sizeBytes: BOOK_MEDIA_BYTES_CACHE_MAX_BYTES + 1,
          contentType: 'application/json',
          body: new ReadableStream<Uint8Array>({
            cancel() {
              cancelledOnSizeBytes = true;
            },
          }),
        };
      },
      async put() {},
    };
    expect(
      await readCachedArchiveMediaBytes({
        bundle,
        ports: { ...basePorts, mediaStore: oversizedMetaStore },
        origin: ORIGIN,
      })
    ).toBeNull();
    expect(cancelledOnSizeBytes).toBe(true);

    // 2. Oversized stream without sizeBytes metadata is capped by readStreamUpToLimit and cancelled
    let cancelledOnStream = false;
    const chunkSize = 512 * 1024;
    let chunksSent = 0;
    const oversizedStreamStore: MediaStore = {
      async head(key) {
        return key === key1
          ? { exists: true, sizeBytes: 33_333, contentType: 'image/jpeg' }
          : { exists: false };
      },
      async get() {
        return {
          key: BOOK_MEDIA_BYTES_CACHE_LATEST_KEY,
          sizeBytes: 1024,
          contentType: 'application/json',
          body: new ReadableStream<Uint8Array>({
            pull(controller) {
              if (chunksSent < 10) {
                chunksSent += 1;
                controller.enqueue(new Uint8Array(chunkSize).fill(0x20));
              } else {
                controller.close();
              }
            },
            cancel() {
              cancelledOnStream = true;
            },
          }),
        };
      },
      async put() {},
    };
    expect(
      await readCachedArchiveMediaBytes({
        bundle,
        ports: { ...basePorts, mediaStore: oversizedStreamStore },
        origin: ORIGIN,
      })
    ).toBeNull();
    expect(cancelledOnStream).toBe(true);

    // 3. Repeated archive mutations only ever write to the single BOOK_MEDIA_BYTES_CACHE_LATEST_KEY (O(1) R2 keys)
    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key.startsWith('media/') ? 10_000 : undefined
    );
    const ports = { ...basePorts, mediaStore: counting.store };
    for (let n = 1; n <= 5; n += 1) {
      const mutBundle = {
        ...bundle,
        media: Array.from({ length: n }, (_, idx) => ({
          id: `m-${idx}`,
          file: `/${makeContentAddressedKey(710 + idx)}`,
        })),
      } as unknown as Parameters<typeof probeArchiveMediaBytes>[0]['bundle'];
      await probeArchiveMediaBytes({ bundle: mutBundle, ports, origin: ORIGIN });
    }
    const uniqueCacheKeysWritten = new Set(
      counting.putCalls.filter((k) => k.startsWith(BOOK_RENDER_CACHE_PREFIX))
    );
    expect([...uniqueCacheKeysWritten]).toEqual([BOOK_MEDIA_BYTES_CACHE_LATEST_KEY]);
  });

  it('re-renders instead of returning cached: true when an R2 PDF artifact is evicted while the render manifest remains', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const imgKey = makeContentAddressedKey(801);
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-evict-1',
          slug: 'zhang-wei',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Zhang Wei',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-evict-1',
            slug: 'zhang-wei',
            full_name: 'Zhang Wei',
            given_name: 'Zhang',
            surname: 'Wei',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1860',
            death_edtf: '1935',
            portrait_url: `/${imgKey}`,
          }),
        },
      ],
    });

    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key === imgKey ? 100_000 : undefined
    );
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'evicted-artifact-secret-32-characters!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: counting.store, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const firstRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as { cached: boolean; content_hash: string };
    expect(firstJson.cached).toBe(false);

    // Evict the interior PDF object from R2 while keeping the cached render manifest intact.
    const { interiorArtifactId } = cachedArtifactIdsForHash(firstJson.content_hash);
    await basePorts.mediaStore.delete?.(artifactMediaKey(interiorArtifactId));

    const secondRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as { cached: boolean; content_hash: string };
    expect(secondJson.cached).toBe(false);
    expect(secondJson.content_hash).toBe(firstJson.content_hash);

    // After re-render restores the PDF artifact, a subsequent call hits cache cleanly.
    const thirdRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(thirdRes.status).toBe(200);
    const thirdJson = (await thirdRes.json()) as { cached: boolean };
    expect(thirdJson.cached).toBe(true);
  });

  it('skips the unprobed render-cache shortcut when the archive has mutable non-content-addressed media paths', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminSession(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: ORIGIN,
    };

    const mutableKey = 'media/hero-mutable.jpg';
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-mut-1',
          slug: 'alex-garcia',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Alex Garcia',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-mut-1',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1870',
            death_edtf: '1945',
            portrait_url: `/${mutableKey}`,
          }),
        },
      ],
    });

    const mutableBundle = {
      people: [{ id: 'p-mut-1', is_living: false, portrait_url: `/${mutableKey}` }],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
    } as unknown as Parameters<typeof hasMutableArchiveMediaPaths>[0];
    expect(hasMutableArchiveMediaPaths(mutableBundle, ORIGIN)).toBe(true);

    let currentMutableBytes = 100_000;
    const counting = createCountingMediaStore(basePorts.mediaStore, (key) =>
      key === mutableKey ? currentMutableBytes : undefined
    );
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createStubPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'mutable-shortcut-guard-secret-32-chars!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: counting.store, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // First compile populates singleCached manifest.
    const firstRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(firstRes.status).toBe(200);

    // Overwrite mutable object size and compile again: must probe media/hero-mutable.jpg rather than short-circuiting.
    currentMutableBytes = 500_000;
    counting.resetCounts();
    const secondRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(secondRes.status).toBe(200);
    expect(counting.headCalls).toContain(mutableKey);
  });
});
