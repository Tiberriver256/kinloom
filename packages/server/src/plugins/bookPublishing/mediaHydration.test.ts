import { type ArchiveBundle, type KinloomServerPluginContext, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { sha256Hex } from '../../crypto.js';
import {
  encodeMediaKeyPath,
  hydrateBookMediaForEpub,
  inferImageMimeFromPath,
  isDataImageUri,
  isValidBookMediaStoreKey,
  prepareBookMediaForServerRender,
  rasterizeEpubCoverWithTimeout,
  resolveMediaStoreCandidates,
  signBookMediaToken,
  verifyBookMediaToken,
} from './mediaHydration.js';
import { createBookPublishingRuntimeContext } from './runtimeContext.js';

const ORIGIN = 'https://archive.example.org';

// Minimal valid 2x2 PNG (24+ bytes with valid IHDR dimensions)
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00, 0x00, 0xfd, 0xd4, 0x9a, 0x73,
]);

// Minimal RIFF WEBP signature (12 bytes)
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

function makeTestBundle(): ArchiveBundle {
  return {
    meta: {
      build_mode: 'private',
      generated_at: '2026-06-01T12:00:00.000Z',
      counts: {
        people: 2,
        living_redacted: 1,
        events: 1,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 8,
      },
    },
    people: [
      {
        id: 'per_dec',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'U',
        is_living: false,
        branch: 'alpha',
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        birth_year: 1850,
        death_year: 1920,
        event_count: 1,
        primary_place_id: null,
        portrait_url: '/media/valid.png',
      },
      {
        id: 'per_liv',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: [],
        sex: 'U',
        is_living: true,
        branch: 'beta',
        lineage_group: 'descendant',
        birth_edtf: '1994',
        death_edtf: '',
        birth_year: 1994,
        death_year: null,
        event_count: 1,
        primary_place_id: null,
        portrait_url: '/media/living.png',
      },
    ],
    events: [
      {
        id: 'evt_liv',
        title: 'Living Event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'other',
        edtf_date: '2020',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'per_liv', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 2020,
        time_max: 2020,
        display_date: '2020',
        year: 2020,
        place_ancestors: [],
      },
    ],
    residence_spans: [],
    places: [],
    place_ancestors: {},
    kinship: [],
    sources: [],
    media: [
      { id: 'm_ok', kind: 'family_photo', person_id: 'per_dec', file: '/media/valid.png', caption: 'Valid' },
      {
        id: 'm_data',
        kind: 'family_photo',
        person_id: 'per_dec',
        file: 'data:image/png;base64,AAAA',
        caption: 'Data',
      },
      {
        id: 'm_webp_mime',
        kind: 'family_photo',
        person_id: 'per_dec',
        file: '/media/pic.webp',
        caption: 'WebP',
      },
      {
        id: 'm_webp_bytes',
        kind: 'family_photo',
        person_id: 'per_dec',
        file: '/media/disguised.jpg',
        caption: 'Disguised',
      },
      { id: 'm_svg', kind: 'family_photo', person_id: 'per_dec', file: '/media/icon.svg', caption: 'SVG' },
      {
        id: 'm_bad_magic',
        kind: 'family_photo',
        person_id: 'per_dec',
        file: '/media/badmagic.png',
        caption: 'Bad magic',
      },
      {
        id: 'm_oversize',
        kind: 'family_photo',
        person_id: 'per_dec',
        file: '/media/oversize.png',
        caption: 'Oversize',
      },
      {
        id: 'm_liv_evt',
        kind: 'family_photo',
        event_id: 'evt_liv',
        file: '/media/livevt.png',
        caption: 'Living evt',
      },
    ],
  };
}

