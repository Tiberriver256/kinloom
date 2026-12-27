import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { sha256Hex } from '../../crypto.js';
import { createKinloomServer } from '../../http/router.js';
import { buildCookbookDocument, renderCookbookPdfBytes } from './cookbookExporter.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import {
  decodePngImage,
  deflateBytes,
  inflateBytes,
  MAX_PDF_IMAGE_EDGE_PX,
  parseJpegImage,
} from './pdfImages.js';
import { createRecipesServerPlugin } from './serverPlugin.js';

function makeJpegWithSof(params: {
  sofMarker: number;
  bitsPerComponent?: number;
  width?: number;
  height?: number;
  components?: number;
  segLenOverride?: number;
}): Uint8Array {
  const components = params.components ?? 3;
  const segLen = params.segLenOverride ?? 8 + components * 3;
  const bytes = new Uint8Array(2 + 2 + segLen + 2);
  bytes[0] = 0xff;
  bytes[1] = 0xd8; // SOI
  bytes[2] = 0xff;
  bytes[3] = params.sofMarker;
  bytes[4] = (segLen >> 8) & 0xff;
  bytes[5] = segLen & 0xff;
  if (segLen >= 8) {
    bytes[6] = params.bitsPerComponent ?? 8;
    const height = params.height ?? 16;
    const width = params.width ?? 24;
    bytes[7] = (height >> 8) & 0xff;
    bytes[8] = height & 0xff;
    bytes[9] = (width >> 8) & 0xff;
    bytes[10] = width & 0xff;
    bytes[11] = components;
  }
  bytes[bytes.length - 2] = 0xff;
  bytes[bytes.length - 1] = 0xd9; // EOI
  return bytes;
}

function makeRawPng(params: {
  width: number;
  height: number;
  bitDepth?: number;
  colorType?: number;
  idatPayload: Uint8Array;
}): Uint8Array {
  const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i += 1) {
      out[4 + i] = type.charCodeAt(i);
    }
    out.set(data, 8);
    return out;
  };

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, params.width, false);
  ihdrView.setUint32(4, params.height, false);
  ihdr[8] = params.bitDepth ?? 8;
  ihdr[9] = params.colorType ?? 2;

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', params.idatPayload),
    makeChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return merged;
}

