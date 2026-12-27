import zlib from 'node:zlib';
import {
  type AtomicMutationOp,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createSharpOgImageRasterizer } from '../../adapters/sharpOgRasterizer.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { sha256Hex } from '../../crypto.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { parseImageBytesDimensions } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import {
  buildFallbackEpubCoverPng,
  buildFallbackEpubCoverPngAsync,
  buildShelfCoverSvg,
  emitEpubFromBookIr,
  emitEpubFromBookIrAsync,
  mapWithConcurrency,
} from './epubFromIr.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import { BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE, BOOK_PUBLISHING_MEMBER_STATUS_ROUTE } from './types.js';
import { resolvePedigreeSvgTokens, resolveVolumeDisplayTitle } from './typstEmitter.js';

const SESSION_SECRET = 'test-epub-ir-session-secret-0123456789abcdef';

interface ParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly data: Uint8Array;
}

function readZipEntries(zipBytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, ParsedZipEntry>();
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) {
      break;
    }
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const rawPayload = zipBytes.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(rawPayload)) : rawPayload;
    entries.set(name, { name, method, data });
    offset = dataStart + compressedSize;
  }

  return entries;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function expectValidPng(bytes: Uint8Array, expectedWidth?: number, expectedHeight?: number): void {
  expect(bytes.byteLength).toBeGreaterThan(24);
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    expect(bytes[i]).toBe(PNG_MAGIC[i]);
  }
  const dims = parseImageBytesDimensions(bytes);
  expect(dims).not.toBeNull();
  if (expectedWidth !== undefined) {
    expect(dims?.width).toBe(expectedWidth);
  }
  if (expectedHeight !== undefined) {
    expect(dims?.height).toBe(expectedHeight);
  }
}

function makeSyntheticSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'The Alder Archival Chronicle',
      familyName: 'Alder Family',
      description: 'Documented lives and records of the synthetic Alder family.',
      gedcomSourceName: 'ALDER_SYNTH',
    },
    branches: [{ id: 'alder', label: 'Alder Line', color: '#1D2D44' }],
  });
}

function makeCreateOp(
  entityType: AtomicMutationOp['entity_type'],
  entityId: string,
  slug: string,
  payload: Record<string, unknown>
): AtomicMutationOp {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug,
    action: 'create',
    expected_parent_revision_id: null,
    summary: `Seed ${entityId}`,
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload(payload),
  };
}