describe('mediaHydration helpers, tokens, server render prep, and EPUB hydration', () => {
  it('validates keys, resolves media candidates, infers MIME, signs/verifies capability tokens, and rasterizes covers', async () => {
    expect(isValidBookMediaStoreKey('media/a.jpg')).toBe(true);
    expect(isValidBookMediaStoreKey('sources/doc.png')).toBe(true);
    expect(isValidBookMediaStoreKey('other/a.jpg')).toBe(false);
    expect(isValidBookMediaStoreKey('media/../secret.jpg')).toBe(false);

    expect(inferImageMimeFromPath('/media/a.PNG?v=1')).toBe('image/png');
    expect(inferImageMimeFromPath('/media/a.unknown')).toBe('');
    expect(isDataImageUri('data:image/png;base64,AA==')).toBe(true);
    expect(isDataImageUri('/media/a.png')).toBe(false);
    expect(encodeMediaKeyPath('media/a b/c.jpg')).toBe('media/a%20b/c.jpg');

    expect(resolveMediaStoreCandidates('', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('data:image/png;base64,AA==', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('//evil.example/a.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('ftp://archive.example.org/a.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('https://other.example.org/media/a.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('https://user:pass@archive.example.org/media/a.jpg', ORIGIN)).toEqual(
      []
    );
    expect(resolveMediaStoreCandidates(`${ORIGIN}/media/photo.jpg?v=1`, ORIGIN)).toEqual(['media/photo.jpg']);
    expect(resolveMediaStoreCandidates('/media/../escape.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('/media/%ZZ.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('/media/./dot.jpg', ORIGIN)).toEqual([]);
    expect(resolveMediaStoreCandidates('sources/scan.png', ORIGIN)).toEqual(['sources/scan.png']);
    expect(resolveMediaStoreCandidates('bare.jpg', ORIGIN)).toEqual(['media/bare.jpg', 'bare.jpg']);

    const runtime = createBookPublishingRuntimeContext({
      artifactSigningSecret: 'media-hydration-test-secret-32-chars!!',
    });
    const fakeCtx = {
      derivePluginSigningKey: async (ns: string) => `derived-${ns}`,
    } as Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>;

    const nowMs = 1_700_000_000_000;
    const tok = await signBookMediaToken(runtime, fakeCtx, nowMs, 'media/valid.png', true);
    expect(await verifyBookMediaToken(runtime, fakeCtx, tok, nowMs + 1000)).toMatchObject({
      key: 'media/valid.png',
      includeLiving: true,
    });
    // Expired, malformed, tampered signature
    expect(await verifyBookMediaToken(runtime, fakeCtx, tok, nowMs + 999_999_999)).toBeNull();
    expect(await verifyBookMediaToken(runtime, fakeCtx, 'nodot', nowMs)).toBeNull();
    expect(await verifyBookMediaToken(runtime, fakeCtx, `${tok}x`, nowMs)).toBeNull();

    // rasterizeEpubCoverWithTimeout: valid PNG, invalid short bytes, throwing rasterizer
    expect(
      await rasterizeEpubCoverWithTimeout({ rasterizeSvgToPng: async () => VALID_PNG }, '<svg/>')
    ).toEqual(VALID_PNG);
    expect(
      await rasterizeEpubCoverWithTimeout(
        { rasterizeSvgToPng: async () => new Uint8Array([1, 2, 3]) },
        '<svg/>'
      )
    ).toBeNull();
    expect(
      await rasterizeEpubCoverWithTimeout(
        {
          rasterizeSvgToPng: async () => {
            throw new Error('boom');
          },
        },
        '<svg/>'
      )
    ).toBeNull();
  });

  it('exercises prepareBookMediaForServerRender and hydrateBookMediaForEpub across MIME, budget, privacy, and missing-store paths', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_HYDRATE' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const runtime = createBookPublishingRuntimeContext({
      artifactSigningSecret: 'media-hydration-test-secret-32-chars!!',
    });
    const bundle = makeTestBundle();
    const ctx = {
      url: new URL(`${ORIGIN}/api/plugins/book-publishing/member/compile`),
      siteConfig,
      derivePluginSigningKey: async (ns: string) => `derived-${ns}`,
    } as unknown as KinloomServerPluginContext;

    const putBlob = async (key: string, bytes: Uint8Array, contentType: string) => {
      await ports.mediaStore.put({
        key,
        body: bytes,
        contentType,
        sha256: await sha256Hex(bytes),
      });
    };
    await putBlob('media/valid.png', VALID_PNG, 'image/png');
    await putBlob('media/pic.webp', WEBP_BYTES, 'image/webp');
    await putBlob('media/disguised.jpg', WEBP_BYTES, 'image/jpg');
    await putBlob('media/icon.svg', new TextEncoder().encode('<svg/>'), 'image/svg+xml');
    await putBlob('media/badmagic.png', new Uint8Array(32).fill(0x55), 'image/png');
    await putBlob('media/oversize.png', new Uint8Array(5000).fill(0x00), 'image/png');

    // Missing mediaStore fallback on both functions
    const noStorePorts = { ...ports, mediaStore: undefined } as unknown as typeof ports;
    const prepNoStore = await prepareBookMediaForServerRender(runtime, {
      bundle,
      ctx,
      ports: noStorePorts,
      nowMs: 1_700_000_000_000,
    });
    expect(prepNoStore.bundle.media?.find((m) => m.id === 'm_data')?.file).toBe('data:image/png;base64,AAAA');
    expect(prepNoStore.bundle.media?.find((m) => m.id === 'm_ok')?.file).toBe('');

    const epubNoStore = await hydrateBookMediaForEpub({ bundle, ctx, ports: noStorePorts });
    expect(epubNoStore.hydratedCount).toBe(0);
    expect(epubNoStore.resolveMediaAsset('/media/valid.png')).toBeNull();

    // prepareBookMediaForServerRender with branch filter & progress callback
    const prepProgress: number[] = [];
    const prepOk = await prepareBookMediaForServerRender(runtime, {
      bundle,
      ctx,
      ports,
      nowMs: 1_700_000_000_000,
      branchId: 'alpha',
      onProgress: (c) => prepProgress.push(c),
    });
    expect(prepProgress.length).toBeGreaterThan(0);
    expect(prepOk.bundle.people[0]?.portrait_url).toContain('/media/valid.png');
    expect(prepOk.bundle.people[1]?.portrait_url).toBeNull();
    expect(prepOk.bundle.media?.find((m) => m.id === 'm_svg')?.file).toBe('');
    expect(prepOk.imageDimensionsByFile['valid.png']).toEqual({ widthPx: 2, heightPx: 2 });

    // hydrateBookMediaForEpub with tight maxImageBytes (skips oversize, WebP MIME, WebP magic, SVG, bad magic, living event)
    const epubProgress: number[] = [];
    const hydrated = await hydrateBookMediaForEpub({
      bundle,
      ctx,
      ports,
      branchId: 'alpha',
      referenceYear: 2026,
      maxImageBytes: 2000,
      maxTotalBytes: 4000,
      onProgress: (c) => epubProgress.push(c),
    });
    expect(epubProgress.length).toBeGreaterThan(0);
    expect(hydrated.hydratedCount).toBe(1);
    expect(hydrated.skippedWebpCount).toBe(2);
    expect(hydrated.warnings).toHaveLength(2);
    expect(hydrated.resolveMediaAsset('/media/valid.png')?.mediaType).toBe('image/png');
    expect(hydrated.resolveMediaAsset(' /media/valid.png ')?.mediaType).toBe('image/png');
    expect(hydrated.resolveMediaAsset('valid.png')?.mediaType).toBe('image/png');
    expect(hydrated.resolveMediaAsset('/media/missing.png')).toBeNull();
    expect(hydrated.imageDimensionsByFile['valid.png']).toEqual({ widthPx: 2, heightPx: 2 });
  });
});
