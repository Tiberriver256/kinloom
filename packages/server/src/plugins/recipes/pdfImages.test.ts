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
  preparePdfImage,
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

  it('reconstructs all PNG filter types accurately in-place, emits Predictor 15 pass-through for RGB/Gray, and allocates SMask lazily', async () => {
    // 2x5 RGBA PNG covering filters 0 (None), 1 (Sub), 2 (Up), 3 (Average), 4 (Paeth)
    // with transparency appearing only on the very last pixel to test lazy SMask backfill.
    const rawRgba = new Uint8Array([
      // Row 0 (None): px0=(10,20,30,255), px1=(40,50,60,255)
      0, 10, 20, 30, 255, 40, 50, 60, 255,
      // Row 1 (Sub): px0=(12,22,32,255), px1=(12+5,22+6,32+7,255+0)=(17,28,39,255)
      1, 12, 22, 32, 255, 5, 6, 7, 0,
      // Row 2 (Up): px0=(12+3,22+4,32+5,255)=(15,26,37,255), px1=(17+8,28+9,39+10,255)=(25,37,49,255)
      2, 3, 4, 5, 0, 8, 9, 10, 0,
      // Row 3 (Avg): px0=raw+(up>>1): (10+(15>>1),20+(26>>1),30+(37>>1),128+(255>>1))=(17,33,48,255)
      //   px1=raw+((left+up)>>1): ((17+25)>>1=21, (33+37)>>1=35, (48+49)>>1=48, (255+255)>>1=255)
      3, 10, 20, 30, 128, 1, 2, 3, 0,
      // Row 4 (Paeth): px0: a=0,c=0 => pr=b=(17,33,48,255), raw=(2,3,4,0) => (19,36,52,255)
      //   px1: a=(19,36,52,255), b=(22,37,51,255), c=(17,33,48,255)
      //        p = a+b-c = (24,40,55,255), pa=|b-c|=(5,4,3,0), pb=|a-c|=(2,3,4,0), pc=|pa+pb|=(7,7,7,0)
      //        pr = (b=22, b=37, a=52, a=255), raw=(1,1,1,100) => (23,38,53,99)
      4, 2, 3, 4, 0, 1, 1, 1, 100,
    ]);
    const rgbaPng = makeRawPng({
      width: 2,
      height: 5,
      bitDepth: 8,
      colorType: 6,
      idatPayload: await deflateBytes(rawRgba),
    });
    const decoded = await decodePngImage(rgbaPng);
    expect(decoded).not.toBeNull();
    expect(decoded?.colorSpace).toBe('/DeviceRGB');
    expect(decoded?.decodeParms).toBeUndefined();
    expect(decoded?.smask).toBeDefined();

    const rgbOut = await inflateBytes(decoded?.data ?? new Uint8Array(0));
    expect(Array.from(rgbOut)).toEqual([
      10, 20, 30, 40, 50, 60, 12, 22, 32, 17, 28, 39, 15, 26, 37, 25, 37, 49, 17, 33, 48, 22, 37, 51, 19, 36,
      52, 23, 38, 53,
    ]);
    const alphaOut = await inflateBytes(decoded?.smask?.data ?? new Uint8Array(0));
    expect(Array.from(alphaOut)).toEqual([255, 255, 255, 255, 255, 255, 255, 255, 255, 99]);

    // Opaque RGBA PNG emits no SMask
    const opaqueRgba = new Uint8Array([0, 10, 20, 30, 255, 40, 50, 60, 255]);
    const opaqueDecoded = await decodePngImage(
      makeRawPng({
        width: 2,
        height: 1,
        bitDepth: 8,
        colorType: 6,
        idatPayload: await deflateBytes(opaqueRgba),
      })
    );
    expect(opaqueDecoded?.smask).toBeUndefined();

    // 8-bit RGB PNG uses zero-recompression Predictor 15 pass-through and rejects invalid filter types
    const rgbIdat = await deflateBytes(new Uint8Array([0, 200, 100, 50, 10, 20, 30]));
    const rgbDecoded = await decodePngImage(
      makeRawPng({ width: 2, height: 1, bitDepth: 8, colorType: 2, idatPayload: rgbIdat })
    );
    expect(rgbDecoded?.decodeParms).toBe('<< /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 2 >>');
    expect(rgbDecoded?.data).toEqual(rgbIdat);

    const badFilterRgb = makeRawPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      idatPayload: await deflateBytes(new Uint8Array([5, 200, 100, 50, 10, 20, 30])),
    });
    expect(await decodePngImage(badFilterRgb)).toBeNull();
  });

  it('decodes Grayscale, Gray+Alpha, Palette+tRNS, 16-bit, sub-8-bit, multi-IDAT PNGs and JPEG Gray/CMYK/malformed streams', async () => {
    const makeCustomPng = (chunksIn: Array<{ type: string; data: Uint8Array }>): Uint8Array => {
      const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const built = [sig];
      for (const c of chunksIn) {
        const out = new Uint8Array(12 + c.data.byteLength);
        new DataView(out.buffer).setUint32(0, c.data.byteLength, false);
        for (let i = 0; i < 4; i += 1) out[4 + i] = c.type.charCodeAt(i);
        out.set(c.data, 8);
        built.push(out);
      }
      const total = built.reduce((a, b) => a + b.byteLength, 0);
      const merged = new Uint8Array(total);
      let pos = 0;
      for (const b of built) {
        merged.set(b, pos);
        pos += b.byteLength;
      }
      return merged;
    };
    const makeIhdr = (
      w: number,
      h: number,
      bitDepth: number,
      colorType: number,
      comp = 0,
      filt = 0,
      inter = 0
    ) => {
      const b = new Uint8Array(13);
      const v = new DataView(b.buffer);
      v.setUint32(0, w, false);
      v.setUint32(4, h, false);
      b[8] = bitDepth;
      b[9] = colorType;
      b[10] = comp;
      b[11] = filt;
      b[12] = inter;
      return b;
    };

    // JPEG edge cases: empty, bad SOI, non-0xFF, 0xFF padding, standalone markers, EOI before SOF, truncated, Grayscale, CMYK
    expect(await preparePdfImage({ mimeType: 'image/jpeg', bytes: new Uint8Array(0) })).toBeNull();
    expect(parseJpegImage(new Uint8Array(5))).toBeNull();
    expect(parseJpegImage(new Uint8Array([0x00, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3]))).toBeNull();
    expect(parseJpegImage(new Uint8Array([0xff, 0xd8, 0x00, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3]))).toBeNull();
    expect(
      parseJpegImage(new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))
    ).toBeNull();
    expect(
      parseJpegImage(new Uint8Array([0xff, 0xd8, 0xff, 0xd0, 0xff, 0x01, 0xff, 0xd9, 0, 0, 0]))
    ).toBeNull();
    expect(parseJpegImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0, 0, 0, 0, 0]))).toBeNull();
    expect(
      parseJpegImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0]))
    ).toBeNull();
    expect(
      parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, width: 0, height: 10, components: 3 }))
    ).toBeNull();
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, components: 2 }))).toBeNull();
    expect(parseJpegImage(makeJpegWithSof({ sofMarker: 0xc0, segLenOverride: 6 }))).toBeNull();

    const grayJpeg = await preparePdfImage({
      mimeType: 'image/jpeg',
      bytes: makeJpegWithSof({ sofMarker: 0xc0, width: 12, height: 8, components: 1 }),
    });
    expect(grayJpeg?.colorSpace).toBe('/DeviceGray');
    expect(grayJpeg?.decodeArray).toBeUndefined();

    const cmykJpeg = parseJpegImage(
      makeJpegWithSof({ sofMarker: 0xc0, width: 12, height: 8, components: 4 })
    );
    expect(cmykJpeg?.colorSpace).toBe('/DeviceCMYK');
    expect(cmykJpeg?.decodeArray).toBe('[1 0 1 0 1 0 1 0]');

    // PNG malformed headers/chunks
    expect(await decodePngImage(new Uint8Array(10))).toBeNull();
    expect(await decodePngImage(new Uint8Array(40))).toBeNull(); // bad signature
    expect(await decodePngImage(makeCustomPng([{ type: 'IHDR', data: new Uint8Array(10) }]))).toBeNull();
    expect(
      await decodePngImage(makeCustomPng([{ type: 'IHDR', data: makeIhdr(2, 2, 8, 2, 1, 0, 0) }]))
    ).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: makeIhdr(2, 2, 8, 2) },
          { type: 'IEND', data: new Uint8Array(0) },
        ])
      )
    ).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: makeIhdr(2, 2, 8, 7) },
          { type: 'IDAT', data: new Uint8Array([1]) },
        ])
      )
    ).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: makeIhdr(2, 2, 3, 2) },
          { type: 'IDAT', data: new Uint8Array([1]) },
        ])
      )
    ).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: makeIhdr(2, 2, 8, 3) },
          { type: 'IDAT', data: new Uint8Array([1]) },
        ])
      )
    ).toBeNull();

    // 8-bit Grayscale Predictor 15 pass-through with multi-IDAT chunks
    const grayIdat = await deflateBytes(new Uint8Array([0, 100, 150, 0, 200, 250]));
    const multiIdatGray = makeCustomPng([
      { type: 'IHDR', data: makeIhdr(2, 2, 8, 0) },
      { type: 'IDAT', data: grayIdat.subarray(0, 3) },
      { type: 'IDAT', data: grayIdat.subarray(3) },
      { type: 'IEND', data: new Uint8Array(0) },
    ]);
    const grayDecoded = await preparePdfImage({ mimeType: 'image/png', bytes: multiIdatGray });
    expect(grayDecoded?.colorSpace).toBe('/DeviceGray');
    expect(grayDecoded?.decodeParms).toBe('<< /Predictor 15 /Colors 1 /BitsPerComponent 8 /Columns 2 >>');

    // 8-bit RGB + tRNS bypasses Predictor 15 pass-through and decodes cleanly
    const rgbWithTrns = makeCustomPng([
      { type: 'IHDR', data: makeIhdr(2, 1, 8, 2) },
      { type: 'tRNS', data: new Uint8Array([0, 0, 0, 0, 0, 0]) },
      { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 10, 20, 30, 40, 50, 60])) },
      { type: 'IEND', data: new Uint8Array(0) },
    ]);
    const rgbTrnsDecoded = await decodePngImage(rgbWithTrns);
    expect(rgbTrnsDecoded?.colorSpace).toBe('/DeviceRGB');
    expect(rgbTrnsDecoded?.decodeParms).toBeUndefined();

    // 8-bit Gray + tRNS bypasses Predictor 15 pass-through
    const grayWithTrns = makeCustomPng([
      { type: 'IHDR', data: makeIhdr(2, 1, 8, 0) },
      { type: 'tRNS', data: new Uint8Array([0, 0]) },
      { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 10, 20])) },
      { type: 'IEND', data: new Uint8Array(0) },
    ]);
    expect((await decodePngImage(grayWithTrns))?.colorSpace).toBe('/DeviceGray');

    // Row-0 filter types 2 (Up), 3 (Average), 4 (Paeth), plus invalid filter 5 on colorType 4 (Gray+Alpha)
    for (const row0Filter of [2, 3, 4]) {
      const gaPng = makeCustomPng([
        { type: 'IHDR', data: makeIhdr(2, 1, 8, 4) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([row0Filter, 80, 255, 10, 100])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ]);
      const res = await decodePngImage(gaPng);
      expect(res?.colorSpace).toBe('/DeviceGray');
      expect(res?.smask).toBeDefined();
    }
    const badFilterGa = makeCustomPng([
      { type: 'IHDR', data: makeIhdr(2, 1, 8, 4) },
      { type: 'IDAT', data: await deflateBytes(new Uint8Array([5, 80, 255, 10, 128])) },
      { type: 'IEND', data: new Uint8Array(0) },
    ]);
    expect(await decodePngImage(badFilterGa)).toBeNull();

    // Indexed palette (colorType 3, bitDepth 4) with tRNS alpha
    const indexedPng = makeCustomPng([
      { type: 'IHDR', data: makeIhdr(2, 1, 4, 3) },
      { type: 'PLTE', data: new Uint8Array([255, 0, 0, 0, 255, 0]) },
      { type: 'tRNS', data: new Uint8Array([120]) },
      { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 0x01])) }, // px0=0, px1=1
      { type: 'IEND', data: new Uint8Array(0) },
    ]);
    const idxDecoded = await decodePngImage(indexedPng);
    expect(idxDecoded?.colorSpace).toBe('/DeviceRGB');
    expect(Array.from(await inflateBytes(idxDecoded?.data ?? new Uint8Array(0)))).toEqual([
      255, 0, 0, 0, 255, 0,
    ]);
    expect(Array.from(await inflateBytes(idxDecoded?.smask?.data ?? new Uint8Array(0)))).toEqual([120, 255]);

    // 16-bit PNGs for colorType 0 (gray), 4 (gray+alpha), 2 (RGB), 6 (RGBA)
    const g16 = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(1, 1, 16, 0) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 0xab, 0xcd])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(g16?.data ?? new Uint8Array(0)))).toEqual([0xab]);

    const ga16 = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(1, 1, 16, 4) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 0x44, 0x00, 0x80, 0x00])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(ga16?.data ?? new Uint8Array(0)))).toEqual([0x44]);
    expect(Array.from(await inflateBytes(ga16?.smask?.data ?? new Uint8Array(0)))).toEqual([0x80]);

    const rgb16 = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(1, 1, 16, 2) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 10, 0, 20, 0, 30, 0])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(rgb16?.data ?? new Uint8Array(0)))).toEqual([10, 20, 30]);

    const rgba16 = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(1, 1, 16, 6) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 10, 0, 20, 0, 30, 0, 50, 0])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(rgba16?.data ?? new Uint8Array(0)))).toEqual([10, 20, 30]);
    expect(Array.from(await inflateBytes(rgba16?.smask?.data ?? new Uint8Array(0)))).toEqual([50]);

    // Sub-8-bit grayscale (bitDepth 1)
    const gray1Bit = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(2, 1, 1, 0) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([0, 0x80])) }, // px0=1->255, px1=0->0
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(gray1Bit?.data ?? new Uint8Array(0)))).toEqual([255, 0]);

    // Multi-row PNG software-unfilter coverage (use colorType 4 Gray+Alpha so PNG predictor passthrough is bypassed):
    // 3x2 Gray+Alpha (bpp=2, stride=6) exercising filter 2 (y=0 & y>0), filter 3 (y=0 & y>0), filter 4 Paeth (y=0 & y>0 hitting a, b, c)
    const filter2Rows = new Uint8Array([2, 10, 200, 40, 200, 70, 200, 2, 1, 0, 4, 0, 7, 0]);
    const f2Png = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(3, 2, 8, 4) },
        { type: 'IDAT', data: await deflateBytes(filter2Rows) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(Array.from(await inflateBytes(f2Png?.data ?? new Uint8Array(0)))).toEqual([
      10, 40, 70, 11, 44, 77,
    ]);

    const filter3Rows = new Uint8Array([3, 10, 200, 10, 0, 10, 0, 3, 2, 0, 1, 0, 4, 0]);
    const f3Png = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(3, 2, 8, 4) },
        { type: 'IDAT', data: await deflateBytes(filter3Rows) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(f3Png?.width).toBe(3);

    // Filter 4 (Paeth): row 0 exercises headLimit + left; row 1 pixels choose a, b, and c predictors
    const filter4Rows = new Uint8Array([4, 100, 200, 0, 0, 100, 0, 4, 10, 0, 5, 0, 5, 0]);
    const f4Png = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(3, 2, 8, 4) },
        { type: 'IDAT', data: await deflateBytes(filter4Rows) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(f4Png?.height).toBe(2);

    // Invalid PNG filter type 5 (use colorType 4 so unfilterPngScanlines runs), bad signature, short buffer, bad IHDR length, zero width, interlaced, truncated chunk
    const badFilter = await decodePngImage(
      makeCustomPng([
        { type: 'IHDR', data: makeIhdr(1, 1, 8, 4) },
        { type: 'IDAT', data: await deflateBytes(new Uint8Array([5, 0, 200])) },
        { type: 'IEND', data: new Uint8Array(0) },
      ])
    );
    expect(badFilter).toBeNull();
    expect(await decodePngImage(new Uint8Array(10))).toBeNull();
    expect(await decodePngImage(new Uint8Array(40))).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: new Uint8Array(12) },
          { type: 'IEND', data: new Uint8Array(0) },
        ])
      )
    ).toBeNull();
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: makeIhdr(0, 1, 8, 2) },
          { type: 'IEND', data: new Uint8Array(0) },
        ])
      )
    ).toBeNull();
    const interlacedIhdr = makeIhdr(1, 1, 8, 2);
    interlacedIhdr[12] = 1;
    expect(
      await decodePngImage(
        makeCustomPng([
          { type: 'IHDR', data: interlacedIhdr },
          { type: 'IEND', data: new Uint8Array(0) },
        ])
      )
    ).toBeNull();
    const truncatedChunk = makeCustomPng([{ type: 'IHDR', data: makeIhdr(1, 1, 8, 2) }]).slice(0, 34);
    expect(await decodePngImage(truncatedChunk)).toBeNull();
  });
});