async function seedSyntheticArchiveServer(options?: {
  readonly includeOgRasterizer?: boolean | undefined;
  readonly throwingOgRasterizer?: boolean | undefined;
  readonly oversizedPortrait?: boolean | undefined;
  readonly seedLegacyEpubManifest?: boolean | undefined;
}) {
  const siteConfig = makeSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig);

  const deceasedPortraitBytes = buildFallbackEpubCoverPng(120, 160);
  const proofPhotoBytes = buildFallbackEpubCoverPng(180, 120);
  const livingPortraitBytes = buildFallbackEpubCoverPng(100, 100);

  const putImage = async (key: string, bytes: Uint8Array): Promise<void> => {
    const sha = await sha256Hex(bytes);
    await ports.mediaStore.put({
      key,
      body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      contentType: 'image/png',
      sha256: sha,
    });
  };

  await putImage(
    'media/sidney-alder-portrait.png',
    options?.oversizedPortrait ? new Uint8Array(2 * 1024 * 1024 + 1024) : deceasedPortraitBytes
  );
  await putImage('media/alder-homestead.png', proofPhotoBytes);
  await putImage('media/living-alex-portrait.png', livingPortraitBytes);

  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Archive Steward',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-12-10T10:00:00.000Z',
    last_login_at: '2026-12-10T10:00:00.000Z',
  });

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Archive Steward', author_type: 'system_seed' },
    nowIso: '2026-12-10T12:00:00.000Z',
    operations: [
      makeCreateOp('place', 'pl-springfield', 'springfield-il', {
        id: 'pl-springfield',
        slug: 'springfield-il',
        name: 'Springfield',
        full_name: 'Springfield, Sangamon County, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.7817,
        lng: -89.6501,
      }),
      makeCreateOp('source', 'src-census-1900', 'census-1900-sangamon', {
        id: 'src-census-1900',
        citation: '1900 U.S. Federal Census, Sangamon County, Illinois, ED 102, sheet 4A.',
        source_type: 'census',
        repository: 'National Archives',
        has_primary_source: true,
      }),
      makeCreateOp('person', 'p-sidney', 'sidney-alder', {
        id: 'p-sidney',
        slug: 'sidney-alder',
        full_name: 'Sidney Alder',
        given_name: 'Sidney',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        branch: 'alder',
        birth_edtf: '1865-04-12',
        death_edtf: '1938-11-03',
        portrait_url: '/media/sidney-alder-portrait.png',
        has_primary_source: true,
      }),
      makeCreateOp('person', 'p-clara', 'clara-alder', {
        id: 'p-clara',
        slug: 'clara-alder',
        full_name: 'Clara Alder',
        given_name: 'Clara',
        surname: 'Alder',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        branch: 'alder',
        birth_edtf: '1892-07-19',
        death_edtf: '1968-02-14',
        portrait_url: null,
      }),
      makeCreateOp('person', 'p-living-alex', 'alex-alder', {
        id: 'p-living-alex',
        slug: 'alex-alder',
        full_name: 'Alex Alder',
        given_name: 'Alex',
        surname: 'Alder',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'direct',
        branch: 'alder',
        birth_edtf: '1994-05-01',
        portrait_url: '/media/living-alex-portrait.png',
      }),
      makeCreateOp('event', 'ev-homestead', 'ev-homestead', {
        id: 'ev-homestead',
        title: 'Alder Homestead on Maple Street',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'residence',
        edtf_date: '1900-06-01',
        place_id: 'pl-springfield',
        summary: 'Recorded at the Maple Street workshop in Springfield.',
        participants: [{ person_id: 'p-sidney', role: 'primary' }],
        sources: [{ source_id: 'src-census-1900', confidence: 'high' }],
        has_primary_source: true,
      }),
      makeCreateOp('media', 'med-homestead', 'med-homestead', {
        id: 'med-homestead',
        kind: 'family_photo',
        person_id: 'p-sidney',
        file: '/media/alder-homestead.png',
        caption: 'Maple Street timber-frame workshop, circa 1900',
        date_edtf: '1900',
        provenance: 'Alder Family Collection',
        mime_type: 'image/png',
        has_primary_source: true,
      }),
      makeCreateOp('media', 'med-living-only', 'med-living-only', {
        id: 'med-living-only',
        kind: 'family_photo',
        person_id: 'p-living-alex',
        file: '/media/living-alex-portrait.png',
        caption: 'Living person snapshot that must remain excluded',
        mime_type: 'image/png',
      }),
      makeCreateOp('narrative', 'nar-sidney', 'life-of-sidney-alder', {
        id: 'nar-sidney',
        slug: 'life-of-sidney-alder',
        subject_person_id: 'p-sidney',
        title: 'Life of Sidney Alder',
        body_md: 'Sidney Alder built furniture and documented civic life in Springfield for forty years.',
        person_ids: ['p-sidney'],
        place_ids: ['pl-springfield'],
        event_ids: ['ev-homestead'],
        source_ids: ['src-census-1900'],
      }),
    ],
  });

  if (options?.seedLegacyEpubManifest) {
    const legacyManifest = {
      version: 1,
      contentHash: 'legacy-hash-0001',
      compiledAt: '2026-01-01T00:00:00.000Z',
      renderer: 'kinloom-epub3',
      format: 'epub',
      spec: {
        title: '',
        subtitle: '',
        dedication: '',
        trimPreset: 'quarto-8.5x11',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        branchId: '',
        rootPersonId: '',
        proofMarks: false,
      },
      report: {
        title: 'Legacy',
        subtitle: '',
        familyName: 'Alder Family',
        edition: 'public',
        colophonNotice: '',
        generatedAt: '2026-01-01T00:00:00.000Z',
        scope: { branchId: null, rootPersonId: null },
        counts: {
          includedPeople: 2,
          excludedLivingPeople: 1,
          includedEvents: 1,
          includedPlaces: 1,
          includedSources: 1,
          includedMedia: 0,
          excludedLivingMedia: 1,
          includedNarratives: 1,
          rawContentPages: 4,
          paddingPages: 0,
          finalPageCount: 4,
        },
        spec: {
          trimPreset: 'quarto-8.5x11',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: 4,
        },
        interiorGeometry: {
          trimWidthIn: 8.5,
          trimHeightIn: 11,
          bleedIn: 0.125,
          insideGutterIn: 0.75,
          outsideMarginIn: 0.625,
          topMarginIn: 0.75,
          bottomMarginIn: 0.75,
          liveWidthIn: 7.125,
          liveHeightIn: 9.5,
        },
        coverDimensions: {
          totalWidthIn: 18,
          totalHeightIn: 12,
          totalWidthPt: 1296,
          totalHeightPt: 864,
          spineWidthIn: 0.5,
          wrapAllowanceIn: 0.75,
          allowSpineText: false,
          providerSku: '0850X1100FCSTDCW080CW444GXX',
        },
        chapters: [],
        imageAudits: [],
        warnings: [],
        privacy: {
          edition: 'public',
          livingPeopleExcluded: 1,
          livingMediaExcluded: 1,
          reviewFlagsDetected: 0,
          reviewFlagsAcknowledged: true,
        },
      },
      interiorArtifactId: '',
      coverArtifactId: '',
      interiorBytes: 0,
      coverBytes: 0,
      epubArtifactId: 'cache_legacy_epub',
      epubBytes: 1234,
    };
    const legacyEpubBytes = new TextEncoder().encode('legacy-epub-placeholder');
    await ports.mediaStore.put({
      key: 'plugins/book-publishing/cache_legacy_epub.epub',
      body: legacyEpubBytes.buffer.slice(0),
      contentType: 'application/epub+zip',
      sha256: await sha256Hex(legacyEpubBytes),
    });
    const manifestBytes = new TextEncoder().encode(JSON.stringify(legacyManifest));
    await ports.mediaStore.put({
      key: 'plugins/book-publishing/cache/member_epub.json',
      body: manifestBytes.buffer.slice(0),
      contentType: 'application/json',
      sha256: await sha256Hex(manifestBytes),
    });
  }

  const plugin = createBookPublishingServerPlugin({
    artifactSigningSecret: 'test-epub-ir-artifact-signing-secret',
  });
  const server = createKinloomServer({
    siteConfig,
    sessionSecret: SESSION_SECRET,
    ports: {
      ...ports,
      plugins: [plugin],
      ...(options?.includeOgRasterizer ? { ogImageRasterizer: createSharpOgImageRasterizer() } : {}),
      ...(options?.throwingOgRasterizer
        ? {
            ogImageRasterizer: {
              async rasterizeSvgToPng(): Promise<Uint8Array> {
                throw new Error('simulated rasterizer failure');
              },
            },
          }
        : {}),
    },
  });

  const sessionToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'admin',
    },
  });
  const cookie = `${getSessionCookieName(true)}=${sessionToken}`;
  return { server, ports, cookie, siteConfig };
}