describe('pdfImages security & format guards', () => {
  it('accepts only 8-bit Huffman DCT JPEG frames (SOF0/SOF1/SOF2) with valid segment length', () => {
    for (const marker of [0xc0, 0xc1, 0xc2]) {
      const parsed = parseJpegImage(
        makeJpegWithSof({ sofMarker: marker, bitsPerComponent: 8, components: 3 })
      );
      expect(parsed).not.toBeNull();
      expect(parsed?.bitsPerComponent).toBe(8);
      expect(parsed?.colorSpace).toBe('/DeviceRGB');
    }

    // Reject lossless (SOF3), differential (SOF5-SOF7), arithmetic (SOF9-SOF11, SOF13-SOF15)
    for (const unsupportedMarker of [0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]) {
      expect(parseJpegImage(makeJpegWithSof({ sofMarker: unsupportedMarker }))).toBeNull();
    }

    // Reject non-8-bit precision (e.g. 12-bit JPEG)
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, bitsPerComponent: 12 }))).toBeNull();
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc1, bitsPerComponent: 12 }))).toBeNull();
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc2, bitsPerComponent: 16 }))).toBeNull();

    // Reject truncated SOF segments where segLen < 8 + components * 3
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, components: 3, segLenOverride: 8 }))).toBeNull();
    expect(
      parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, components: 3, segLenOverride: 16 }))
    ).toBeNull();
    expect(
      parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, components: 4, segLenOverride: 19 }))
    ).toBeNull();
  });

  it('rejects oversized PNG dimensions and PNG decompression bombs cleanly', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      // Oversized IHDR dimensions rejected before inflating IDAT
      const smallIdat = await deflateBytes(new Uint8Array(16));
      const tooWide = makeRawPng({ width: MAX_PDF_IMAGE_EDGE_PX + 1, height: 10, idatPayload: smallIdat });
      const tooTall = makeRawPng({ width: 10, height: MAX_PDF_IMAGE_EDGE_PX + 1, idatPayload: smallIdat });
      const hugeBombHeader = makeRawPng({ width: 50_000, height: 50_000, idatPayload: smallIdat });

      expect(await decodePngImage(tooWide)).toBeNull();
      expect(await decodePngImage(tooTall)).toBeNull();
      expect(await decodePngImage(hugeBombHeader)).toBeNull();

      // Crafted PNG decompression bomb: small IHDR (4x4 RGB => expected 52 bytes) but IDAT inflates to 512 KiB
      const bombRaw = new Uint8Array(512 * 1024);
      const bombIdat = await deflateBytes(bombRaw);
      expect(bombIdat.byteLength).toBeLessThan(4096);
      const bombPng = makeRawPng({ width: 4, height: 4, bitDepth: 8, colorType: 2, idatPayload: bombIdat });
      expect(await decodePngImage(bombPng)).toBeNull();

      // Direct inflateBytes maxOutputBytes guard
      await expect(inflateBytes(bombIdat, 1024)).rejects.toThrow(/exceeded limit/i);

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('returns null on corrupted or truncated PNG IDAT streams with zero unhandled promise rejections', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const corruptIdatPng = makeRawPng({
        width: 2,
        height: 2,
        bitDepth: 8,
        colorType: 2,
        idatPayload: new Uint8Array([0x78, 0x9c, 0xff, 0xfe, 0xfd, 0x00, 0x01, 0x02, 0x03]),
      });
      const validIdat = await deflateBytes(new Uint8Array(2 * (1 + 2 * 3)));
      const truncatedIdatPng = makeRawPng({
        width: 2,
        height: 2,
        bitDepth: 8,
        colorType: 2,
        idatPayload: validIdat.subarray(0, Math.max(1, validIdat.byteLength - 4)),
      });

      expect(await decodePngImage(corruptIdatPng)).toBeNull();
      expect(await decodePngImage(truncatedIdatPng)).toBeNull();

      // Also verify renderPureTsCookbookPdf degrades malformed/oversized photos cleanly into skippedPhotosCount
      const doc = buildCookbookDocument({
        title: 'Resilience Test Cookbook',
        familyName: 'Alder',
        groupBy: 'course',
        includePhotos: true,
        includeStories: false,
        generatedAt: '2026-04-01T12:00:00Z',
        livingPattern: null,
        truncated: false,
        skippedPhotosCount: 0,
        recipes: [
          {
            id: 'rec_corrupt',
            slug: 'corrupt-png-recipe',
            title: 'Corrupt Photo Recipe',
            summary: 'Verifies malformed PNG degrades cleanly.',
            storyParagraphs: [],
            course: 'main',
            courseLabel: 'Main Courses',
            sourceEra: '1950s',
            provenanceNote: '',
            attributedAncestor: null,
            prepMinutes: 10,
            cookMinutes: 20,
            servings: '4',
            ingredients: [{ id: 'ing_1', quantity: '1', unit: 'cup', item: 'flour', note: '', group: '' }],
            steps: [{ id: 'stp_1', instruction: 'Bake gently.', note: '' }],
            photos: [
              {
                id: 'pho_corrupt',
                filename: 'pho_corrupt.png',
                mimeType: 'image/png',
                bytes: corruptIdatPng,
                width: null,
                height: null,
                caption: 'Corrupt card',
              },
            ],
            comments: [],
          },
        ],
      });
      const rendered = await renderCookbookPdfBytes(doc);
      expect(rendered.engine).toBe('pure-ts-folio');
      expect(rendered.bytes.byteLength).toBeGreaterThan(1000);
      expect(rendered.embeddedPhotosCount).toBe(0);
      expect(rendered.skippedPhotosCount).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('fetches R2 photos with bounded concurrency (<= 6) for pure-TS PDF cookbook exports', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const basePorts = createInMemoryServerPorts(siteConfig);
    const jpgBytes = makeJpegWithSof({ sofMarker: 0xc0, width: 64, height: 48, components: 3 });
    const jpgSha = await sha256Hex(jpgBytes);

    for (let i = 0; i < 10; i += 1) {
      const recipeId = `rec_conc_${i}`;
      const r2Key = `plugins/recipes/photos/conc_${i}.jpg`;
      await basePorts.mediaStore.put({
        key: r2Key,
        body: jpgBytes,
        contentType: 'image/jpeg',
        sha256: jpgSha,
      });
      await repo.createRecipe({
        id: recipeId,
        data: {
          title: `Concurrent Recipe ${i}`,
          summary: 'Bounded R2 fetch verification.',
          story_md: '',
          prep_minutes: 5,
          cook_minutes: 10,
          servings: '2',
          course: 'main',
          source_era: '1960s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [{ id: `ing_${i}`, quantity: '1', unit: 'tsp', item: 'salt', note: '', group: '' }],
          steps: [{ id: `stp_${i}`, instruction: 'Stir well.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
      await repo.addPhoto({
        id: `pho_conc_${i}`,
        recipe_id: recipeId,
        r2_key: r2Key,
        mime_type: 'image/jpeg',
        size_bytes: jpgBytes.byteLength,
        sha256: jpgSha,
        width: 64,
        height: 48,
        orientation: 1,
        caption: `Photo ${i}`,
        card_side: 'front',
        uploaded_by: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
    }

    let inFlight = 0;
    let peakInFlight = 0;
    const deferreds: Array<() => void> = [];
    const wrappedMediaStore = {
      adapterKind: basePorts.mediaStore.adapterKind,
      head: (key: string) => basePorts.mediaStore.head(key),
      put: (input: Parameters<typeof basePorts.mediaStore.put>[0]) => basePorts.mediaStore.put(input),
      async get(key: string) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise<void>((resolve) => {
          deferreds.push(() => {
            inFlight -= 1;
            resolve();
          });
        });
        return basePorts.mediaStore.get(key);
      },
    };

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...basePorts,
        mediaStore: wrappedMediaStore,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });

    const responsePromise = server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=pdf&include_photos=true'
      )
    );

    // Wait until the first 6 workers are in flight
    for (let tick = 0; tick < 50 && deferreds.length < 6; tick += 1) {
      await Promise.resolve();
    }
    expect(peakInFlight).toBe(6);

    // Drain remaining deferreds in reverse order to verify deterministic assembly
    let drained = 0;
    while (drained < 10) {
      if (deferreds.length > 0) {
        deferreds.pop()?.();
        drained += 1;
      }
      await Promise.resolve();
    }

    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.headers.get('x-kinloom-cookbook-engine')).toBe('pure-ts-folio');
    expect(res.headers.get('x-kinloom-cookbook-embedded-photos')).toBe('10');
    expect(res.headers.get('x-kinloom-cookbook-skipped-photos')).toBe('0');
    expect(peakInFlight).toBe(6);
  });
});