describe('Book IR EPUB raster covers & on-demand member compilation', () => {
  it('generates valid 600x900 fallback PNG covers and packages raster covers with meta name="cover" and deflated async ZIP', async () => {
    const syncPng = buildFallbackEpubCoverPng(600, 900);
    expectValidPng(syncPng, 600, 900);

    const asyncPng = await buildFallbackEpubCoverPngAsync(600, 900);
    expectValidPng(asyncPng, 600, 900);
    expect(asyncPng.byteLength).toBeLessThan(syncPng.byteLength);

    const siteConfig = makeSyntheticSiteConfig();
    const { bundle } = compileArchive({
      people: [
        {
          id: 'p-1',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: '1865',
          death_edtf: '1938',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-10T00:00:00.000Z',
      referenceYear: 2026,
    });

    const ir = await compileBookIr({
      bundle,
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-10T00:00:00.000Z' },
    });

    const coverSvg = buildShelfCoverSvg(ir);
    expect(coverSvg).toContain('viewBox="0 0 1000 1600"');
    expect(coverSvg).toContain('ALDER FAMILY');

    const uncompressedEpub = emitEpubFromBookIr(ir, {
      coverImage: { bytes: asyncPng, mediaType: 'image/png' },
    });
    const compressedEpub = await emitEpubFromBookIrAsync(ir, {
      coverImage: { bytes: asyncPng, mediaType: 'image/png' },
    });

    expect(compressedEpub.bytes.byteLength).toBeLessThan(uncompressedEpub.bytes.byteLength);

    const entries = readZipEntries(compressedEpub.bytes);
    const mimetypeEntry = entries.get('mimetype');
    expect(mimetypeEntry?.method).toBe(0);
    expect(new TextDecoder().decode(mimetypeEntry?.data)).toBe('application/epub+zip');

    const opfEntry = entries.get('OEBPS/content.opf');
    expect(opfEntry?.method).toBe(8);
    const opfXml = new TextDecoder().decode(opfEntry?.data);
    expect(opfXml).toContain('<meta name="cover" content="cover-image"/>');
    expect(opfXml).toContain(
      '<item id="cover-image" href="media/cover.png" media-type="image/png" properties="cover-image"/>'
    );

    const coverXhtml = new TextDecoder().decode(entries.get('OEBPS/cover.xhtml')?.data);
    expect(coverXhtml).toContain('src="media/cover.png"');

    const coverPngEntry = entries.get('OEBPS/media/cover.png');
    expect(coverPngEntry).toBeDefined();
    expect(coverPngEntry?.method).toBe(0); // Already-compressed PNG stored without double-deflate
    if (coverPngEntry) {
      expectValidPng(coverPngEntry.data, 600, 900);
    }
  });

  it('embeds storage-backed deceased portraits, rasterizes 600x900 PNG cover, excludes living portraits, and streams preparing_media progress', async () => {
    const { server, ports, cookie } = await seedSyntheticArchiveServer({
      includeOgRasterizer: true,
    });
    const mediaGetSpy = vi.spyOn(ports.mediaStore, 'get');

    const res = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
          accept: 'application/x-ndjson',
        },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(res.status).toBe(200);
    const ndjsonLines = (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const progressStages = ndjsonLines
      .filter((e) => e['type'] === 'progress')
      .map((e) => e['stage'] as string);
    expect(progressStages).toContain('checking_cache');
    expect(progressStages).toContain('preparing_media');
    expect(progressStages).toContain('typesetting');
    expect(progressStages).toContain('saving');

    const resultEvent = ndjsonLines.find((e) => e['type'] === 'result') as
      | {
          readonly data: {
            readonly renderer: string;
            readonly artifacts: { readonly epub_url: string; readonly epub_bytes: number };
          };
        }
      | undefined;
    expect(resultEvent).toBeDefined();
    if (!resultEvent) return;
    expect(resultEvent.data.renderer).toBe('kinloom-epub3-ir-v2');

    // Privacy gate: living-person portrait key must NEVER be fetched from mediaStore.
    const fetchedKeys = mediaGetSpy.mock.calls.map((call) => call[0]);
    expect(fetchedKeys).toContain('media/sidney-alder-portrait.png');
    expect(fetchedKeys).toContain('media/alder-homestead.png');
    expect(fetchedKeys).not.toContain('media/living-alex-portrait.png');

    // Download the generated EPUB and inspect its contents.
    const dlRes = await server.fetch(
      new Request(new URL(resultEvent.data.artifacts.epub_url, 'https://archive.example').toString())
    );
    expect(dlRes.status).toBe(200);
    const epubBytes = new Uint8Array(await dlRes.arrayBuffer());
    const entries = readZipEntries(epubBytes);

    // 1. Raster 600x900 PNG shelf cover + <meta name="cover">
    const opfXml = new TextDecoder().decode(entries.get('OEBPS/content.opf')?.data);
    expect(opfXml).toContain('<meta name="cover" content="cover-image"/>');
    expect(opfXml).toContain(
      '<item id="cover-image" href="media/cover.png" media-type="image/png" properties="cover-image"/>'
    );
    const coverPng = entries.get('OEBPS/media/cover.png')?.data;
    expect(coverPng).toBeDefined();
    if (coverPng) {
      expectValidPng(coverPng, 600, 900);
    }

    // 2. Book IR structural parity: cover.xhtml, frontispiece, SVG plates, endnotes, index.xhtml
    expect(entries.has('OEBPS/cover.xhtml')).toBe(true);
    expect(entries.has('OEBPS/frontispiece.xhtml')).toBe(true);
    expect(entries.has('OEBPS/endnotes.xhtml')).toBe(true);
    expect(entries.has('OEBPS/index.xhtml')).toBe(true);
    const plateEntries = [...entries.keys()].filter(
      (k) => k.startsWith('OEBPS/plates/') && k.endsWith('.svg')
    );
    expect(plateEntries.length).toBeGreaterThan(0);

    // 3. Storage-backed deceased portraits embedded inside OEBPS/media/ and referenced in chapter XHTML
    const mediaEntries = [...entries.keys()].filter(
      (k) => k.startsWith('OEBPS/media/') && k !== 'OEBPS/media/cover.png'
    );
    expect(mediaEntries.some((k) => k.includes('sidney-alder-portrait'))).toBe(true);
    expect(mediaEntries.some((k) => k.includes('living-alex-portrait'))).toBe(false);

    const chapterXhtml = [...entries.entries()]
      .filter(([k]) => /^OEBPS\/ch-\d+\.xhtml$/.test(k))
      .map(([, v]) => new TextDecoder().decode(v.data))
      .join('\n');
    expect(chapterXhtml).toContain('sidney-alder-portrait');
    expect(chapterXhtml).toContain('epub:type="noteref"');
    expect(chapterXhtml).not.toContain('Alex Alder');
  });

  it('succeeds with a valid 600x900 PNG fallback cover when ogImageRasterizer is absent or throws', async () => {
    for (const cfg of [{ includeOgRasterizer: false }, { throwingOgRasterizer: true }]) {
      const { server, cookie } = await seedSyntheticArchiveServer(cfg);
      const res = await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: {
            cookie,
            origin: 'https://archive.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ format: 'epub' }),
        })
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        readonly renderer: string;
        readonly artifacts: { readonly epub_url: string };
      };
      expect(body.renderer).toBe('kinloom-epub3-ir-v2');

      const dlRes = await server.fetch(
        new Request(new URL(body.artifacts.epub_url, 'https://archive.example').toString())
      );
      const entries = readZipEntries(new Uint8Array(await dlRes.arrayBuffer()));
      const coverPng = entries.get('OEBPS/media/cover.png')?.data;
      expect(coverPng).toBeDefined();
      if (coverPng) {
        expectValidPng(coverPng, 600, 900);
      }
      const opfXml = new TextDecoder().decode(entries.get('OEBPS/content.opf')?.data);
      expect(opfXml).toContain('<meta name="cover" content="cover-image"/>');
      expect(opfXml).toContain('properties="cover-image"');
    }
  });

  it('invalidates legacy kinloom-epub3 cache manifests and enforces per-image byte caps during hydration', async () => {
    const { server, cookie } = await seedSyntheticArchiveServer({
      seedLegacyEpubManifest: true,
      oversizedPortrait: true,
    });

    // Status marks legacy kinloom-epub3 manifest as stale (up_to_date: false).
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      readonly cached_renders_by_format: Record<
        string,
        { readonly renderer: string; readonly up_to_date: boolean }
      >;
    };
    expect(statusBody.cached_renders_by_format['epub']?.renderer).toBe('kinloom-epub3');
    expect(statusBody.cached_renders_by_format['epub']?.up_to_date).toBe(false);

    // Compiling regenerates with kinloom-epub3-ir-v2 and skips oversized portrait (> 2 MiB) cleanly.
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileBody = (await compileRes.json()) as {
      readonly cached: boolean;
      readonly renderer: string;
      readonly artifacts: { readonly epub_url: string };
    };
    expect(compileBody.cached).toBe(false);
    expect(compileBody.renderer).toBe('kinloom-epub3-ir-v2');

    const dlRes = await server.fetch(
      new Request(new URL(compileBody.artifacts.epub_url, 'https://archive.example').toString())
    );
    const entries = readZipEntries(new Uint8Array(await dlRes.arrayBuffer()));
    const mediaKeys = [...entries.keys()].filter((k) => k.startsWith('OEBPS/media/'));
    expect(mediaKeys).toContain('OEBPS/media/cover.png');
    expect(mediaKeys.some((k) => k.includes('sidney-alder-portrait'))).toBe(false);
    expect(mediaKeys.some((k) => k.includes('alder-homestead'))).toBe(true);
  });

  it('handles adversarial repeated-character inputs in linear time across EPUB and Typst emitters', async () => {
    const startMs = performance.now();

    // 1. resolvePedigreeSvgTokens correctness + adversarial input
    expect(
      resolvePedigreeSvgTokens(
        'Chart ({{CHART_PG:A}}–{{CHART_PG:B}}) and ({{CHART_PG:C}}) and ({{PG:p1}}) and ({{PG:missing}})',
        { A: 'ii', B: 'iv', C: 'v' },
        { p1: 42 }
      )
    ).toBe('Chart (pp.\u00A0ii–iv) and (p.\u00A0v) and (p.\u00A042) and');
    const adversarialSvg = '{{{{CHART_PG:|'.repeat(5000);
    expect(resolvePedigreeSvgTokens(adversarialSvg)).toBe(adversarialSvg);

    // 2. EPUB emitter with adversarial title, citation HTML, and plate caption
    const siteConfig = makeSyntheticSiteConfig();
    const { bundle } = compileArchive({
      people: [
        {
          id: 'alder-sidney',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: '1885-03-14',
          death_edtf: '1962-11-02',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-10T00:00:00.000Z',
      referenceYear: 2026,
    });
    const baseIr = await compileBookIr({
      bundle,
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-10T00:00:00.000Z' },
    });
    const adversarialIr = {
      ...baseIr,
      title: `a${'-'.repeat(15000)}a`,
      endnotes: [
        {
          index: 1,
          sourceId: `a${'_'.repeat(15000)}a`,
          title: 'Synthetic Register',
          formattedText: 'Fallback citation',
          formattedHtml: `${'<em>a'.repeat(3000)}${'<'.repeat(10000)}`,
        },
      ],
      frontispiece: {
        mediaId: 'med-front',
        file: 'front.png',
        title: `${','.repeat(15000)}a`,
        caption: 'Synthetic caption',
        metaParts: [],
        maxWidthIn: 4,
        aspectRatio: 1.5,
      },
      pedigreePlatesByTrim: {
        'us-letter-landscape': [
          {
            plateId: 'ped-clean',
            heading: 'Alder Pedigree',
            subtitle: 'Synthetic ancestry chart',
            chartCodes: ['C1'],
            svg: '<svg viewBox="0 0 600 400"><text class="legend"><tspan class="k">p. n</tspan> = Biographical dossier · <tspan>Keep</tspan></text><text class="empty">   </text></svg>',
          },
          {
            plateId: 'ped-adversarial-tspan',
            heading: 'Adversarial tspan',
            subtitle: 'ReDoS test',
            chartCodes: ['C2'],
            svg: `${'<tspan'.repeat(12000)}${'<text'.repeat(12000)}`,
          },
          {
            plateId: 'ped-adversarial-svg',
            heading: 'Adversarial svg',
            subtitle: 'ReDoS test',
            chartCodes: ['C3'],
            svg: `${'<svg '.repeat(12000)}`,
          },
          {
            plateId: 'ped-adversarial-viewbox',
            heading: 'Adversarial viewBox',
            subtitle: 'ReDoS test',
            chartCodes: ['C4'],
            svg: `<svg viewBox="${' '.repeat(12000)}">`,
          },
        ],
      },
    };
    const epub = emitEpubFromBookIr(adversarialIr);
    expect(epub.bytes.byteLength).toBeGreaterThan(0);
    const adversarialEntries = readZipEntries(epub.bytes);
    const cleanedPedigreeEntry = [...adversarialEntries.entries()].find(([k]) =>
      k.endsWith('-pedigree-1.svg')
    );
    expect(cleanedPedigreeEntry).toBeDefined();
    if (cleanedPedigreeEntry) {
      const cleanedSvg = new TextDecoder().decode(cleanedPedigreeEntry[1].data);
      expect(cleanedSvg).toContain('width="600" height="400"');
      expect(cleanedSvg).toContain('<tspan>Keep</tspan>');
      expect(cleanedSvg).not.toContain('Biographical dossier');
      expect(cleanedSvg).not.toContain('class="empty"');
    }

    // 3. resolveVolumeDisplayTitle correctness + adversarial volume titles
    const firstVol = baseIr.volumes[0];
    if (!firstVol) {
      throw new Error('Expected at least one volume in BookIr');
    }
    const namedIr = { ...baseIr, title: 'Alder Family Archive' };
    expect(
      resolveVolumeDisplayTitle(namedIr, {
        ...firstVol,
        totalVolumes: 4,
        volumeNumber: 3,
        volumeTitle: 'Volume III — Ancestors',
      })
    ).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: 'Volume III · Ancestors',
    });
    expect(
      resolveVolumeDisplayTitle(namedIr, {
        ...firstVol,
        totalVolumes: 4,
        volumeNumber: 4,
        volumeTitle: 'Alder Chronicle — Volume IV of IV',
      })
    ).toEqual({
      mainTitle: 'Alder Chronicle',
      volumeSubtitle: 'Volume IV of IV',
    });
    resolveVolumeDisplayTitle(namedIr, {
      ...firstVol,
      totalVolumes: 4,
      volumeNumber: 1,
      volumeTitle: `volume 0-${' '.repeat(15000)}`,
    });
    resolveVolumeDisplayTitle(namedIr, {
      ...firstVol,
      totalVolumes: 4,
      volumeNumber: 2,
      volumeTitle: `a - volume ${' '.repeat(15000)}`,
    });

    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('enforces resolveEffectiveLiving (is_living: false within cutoff), skips corrupt media/covers, and serves EPUB artifacts with strict Batch B security headers', async () => {
    const { server, ports, cookie } = await seedSyntheticArchiveServer({ includeOgRasterizer: false });

    // Seed a cutoff-living person (is_living: false, born 1992, no death_edtf) with portrait & media
    const cutoffPortraitBytes = buildFallbackEpubCoverPng(96, 96);
    await ports.mediaStore.put({
      key: 'media/cutoff-jordan-portrait.png',
      body: cutoffPortraitBytes.buffer.slice(
        cutoffPortraitBytes.byteOffset,
        cutoffPortraitBytes.byteOffset + cutoffPortraitBytes.byteLength
      ) as ArrayBuffer,
      contentType: 'image/png',
      sha256: await sha256Hex(cutoffPortraitBytes),
    });

    // Also seed a corrupt image blob for a deceased person's additional photo
    const corruptBytes = new TextEncoder().encode('NOT_A_VALID_PNG_PAYLOAD');
    await ports.mediaStore.put({
      key: 'media/corrupt-photo.png',
      body: corruptBytes.buffer.slice(
        corruptBytes.byteOffset,
        corruptBytes.byteOffset + corruptBytes.byteLength
      ) as ArrayBuffer,
      contentType: 'image/png',
      sha256: await sha256Hex(corruptBytes),
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Archive Steward', author_type: 'system_seed' },
      nowIso: '2026-12-10T12:05:00.000Z',
      operations: [
        makeCreateOp('person', 'p-cutoff-jordan', 'jordan-alder', {
          id: 'p-cutoff-jordan',
          slug: 'jordan-alder',
          full_name: 'Jordan Cutoff Alder',
          given_name: 'Jordan',
          surname: 'Alder',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1992-08-14',
          death_edtf: '',
          portrait_url: '/media/cutoff-jordan-portrait.png',
        }),
        makeCreateOp('media', 'med-corrupt', 'med-corrupt', {
          id: 'med-corrupt',
          kind: 'family_photo',
          person_id: 'p-sidney',
          file: '/media/corrupt-photo.png',
          caption: 'Corrupt scan that must not crash or embed',
          mime_type: 'image/png',
        }),
      ],
    });

    const compileRes = await server.fetch(
      new Request(`https://archive.example.test${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie,
          origin: 'https://archive.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compiled = (await compileRes.json()) as {
      artifacts: { epub_url: string };
    };
    expect(compiled.artifacts.epub_url).toBeTruthy();

    // Verify Batch B #272 security headers on EPUB artifact (both bare and ?download=1)
    for (const suffix of ['', '?download=1']) {
      const artifactRes = await server.fetch(
        new Request(`https://archive.example.test${compiled.artifacts.epub_url}${suffix}`, {
          headers: { cookie },
        })
      );
      expect(artifactRes.status).toBe(200);
      expect(artifactRes.headers.get('content-type')).toBe('application/epub+zip');
      expect(artifactRes.headers.get('content-disposition')).toMatch(/^attachment; filename="/);
      expect(artifactRes.headers.get('x-frame-options')).toBe('DENY');
      expect(artifactRes.headers.get('cache-control')).toBe('private, no-store');
      expect(artifactRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

      if (suffix === '') {
        const epubBytes = new Uint8Array(await artifactRes.arrayBuffer());
        const entries = readZipEntries(epubBytes);
        const firstEntryName = [...entries.keys()][0];
        expect(firstEntryName).toBe('mimetype');
        expect(entries.get('mimetype')?.method).toBe(0);
        expect(new TextDecoder().decode(entries.get('mimetype')?.data)).toBe('application/epub+zip');

        // Verify valid raster cover fallback
        const coverAsset = entries.get('OEBPS/media/cover.png');
        expect(coverAsset).toBeDefined();
        if (coverAsset) {
          expectValidPng(coverAsset.data, 600, 900);
        }

        // Verify ZERO leak of cutoff-living person's name or portrait anywhere in EPUB
        for (const [name, entry] of entries.entries()) {
          if (name.endsWith('.xhtml') || name.endsWith('.opf') || name.endsWith('.svg')) {
            const text = new TextDecoder().decode(entry.data);
            expect(text).not.toContain('Jordan Cutoff Alder');
            expect(text).not.toContain('cutoff-jordan');
          }
          expect(entry.data).not.toEqual(cutoffPortraitBytes);
          expect(entry.data).not.toEqual(corruptBytes);
        }
      }
    }

    // Also verify emitEpubFromBookIr gracefully falls back to valid PNG when coverImage bytes are corrupt
    const siteConfig = makeSyntheticSiteConfig();
    const compiledArchive = compileArchive({
      siteConfig,
      people: [
        {
          id: 'p-sidney',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1865',
          death_edtf: '1938',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
      mode: 'public',
      referenceYear: 2026,
    });
    const ir = await compileBookIr({
      bundle: compiledArchive.bundle,
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-10T12:00:00.000Z', referenceYear: 2026 },
    });
    const corruptCoverEpub = emitEpubFromBookIr(ir, {
      coverImage: { bytes: corruptBytes, mediaType: 'image/png' },
    });
    const corruptCoverEntries = readZipEntries(corruptCoverEpub.bytes);
    const fallbackCover = corruptCoverEntries.get('OEBPS/media/cover.png');
    expect(fallbackCover).toBeDefined();
    if (fallbackCover) {
      expectValidPng(fallbackCover.data, 600, 900);
    }
  });

  it('mapWithConcurrency handles empty/single inputs, bounds in-flight workers, preserves order, and stops claiming on error', async () => {
    const emptyWorker = vi.fn(async (n: number) => n * 2);
    expect(await mapWithConcurrency([], 4, emptyWorker)).toEqual([]);
    expect(emptyWorker).not.toHaveBeenCalled();

    expect(await mapWithConcurrency([7], 4, async (n, idx) => `${idx}:${n * 2}`)).toEqual(['0:14']);

    // Out-of-order completion with explicit deferred resolvers (no timers)
    const deferreds: Array<{ readonly index: number; readonly resolve: (v: string) => void }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const mappedPromise = mapWithConcurrency(['a', 'b', 'c', 'd', 'e', 'f'], 3, (item, idx) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<string>((resolve) => {
        deferreds.push({
          index: idx,
          resolve: (val) => {
            inFlight -= 1;
            resolve(val);
          },
        });
      }).then((v) => `${idx}:${item}:${v}`);
    });

    // Wait for initial batch of 3 to be claimed
    await Promise.resolve();
    expect(deferreds).toHaveLength(3);
    expect(maxInFlight).toBe(3);

    // Resolve out of order (index 2, then 0, then 1) and drain remaining items
    while (deferreds.length > 0) {
      const next = deferreds.pop();
      next?.resolve(`ok-${next.index}`);
      await Promise.resolve();
    }

    const mapped = await mappedPromise;
    expect(mapped).toEqual(['0:a:ok-0', '1:b:ok-1', '2:c:ok-2', '3:d:ok-3', '4:e:ok-4', '5:f:ok-5']);
    expect(maxInFlight).toBe(3);

    // Error propagation: failing worker stops remaining items from being claimed
    const claimed: number[] = [];
    const errorDeferreds: Array<{
      readonly resolve: () => void;
      readonly reject: (err: Error) => void;
    }> = [];
    const failingPromise = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, (item) => {
      claimed.push(item);
      return new Promise<number>((resolve, reject) => {
        errorDeferreds.push({
          resolve: () => resolve(item),
          reject,
        });
      });
    });

    await Promise.resolve();
    expect(claimed).toEqual([0, 1]);
    errorDeferreds[0]?.reject(new Error('worker boom'));
    errorDeferreds[1]?.resolve();

    await expect(failingPromise).rejects.toThrow('worker boom');
    expect(claimed).toEqual([0, 1]);
  });

  it('bounds async ZIP deflation concurrency at 8 with byte-identical output and preserves CompressionStream fallback', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const people = Array.from({ length: 12 }, (_, idx) => ({
      id: `p-conc-${idx}`,
      slug: `conc-person-${idx}`,
      full_name: `Sidney Alder ${idx + 1}`,
      given_name: 'Sidney',
      surname: `Alder ${idx + 1}`,
      alt_names: [],
      sex: idx % 2 === 0 ? ('M' as const) : ('F' as const),
      is_living: false,
      lineage_group: 'direct',
      branch: 'alder',
      birth_edtf: `${1850 + idx}`,
      death_edtf: `${1920 + idx}`,
      portrait_url: null,
    }));

    const { bundle } = compileArchive({
      siteConfig,
      people,
      events: [],
      places: [],
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
      mode: 'public',
      referenceYear: 2026,
    });
    const ir = await compileBookIr({
      bundle,
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-10T12:00:00.000Z', referenceYear: 2026 },
    });

    const syncDeflate = (raw: Uint8Array): Uint8Array => new Uint8Array(zlib.deflateRawSync(raw));
    const sequentialEpub = emitEpubFromBookIr(ir, { deflateRaw: syncDeflate });

    // Async deflation with controlled out-of-order completion
    let inFlight = 0;
    let maxInFlight = 0;
    let callCount = 0;
    const pending: Array<() => void> = [];

    const concurrentPromise = emitEpubFromBookIrAsync(ir, {
      deflateRawAsync: (raw) => {
        callCount += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<Uint8Array>((resolve) => {
          pending.push(() => {
            inFlight -= 1;
            resolve(syncDeflate(raw));
          });
        });
      },
    });

    let settled = false;
    void concurrentPromise.finally(() => {
      settled = true;
    });

    // Drain in LIFO order to exercise out-of-order completion without timers
    for (let spin = 0; spin < 500 && !settled; spin += 1) {
      await Promise.resolve();
      if (pending.length === 0) {
        continue;
      }
      const batch = pending.splice(0, pending.length).reverse();
      for (const release of batch) {
        release();
      }
    }

    const concurrentEpub = await concurrentPromise;
    expect(callCount).toBeGreaterThan(8);
    expect(maxInFlight).toBe(8);
    expect(concurrentEpub.contentHash).toBe(sequentialEpub.contentHash);
    expect(concurrentEpub.bytes).toEqual(sequentialEpub.bytes);

    // Fallback when CompressionStream is absent
    const originalCompressionStream = globalThis.CompressionStream;
    try {
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const fallbackCompressed = await emitEpubFromBookIrAsync(ir, { deflateRaw: syncDeflate });
      expect(fallbackCompressed.bytes).toEqual(sequentialEpub.bytes);

      const fallbackStored = await emitEpubFromBookIrAsync(ir);
      const storedEntries = readZipEntries(fallbackStored.bytes);
      expect(storedEntries.get('mimetype')?.method).toBe(0);
      expect(storedEntries.get('OEBPS/content.opf')?.method).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'CompressionStream', {
        value: originalCompressionStream,
        configurable: true,
        writable: true,
      });
    }
  });

  it('bounds async SVG plate rasterization concurrency at 4, keeps deterministic output, and propagates errors', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const { bundle } = compileArchive({
      siteConfig,
      people: [
        {
          id: 'p-svg-1',
          slug: 'svg-sidney',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1860',
          death_edtf: '1930',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
      mode: 'public',
      referenceYear: 2026,
    });
    const baseIr = await compileBookIr({
      bundle,
      siteConfig,
      options: { edition: 'public', generatedAtIso: '2026-12-10T12:00:00.000Z', referenceYear: 2026 },
    });

    // Attach 5 pedigree plates + synoptic timeline + migration atlas so total plates = 8 (> 4)
    const sampleSvg = (label: string): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"><text x="10" y="20">${label}</text></svg>`;
    const richIr: typeof baseIr = {
      ...baseIr,
      overview: baseIr.overview
        ? {
            ...baseIr.overview,
            timelineSvgByTrim: {
              ...baseIr.overview.timelineSvgByTrim,
              'trade-6x9': sampleSvg('Timeline'),
            },
          }
        : undefined,
      pedigreePlatesByTrim: {
        'trade-6x9': Array.from({ length: 5 }, (_, idx) => ({
          plateId: `pedigree-plate-${idx + 1}`,
          heading: `Pedigree Plate ${idx + 1}`,
          subtitle: `Synthetic pedigree ${idx + 1}`,
          chartCodes: [`C${idx + 1}`],
          svg: sampleSvg(`Pedigree ${idx + 1}`),
        })),
      },
      migrationAtlasByTrim: {
        'trade-6x9': {
          heading: 'Migration Atlas',
          subtitle: 'Synthetic atlas',
          stopCount: 2,
          geolocatedPlaceCount: 2,
          segmentCount: 1,
          svg: sampleSvg('Atlas'),
          stopNumberByPlaceId: {},
          stopColorByPlaceId: {},
        },
      },
    };

    const validPng = buildFallbackEpubCoverPng();
    const syncDeflate = (raw: Uint8Array): Uint8Array => new Uint8Array(zlib.deflateRawSync(raw));

    const sequentialEpub = await emitEpubFromBookIrAsync(richIr, {
      deflateRaw: syncDeflate,
      deflateRawAsync: async (raw) => syncDeflate(raw),
      rasterizeSvgPlate: async () => ({ bytes: validPng, mediaType: 'image/png' }),
    });

    let inFlight = 0;
    let maxInFlight = 0;
    let rasterCalls = 0;
    const pending: Array<() => void> = [];

    const concurrentPromise = emitEpubFromBookIrAsync(richIr, {
      deflateRawAsync: async (raw) => syncDeflate(raw),
      rasterizeSvgPlate: () => {
        rasterCalls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise((resolve) => {
          pending.push(() => {
            inFlight -= 1;
            resolve({ bytes: validPng, mediaType: 'image/png' });
          });
        });
      },
    });

    let rasterSettled = false;
    void concurrentPromise.finally(() => {
      rasterSettled = true;
    });

    for (let spin = 0; spin < 500 && !rasterSettled; spin += 1) {
      await Promise.resolve();
      if (pending.length === 0) {
        continue;
      }
      const batch = pending.splice(0, pending.length).reverse();
      for (const release of batch) {
        release();
      }
    }

    const concurrentEpub = await concurrentPromise;
    expect(rasterCalls).toBeGreaterThanOrEqual(7);
    expect(maxInFlight).toBe(4);
    expect(concurrentEpub.bytes).toEqual(sequentialEpub.bytes);

    // Rasterizer error propagation stops remaining plates from being claimed
    let errorClaims = 0;
    const errPending: Array<{ readonly resolve: () => void; readonly reject: (e: Error) => void }> = [];
    const failedRasterPromise = emitEpubFromBookIrAsync(richIr, {
      rasterizeSvgPlate: () => {
        errorClaims += 1;
        return new Promise((resolve, reject) => {
          errPending.push({
            resolve: () => resolve({ bytes: validPng, mediaType: 'image/png' }),
            reject,
          });
        });
      },
    });

    await Promise.resolve();
    expect(errorClaims).toBe(4);
    errPending[0]?.reject(new Error('svg raster failed'));
    for (let i = 1; i < errPending.length; i += 1) {
      errPending[i]?.resolve();
    }

    await expect(failedRasterPromise).rejects.toThrow('svg raster failed');
    expect(errorClaims).toBe(4);
  });
});
