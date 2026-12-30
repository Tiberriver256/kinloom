import { asRevisionId, type EntityReadStore } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { sha256Hex } from '../crypto.js';
import { createKinloomServer, createWorkersObservabilityPlugin, signSessionToken } from '../index.js';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import { computeCrc32, stripImageMetadata } from './imageMetadataStripper.js';
import {
  findMediaBlobsLinkedToLiving,
  MediaService,
  type MediaUploadRejectionInfo,
  parseHttpByteRangeSpec,
} from './mediaService.js';
import { WikiWriteService } from './wikiWriteService.js';

const ORIGIN = CONTRACT_TEST_ORIGIN;

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function ascii(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

function u16LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
}

function u16BE(v: number): Uint8Array {
  return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
}

function u32BE(v: number): Uint8Array {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}

function u32LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([0xff, marker]), u16BE(payload.byteLength + 2), payload);
}

function buildJpegWithExifOrientation(orientation: number, gpsCanary: string): Uint8Array<ArrayBuffer> {
  // Little-endian TIFF EXIF with IFD0 tag 0x0112 (Orientation) followed by GPS/camera PII canaries
  const tiffHeader = concatBytes(ascii('II'), u16LE(0x002a), u32LE(8));
  const ifd0Entry = concatBytes(u16LE(0x0112), u16LE(3), u32LE(1), u16LE(orientation), u16LE(0));
  const ifd0 = concatBytes(u16LE(1), ifd0Entry, u32LE(0));
  const exifPayload = concatBytes(
    ascii('Exif\0\0'),
    tiffHeader,
    ifd0,
    ascii(`CAMERA_MAKE_CANARY:${gpsCanary}`)
  );

  const jfif = jpegSegment(0xe0, concatBytes(ascii('JFIF\0'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0])));
  const exif = jpegSegment(0xe1, exifPayload);
  const xmp = jpegSegment(
    0xe1,
    ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMP_PORTRAIT_CANARY</x:xmpmeta>')
  );
  const iptc = jpegSegment(0xed, ascii('Photoshop 3.0\0IPTC_PORTRAIT_CANARY'));
  const comment = jpegSegment(0xfe, ascii('COMMENT_PORTRAIT_CANARY'));
  const sof0 = jpegSegment(
    0xc0,
    concatBytes(new Uint8Array([8]), u16BE(480), u16BE(640), new Uint8Array([1, 1, 0x11, 0]))
  );
  const sos = concatBytes(
    jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])),
    new Uint8Array([0x12, 0x34, 0x56, 0xff, 0xd9])
  );
  return concatBytes(new Uint8Array([0xff, 0xd8]), jfif, exif, xmp, iptc, comment, sof0, sos);
}

function buildJpegWithExifMarker(canary: string): Uint8Array<ArrayBuffer> {
  const jfif = jpegSegment(0xe0, concatBytes(ascii('JFIF\0'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0])));
  const exif = jpegSegment(0xe1, concatBytes(ascii('Exif\0\0'), ascii(canary)));
  const xmp = jpegSegment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMP_CANARY</x:xmpmeta>'));
  const iptc = jpegSegment(0xed, ascii('Photoshop 3.0\0IPTC_CANARY'));
  const comment = jpegSegment(0xfe, ascii('COMMENT_CANARY'));
  const sof0 = jpegSegment(
    0xc0,
    concatBytes(new Uint8Array([8]), u16BE(64), u16BE(64), new Uint8Array([1, 1, 0x11, 0]))
  );
  const sos = concatBytes(
    jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])),
    new Uint8Array([0x12, 0x34, 0x56, 0xff, 0xd9])
  );
  return concatBytes(new Uint8Array([0xff, 0xd8]), jfif, exif, xmp, iptc, comment, sof0, sos);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = concatBytes(ascii(type), data);
  return concatBytes(u32BE(data.byteLength), body, u32BE(computeCrc32(body)));
}

function buildPngWithMetadata(exifMarker: string, textMarker: string): Uint8Array<ArrayBuffer> {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = pngChunk('IHDR', concatBytes(u32BE(16), u32BE(16), new Uint8Array([8, 2, 0, 0, 0])));
  const exif = pngChunk('eXIf', ascii(exifMarker));
  const text = pngChunk('tEXt', ascii(`Author\0${textMarker}`));
  const idat = pngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = pngChunk('IEND', new Uint8Array(0));
  return concatBytes(sig, ihdr, exif, text, idat, iend);
}

function riffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const pad = payload.byteLength % 2 === 1 ? new Uint8Array([0]) : new Uint8Array(0);
  return concatBytes(ascii(fourCC), u32LE(payload.byteLength), payload, pad);
}

function buildWebpWithMetadata(exifMarker: string, xmpMarker: string): Uint8Array<ArrayBuffer> {
  const vp8xPayload = new Uint8Array([
    0x08 | 0x04, // EXIF + XMP flags
    0,
    0,
    0,
    99,
    0,
    0,
    79,
    0,
    0,
  ]);
  const vp8Payload = new Uint8Array([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, 100, 0, 80, 0, 0xaa]);
  const body = concatBytes(
    ascii('WEBP'),
    riffChunk('VP8X', vp8xPayload),
    riffChunk('VP8 ', vp8Payload),
    riffChunk('EXIF', ascii(exifMarker)),
    riffChunk('XMP ', ascii(xmpMarker))
  );
  return concatBytes(ascii('RIFF'), u32LE(body.byteLength), body);
}

async function setupServerWithEditor() {
  const siteConfig = createSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig);
  await ports.repository.upsertUser({
    email: 'editor@example.com',
    display_name: 'Sidney Jones',
    role: 'editor',
    added_by: 'bootstrap',
    added_at: ports.clock.nowIso(),
    last_login_at: ports.clock.nowIso(),
  });
  const server = createKinloomServer({
    siteConfig,
    sessionSecret: CONTRACT_SESSION_SECRET,
    ports,
  });
  const token = await signSessionToken({
    secret: CONTRACT_SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 86_400,
    payload: {
      kind: 'user',
      email: 'editor@example.com',
      display_name: 'Sidney Jones',
      role: 'editor',
    },
  });
  return {
    server,
    ports,
    siteConfig,
    editorCookie: `__Host-kinloom_session=${token}`,
  };
}

describe('MediaService core upload EXIF/metadata stripping', () => {
  it('strips JPEG APP1 EXIF, XMP, IPTC, and COM metadata on POST /api/media/upload and serves stripped bytes on GET /media/<sha256>.jpg', async () => {
    const { server, editorCookie } = await setupServerWithEditor();
    const MARKER = 'CANARY_EXIF_GPS_MARKER_12345';
    const rawJpeg = buildJpegWithExifMarker(MARKER);

    const form = new FormData();
    form.append('file', new File([rawJpeg], 'family-photo.jpg', { type: 'image/jpeg' }));
    form.append(
      'metadata',
      JSON.stringify({
        title: 'Porch portrait',
        caption: 'Synthetic family photo',
        kind: 'family_photo',
      })
    );
    form.append('summary', 'addition: Upload family photo');

    const uploadRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: form,
      })
    );
    expect(uploadRes.status).toBe(201);
    const payload = (await uploadRes.json()) as { url: string };
    expect(payload.url).toMatch(/^\/media\/[0-9a-f]{64}\.jpg$/);

    const downloadRes = await server.fetch(
      new Request(`${ORIGIN}${payload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(downloadRes.status).toBe(200);
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
    const text = new TextDecoder('latin1').decode(downloaded);

    expect(text).not.toContain(MARKER);
    expect(text).not.toContain('XMP_CANARY');
    expect(text).not.toContain('IPTC_CANARY');
    expect(text).not.toContain('COMMENT_CANARY');
    expect(text).toContain('JFIF');
    expect(downloaded.byteLength).toBeLessThan(rawJpeg.byteLength);

    const expectedHash = await sha256Hex(downloaded);
    expect(payload.url).toBe(`/media/${expectedHash}.jpg`);
  });

  it('preserves EXIF Orientation: 6 for portrait JPEGs while stripping GPS, camera, XMP, IPTC, and COM metadata idempotently', async () => {
    const { server, editorCookie } = await setupServerWithEditor();
    const GPS_CANARY = 'GPS_LAT_40_7128_LON_74_0060';
    const rawPortrait = buildJpegWithExifOrientation(6, GPS_CANARY);

    const form = new FormData();
    form.append('file', new File([rawPortrait], 'portrait-smartphone.jpg', { type: 'image/jpeg' }));
    form.append(
      'metadata',
      JSON.stringify({
        title: 'Portrait smartphone photo',
        caption: 'Rotated portrait upload',
        kind: 'family_photo',
      })
    );
    form.append('summary', 'addition: Upload portrait JPEG');

    const uploadRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: form,
      })
    );
    expect(uploadRes.status).toBe(201);
    const payload = (await uploadRes.json()) as { url: string };
    expect(payload.url).toMatch(/^\/media\/[0-9a-f]{64}\.jpg$/);

    const downloadRes = await server.fetch(
      new Request(`${ORIGIN}${payload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(downloadRes.status).toBe(200);
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
    const text = new TextDecoder('latin1').decode(downloaded);

    // All PII and non-orientation metadata are stripped
    expect(text).not.toContain(GPS_CANARY);
    expect(text).not.toContain('CAMERA_MAKE_CANARY');
    expect(text).not.toContain('XMP_PORTRAIT_CANARY');
    expect(text).not.toContain('IPTC_PORTRAIT_CANARY');
    expect(text).not.toContain('COMMENT_PORTRAIT_CANARY');
    expect(text).toContain('JFIF');

    // Minimal 36-byte APP1 Exif segment immediately follows SOI (FF D8) and preserves Orientation: 6
    expect(downloaded[0]).toBe(0xff);
    expect(downloaded[1]).toBe(0xd8);
    expect(downloaded[2]).toBe(0xff);
    expect(downloaded[3]).toBe(0xe1);
    expect((downloaded[4]! << 8) | downloaded[5]!).toBe(34);

    // Re-stripping with preserveOrientation is idempotent and yields Orientation: 6
    const reStripped = stripImageMetadata(downloaded, 'image/jpeg', { preserveOrientation: true });
    expect(reStripped.orientation).toBe(6);
    expect(reStripped.strippedMetadataBytes).toBe(0);
    expect(reStripped.bytes).toEqual(downloaded);

    const expectedHash = await sha256Hex(downloaded);
    expect(payload.url).toBe(`/media/${expectedHash}.jpg`);

    // Upright JPEG (Orientation: 1) omits APP1 completely
    const rawUpright = buildJpegWithExifOrientation(1, 'GPS_UPRIGHT_CANARY');
    const uprightForm = new FormData();
    uprightForm.append('file', new File([rawUpright], 'upright.jpg', { type: 'image/jpeg' }));
    uprightForm.append('metadata', JSON.stringify({ caption: 'Upright photo', kind: 'family_photo' }));
    uprightForm.append('summary', 'addition: Upload upright JPEG');

    const uprightUpload = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: uprightForm,
      })
    );
    expect(uprightUpload.status).toBe(201);
    const uprightPayload = (await uprightUpload.json()) as { url: string };
    const uprightDownload = await server.fetch(
      new Request(`${ORIGIN}${uprightPayload.url}`, { headers: { cookie: editorCookie } })
    );
    const uprightBytes = new Uint8Array(await uprightDownload.arrayBuffer());
    const uprightText = new TextDecoder('latin1').decode(uprightBytes);
    expect(uprightText).not.toContain('GPS_UPRIGHT_CANARY');
    expect(uprightText).not.toContain('Exif\0\0');
  });

  it('strips PNG eXIf and tEXt metadata on POST /api/media/upload and serves stripped bytes on GET /media/<sha256>.png', async () => {
    const { server, editorCookie } = await setupServerWithEditor();
    const rawPng = buildPngWithMetadata('PNG_EXIF_GPS_CANARY', 'PNG_TEXT_OPERATOR_CANARY');

    const form = new FormData();
    form.append('file', new File([rawPng], 'scan.png', { type: 'image/png' }));
    form.append('metadata', JSON.stringify({ caption: 'Scanned letter', kind: 'document_scan' }));
    form.append('summary', 'addition: Upload PNG scan');

    const uploadRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: form,
      })
    );
    expect(uploadRes.status).toBe(201);
    const payload = (await uploadRes.json()) as { url: string };
    expect(payload.url).toMatch(/^\/media\/[0-9a-f]{64}\.png$/);

    const downloadRes = await server.fetch(
      new Request(`${ORIGIN}${payload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(downloadRes.status).toBe(200);
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
    const text = new TextDecoder('latin1').decode(downloaded);

    expect(text).not.toContain('PNG_EXIF_GPS_CANARY');
    expect(text).not.toContain('PNG_TEXT_OPERATOR_CANARY');
    expect(text).toContain('IHDR');
    expect(text).toContain('IDAT');
    expect(text).toContain('IEND');

    const expectedHash = await sha256Hex(downloaded);
    expect(payload.url).toBe(`/media/${expectedHash}.png`);
  });

  it('strips WebP EXIF and XMP metadata on POST /api/media/upload and serves stripped bytes on GET /media/<sha256>.webp', async () => {
    const { server, editorCookie } = await setupServerWithEditor();
    const rawWebp = buildWebpWithMetadata('WEBP_EXIF_GPS_CANARY', '<x:xmpmeta>WEBP_XMP_CANARY</x:xmpmeta>');

    const form = new FormData();
    form.append('file', new File([rawWebp], 'photo.webp', { type: 'image/webp' }));
    form.append('metadata', JSON.stringify({ caption: 'WebP photo', kind: 'family_photo' }));
    form.append('summary', 'addition: Upload WebP photo');

    const uploadRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: form,
      })
    );
    expect(uploadRes.status).toBe(201);
    const payload = (await uploadRes.json()) as { url: string };
    expect(payload.url).toMatch(/^\/media\/[0-9a-f]{64}\.webp$/);

    const downloadRes = await server.fetch(
      new Request(`${ORIGIN}${payload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(downloadRes.status).toBe(200);
    const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
    const text = new TextDecoder('latin1').decode(downloaded);

    expect(text).not.toContain('WEBP_EXIF_GPS_CANARY');
    expect(text).not.toContain('WEBP_XMP_CANARY');
    expect(downloaded[20]! & (0x08 | 0x04)).toBe(0);

    const expectedHash = await sha256Hex(downloaded);
    expect(payload.url).toBe(`/media/${expectedHash}.webp`);
  });

  it('deduplicates identical image content even when uploaded with different EXIF metadata', async () => {
    const { ports, siteConfig } = await setupServerWithEditor();
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
    });
    const mediaService = new MediaService({
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
    });
    const author = {
      author_id: 'editor@example.com',
      author_name: 'Sidney Jones',
      author_type: 'human' as const,
    };

    const first = await mediaService.uploadMedia({
      bytes: buildJpegWithExifMarker('GPS_LOCATION_A_11111'),
      contentType: 'image/jpeg',
      metadata: { id: 'med_exif_dedup_1', kind: 'family_photo', caption: 'Copy A' },
      summary: 'Upload copy A',
      author,
    });
    const second = await mediaService.uploadMedia({
      bytes: buildJpegWithExifMarker('GPS_LOCATION_B_99999_LONGER'),
      contentType: 'image/jpeg',
      metadata: { id: 'med_exif_dedup_2', kind: 'family_photo', caption: 'Copy B' },
      summary: 'Upload copy B',
      author,
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(first.url).toBe(second.url);
    expect(ports.mediaStore.putCount).toBe(1);
  });

  it('rejects malformed JPEG, PNG, and WebP containers with HTTP 415 and reports magic_bytes_mismatch', async () => {
    const { server, ports, siteConfig, editorCookie } = await setupServerWithEditor();

    const malformedCases: ReadonlyArray<{
      readonly name: string;
      readonly mime: string;
      readonly bytes: Uint8Array<ArrayBuffer>;
    }> = [
      {
        name: 'truncated.jpg',
        mime: 'image/jpeg',
        // Passes 3-byte JPEG magic check (FF D8 FF), truncated APP1 segment length
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x01]),
      },
      {
        name: 'truncated.png',
        mime: 'image/png',
        // Passes 8-byte PNG signature check, truncated chunk header
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]),
      },
      {
        name: 'truncated.webp',
        mime: 'image/webp',
        // Passes 12-byte RIFF....WEBP check, truncated VP8 chunk payload
        bytes: concatBytes(ascii('RIFF'), u32LE(40), ascii('WEBP'), ascii('VP8 '), u32LE(999)),
      },
    ];

    for (const testCase of malformedCases) {
      const form = new FormData();
      form.append('file', new File([testCase.bytes], testCase.name, { type: testCase.mime }));
      form.append('metadata', JSON.stringify({ caption: 'Corrupt image', kind: 'family_photo' }));
      form.append('summary', `addition: Upload ${testCase.name}`);

      const res = await server.fetch(
        new Request(`${ORIGIN}/api/media/upload`, {
          method: 'POST',
          headers: { cookie: editorCookie, origin: ORIGIN },
          body: form,
        })
      );
      expect(res.status).toBe(415);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
    expect(ports.mediaStore.putCount).toBe(0);

    // Direct MediaService call verifies onUploadRejected receives magic_bytes_mismatch
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
    });
    const mediaService = new MediaService({
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
    });
    const rejections: MediaUploadRejectionInfo[] = [];

    await expect(
      mediaService.uploadMedia({
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x01]),
        contentType: 'image/jpeg',
        metadata: { kind: 'family_photo', caption: 'Malformed JPEG' },
        summary: 'Upload malformed JPEG',
        author: {
          author_id: 'editor@example.com',
          author_name: 'Sidney Jones',
          author_type: 'human',
        },
        onUploadRejected: (info) => {
          rejections.push(info);
        },
      })
    ).rejects.toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    expect(rejections).toEqual([
      {
        reason: 'magic_bytes_mismatch',
        status: 415,
        contentType: 'image/jpeg',
        sizeBytes: 7,
      },
    ]);
  });

  it('preserves raw bytes unchanged for non-strippable MIME types such as PDF and audio', async () => {
    const { server, editorCookie } = await setupServerWithEditor();

    const pdfBytes = ascii('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    const pdfForm = new FormData();
    pdfForm.append('file', new File([pdfBytes], 'record.pdf', { type: 'application/pdf' }));
    pdfForm.append('metadata', JSON.stringify({ caption: 'Census record', kind: 'document_scan' }));
    pdfForm.append('summary', 'addition: Upload PDF');

    const pdfUpload = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: pdfForm,
      })
    );
    expect(pdfUpload.status).toBe(201);
    const pdfPayload = (await pdfUpload.json()) as { url: string };
    const pdfDownload = await server.fetch(
      new Request(`${ORIGIN}${pdfPayload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(pdfDownload.status).toBe(200);
    expect(new Uint8Array(await pdfDownload.arrayBuffer())).toEqual(pdfBytes);

    const audioBytes = ascii('ID3\x03\x00\x00\x00\x00\x00\x00RAW_AUDIO_BYTES');
    const audioForm = new FormData();
    audioForm.append('file', new File([audioBytes], 'oral-history.mp3', { type: 'audio/mpeg' }));
    audioForm.append(
      'metadata',
      JSON.stringify({ caption: 'Oral history clip', kind: 'audio_oral_history', duration_seconds: 12 })
    );
    audioForm.append('summary', 'addition: Upload audio oral history');

    const audioUpload = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN },
        body: audioForm,
      })
    );
    expect(audioUpload.status).toBe(201);
    const audioPayload = (await audioUpload.json()) as { url: string };
    const audioDownload = await server.fetch(
      new Request(`${ORIGIN}${audioPayload.url}`, { headers: { cookie: editorCookie } })
    );
    expect(audioDownload.status).toBe(200);
    expect(new Uint8Array(await audioDownload.arrayBuffer())).toEqual(audioBytes);
  });

  it('cleans up newly uploaded blobs on commit failure while preserving deduplicated blobs and surfacing original errors', async () => {
    const { ports, siteConfig } = await setupServerWithEditor();
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
    });
    const mediaService = new MediaService({
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
    });
    const author = {
      author_id: 'editor@example.test',
      author_name: 'Editor Alder',
      author_type: 'human' as const,
    };

    // 1. Seed a first media item with explicit id and PDF A bytes
    const pdfA = ascii('%PDF-1.4\n1 0 obj\n<< /Info (A) >>\nendobj\n%%EOF\n');
    const first = await mediaService.uploadMedia({
      bytes: pdfA,
      contentType: 'application/pdf',
      metadata: { id: 'med_existing_1', kind: 'document_scan', caption: 'Existing deed A' },
      summary: 'addition: Seed existing deed A',
      changeKind: 'addition',
      author,
    });
    const keyA = first.url.slice(1);
    expect((await ports.mediaStore.head(keyA)).exists).toBe(true);

    // 2. Upload distinct PDF B with conflicting id -> 409 ENTITY_EXISTS and newly put blob B is deleted
    const pdfB = ascii('%PDF-1.4\n1 0 obj\n<< /Info (B) >>\nendobj\n%%EOF\n');
    const keyB = `media/${await sha256Hex(pdfB)}.pdf`;
    await expect(
      mediaService.uploadMedia({
        bytes: pdfB,
        contentType: 'application/pdf',
        metadata: { id: 'med_existing_1', kind: 'document_scan', caption: 'Conflicting deed B' },
        summary: 'addition: Attempt conflicting deed B',
        changeKind: 'addition',
        author,
      })
    ).rejects.toMatchObject({ status: 409, code: 'ENTITY_EXISTS' });
    expect((await ports.mediaStore.head(keyB)).exists).toBe(false);

    // 3. Re-upload identical PDF A (deduplicated) with conflicting id -> 409 ENTITY_EXISTS and existing blob A is preserved
    await expect(
      mediaService.uploadMedia({
        bytes: pdfA,
        contentType: 'application/pdf',
        metadata: { id: 'med_existing_1', kind: 'document_scan', caption: 'Duplicate blob conflict' },
        summary: 'addition: Attempt duplicate blob conflict',
        changeKind: 'addition',
        author,
      })
    ).rejects.toMatchObject({ status: 409, code: 'ENTITY_EXISTS' });
    expect((await ports.mediaStore.head(keyA)).exists).toBe(true);

    // 4. If mediaStore.delete throws during cleanup, the original 409 error is still surfaced
    const failingDeleteMediaService = new MediaService({
      repository: ports.repository,
      mediaStore: {
        head: (key) => ports.mediaStore.head(key),
        get: (key, opts) => ports.mediaStore.get(key, opts),
        put: (params) => ports.mediaStore.put(params),
        async delete() {
          throw new Error('R2 delete transient outage');
        },
      },
      wikiWriteService,
      siteConfig,
    });
    const pdfC = ascii('%PDF-1.4\n1 0 obj\n<< /Info (C) >>\nendobj\n%%EOF\n');
    await expect(
      failingDeleteMediaService.uploadMedia({
        bytes: pdfC,
        contentType: 'application/pdf',
        metadata: { id: 'med_existing_1', kind: 'document_scan', caption: 'Cleanup error check' },
        summary: 'addition: Attempt cleanup error check',
        changeKind: 'addition',
        author,
      })
    ).rejects.toMatchObject({ status: 409, code: 'ENTITY_EXISTS' });
  });

  it('supports single-RPC ranged GET, HEAD, canonical SHA-256 If-None-Match 304, living-privacy 404 precedence, and split d1/r2 Server-Timing', async () => {
    // Pure syntactic range parser checks
    expect(parseHttpByteRangeSpec('bytes=0-1023')).toEqual({ offset: 0, length: 1024 });
    expect(parseHttpByteRangeSpec('bytes=50-')).toEqual({ offset: 50 });
    expect(parseHttpByteRangeSpec('bytes=-64')).toEqual({ suffix: 64 });
    expect(parseHttpByteRangeSpec('bytes=-0')).toBeNull();
    expect(parseHttpByteRangeSpec('bytes=20-10')).toBeNull();
    expect(parseHttpByteRangeSpec('bytes=0-1,2-3')).toBeNull();
    expect(parseHttpByteRangeSpec('items=0-5')).toBeNull();
    expect(parseHttpByteRangeSpec('bytes=bad')).toBeNull();

    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'editor@example.com',
      display_name: 'Sidney Jones',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: ports.clock.nowIso(),
    });

    // Seed a living person + living-linked media blob, plus a non-living blob
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'editor@example.com', author_name: 'Sidney Jones', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living_media_test',
          expected_parent_revision_id: null,
          summary: 'Seed living person for media fence test',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_living_media_test',
            slug: 'living-media-test',
            full_name: 'Living Person',
            given_name: 'Living',
            surname: 'Person',
            is_living: true,
            birth_edtf: '1995-01-01',
            death_edtf: '',
            portrait_url: '/media/living-secret.bin',
          },
        },
      ],
    });

    const publicBytes = ascii('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const publicSha = await sha256Hex(publicBytes);
    const publicKey = `media/${publicSha}.bin`;
    await ports.mediaStore.put({
      key: publicKey,
      body: publicBytes,
      contentType: 'application/octet-stream',
      sha256: publicSha,
    });
    const livingBytes = ascii('PRIVATE_LIVING_PORTRAIT_BYTES');
    const livingSha = await sha256Hex(livingBytes);
    await ports.mediaStore.put({
      key: 'media/living-secret.bin',
      body: livingBytes,
      contentType: 'application/octet-stream',
      sha256: livingSha,
    });

    let headCount = 0;
    let getCount = 0;
    const countedMediaStore = {
      adapterKind: 'in-memory',
      head: (k: string) => {
        headCount += 1;
        return ports.mediaStore.head(k);
      },
      put: (p: Parameters<typeof ports.mediaStore.put>[0]) => ports.mediaStore.put(p),
      get: (k: string, o?: Parameters<typeof ports.mediaStore.get>[1]) => {
        getCount += 1;
        return ports.mediaStore.get(k, o);
      },
      delete: (k: string) => ports.mediaStore.delete(k),
    };

    const server = createKinloomServer({
      siteConfig,
      sessionSecret: CONTRACT_SESSION_SECRET,
      ports: {
        ...ports,
        mediaStore: countedMediaStore,
        plugins: [
          createWorkersObservabilityPlugin({
            enabled: true,
            emitServerTiming: true,
            sink: () => {},
          }),
        ],
      },
    });
    const token = await signSessionToken({
      secret: CONTRACT_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 86_400,
      payload: {
        kind: 'user',
        email: 'editor@example.com',
        display_name: 'Sidney Jones',
        role: 'editor',
      },
    });
    const cookie = `__Host-kinloom_session=${token}`;

    // 1. Single-RPC ranged GET: 0 head() calls, 1 get() call, split d1 + r2 Server-Timing
    const rangeRes = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        headers: { cookie, range: 'bytes=10-19' },
      })
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 10-19/${publicBytes.byteLength}`);
    expect(rangeRes.headers.get('etag')).toBe(`"${publicSha}"`);
    expect(await rangeRes.text()).toBe('ABCDEFGHIJ');
    expect(headCount).toBe(0);
    expect(getCount).toBe(1);
    const rangeTiming = rangeRes.headers.get('server-timing') ?? '';
    expect(rangeTiming).toContain('d1;dur=');
    expect(rangeTiming).toContain('r2;dur=');

    // 2. HEAD /media/* returns 200 with metadata headers and empty body (no get() call)
    const headRes = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        method: 'HEAD',
        headers: { cookie },
      })
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe(String(publicBytes.byteLength));
    expect(headRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');
    expect(headRes.headers.get('etag')).toBe(`"${publicSha}"`);
    expect(headRes.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    expect(getCount).toBe(1);
    const headTiming = headRes.headers.get('server-timing') ?? '';
    expect(headTiming).toContain('d1;dur=');
    expect(headTiming).toContain('r2;dur=');

    // 3. Ranged HEAD returns 206 and invalid ranged HEAD returns 416
    const rangedHead = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        method: 'HEAD',
        headers: { cookie, range: 'bytes=0-4' },
      })
    );
    expect(rangedHead.status).toBe(206);
    expect(rangedHead.headers.get('content-range')).toBe(`bytes 0-4/${publicBytes.byteLength}`);
    expect(rangedHead.headers.get('content-length')).toBe('5');

    const badRangedHead = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        method: 'HEAD',
        headers: { cookie, range: 'bytes=999-1005' },
      })
    );
    expect(badRangedHead.status).toBe(416);
    expect(badRangedHead.headers.get('content-range')).toBe(`bytes */${publicBytes.byteLength}`);

    // 4. Matching If-None-Match returns 304 on GET and HEAD without reading body
    const get304 = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        headers: { cookie, 'if-none-match': `"${publicSha}"` },
      })
    );
    expect(get304.status).toBe(304);
    expect(get304.headers.get('etag')).toBe(`"${publicSha}"`);
    expect(getCount).toBe(1);

    const head304 = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        method: 'HEAD',
        headers: { cookie, 'if-none-match': `W/"${publicSha}"` },
      })
    );
    expect(head304.status).toBe(304);

    // Non-matching If-None-Match serves 200
    const getMismatch = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, {
        headers: { cookie, 'if-none-match': '"stale-etag"' },
      })
    );
    expect(getMismatch.status).toBe(200);
    expect(getCount).toBe(2);

    // 5. Living-person privacy fence ALWAYS returns 404 BEFORE 200/206/304/416
    const livingCases: Array<{ method: string; headers: Record<string, string> }> = [
      { method: 'GET', headers: { cookie } },
      { method: 'GET', headers: { cookie, range: 'bytes=0-5' } },
      { method: 'GET', headers: { cookie, range: 'bytes=999-1005' } },
      { method: 'GET', headers: { cookie, 'if-none-match': `"${livingSha}"` } },
      { method: 'HEAD', headers: { cookie } },
      { method: 'HEAD', headers: { cookie, 'if-none-match': `"${livingSha}"` } },
    ];
    for (const c of livingCases) {
      const res = await server.fetch(
        new Request(`${ORIGIN}/media/living-secret.bin`, {
          method: c.method,
          headers: c.headers,
        })
      );
      expect(res.status).toBe(404);
    }

    // 6. HEAD ?download=1 sets content-disposition; missing media on HEAD and conditional GET -> 404
    const headDownload = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}?download=1&filename=archive-clip.bin`, {
        method: 'HEAD',
        headers: { cookie },
      })
    );
    expect(headDownload.status).toBe(200);
    expect(headDownload.headers.get('content-disposition')).toBe('attachment; filename="archive-clip.bin"');

    const headMissing = await server.fetch(
      new Request(`${ORIGIN}/media/absent.bin`, { method: 'HEAD', headers: { cookie } })
    );
    expect(headMissing.status).toBe(404);

    const conditionalMissing = await server.fetch(
      new Request(`${ORIGIN}/media/absent.bin`, {
        headers: { cookie, 'if-none-match': '"any"' },
      })
    );
    expect(conditionalMissing.status).toBe(404);

    // Malformed Range header on missing object -> 404; on existing object -> 416 with total
    const badRangeMissing = await server.fetch(
      new Request(`${ORIGIN}/media/absent.bin`, { headers: { cookie, range: 'bytes=bad' } })
    );
    expect(badRangeMissing.status).toBe(404);
    const badRangeExisting = await server.fetch(
      new Request(`${ORIGIN}/${publicKey}`, { headers: { cookie, range: 'bytes=20-10' } })
    );
    expect(badRangeExisting.status).toBe(416);
    expect(badRangeExisting.headers.get('content-range')).toBe(`bytes */${publicBytes.byteLength}`);

    // 7. Minimal MediaStore stub edge cases: head() without sha256/etag falls back to object etag for 304,
    //    legacy ranged get() without object.range validates via head(), and genuine 500 propagates
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
    });
    let stubHeadMode: 'ok' | 'missing' | 'no_size' = 'ok';
    let stubThrowGet = false;
    const minimalStubService = new MediaService({
      repository: ports.repository,
      wikiWriteService,
      siteConfig,
      mediaStore: {
        async head() {
          if (stubHeadMode === 'missing') {
            return { exists: false };
          }
          if (stubHeadMode === 'no_size') {
            return { exists: true };
          }
          return { exists: true, sizeBytes: 4, contentType: 'application/octet-stream' };
        },
        async put() {},
        async get(key) {
          if (stubThrowGet) {
            throw new Error('Synthetic R2 500');
          }
          return {
            key,
            contentType: 'application/octet-stream',
            sizeBytes: 4,
            etag: '"legacy-etag"',
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3, 4]));
                controller.close();
              },
            }),
          };
        },
      },
    });
    const fallback304 = await minimalStubService.getMediaForHttp({
      key: 'stub.bin',
      rangeHeader: null,
      ifNoneMatch: '"legacy-etag"',
    });
    expect(fallback304).toEqual({ status: 304, etag: '"legacy-etag"' });

    stubHeadMode = 'no_size';
    await expect(
      minimalStubService.headMedia({ key: 'stub.bin', rangeHeader: 'bytes=0-1' })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      minimalStubService.getMedia({ key: 'stub.bin', rangeHeader: 'bytes=0-1' })
    ).rejects.toMatchObject({ status: 404 });

    stubHeadMode = 'ok';
    await expect(
      minimalStubService.getMedia({ key: 'stub.bin', rangeHeader: 'bytes=99-100' })
    ).rejects.toMatchObject({ status: 416 });

    stubThrowGet = true;
    await expect(minimalStubService.getMedia({ key: 'stub.bin', rangeHeader: 'bytes=0-1' })).rejects.toThrow(
      'Synthetic R2 500'
    );
  });

  it('findMediaBlobsLinkedToLiving uses batch lookup when available and falls back safely for InMemory and minimal stubs', async () => {
    // 1. Batch delegation when repository implements findMediaUrlsLinkedToLiving
    const batchSpy = vi.fn(async (urls: readonly string[]) => {
      return new Set(urls.filter((u) => u.includes('living')));
    });
    const batchRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      findMediaUrlsLinkedToLiving: batchSpy,
      loadActiveSnapshot: async () => ({ head_revision_id: asRevisionId(1), entities: [], kinship: [] }),
    };
    const batchResult = await findMediaBlobsLinkedToLiving(batchRepo, [
      '/media/living-a.jpg',
      'media/living-a.jpg',
      'deceased-b.jpg',
    ]);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy).toHaveBeenCalledWith(['/media/living-a.jpg', '/media/deceased-b.jpg']);
    expect([...batchResult]).toEqual(['/media/living-a.jpg']);

    // 2. InMemoryEntityReadStore fallback (isMediaUrlLinkedToLivingPerson) resolves getLivingPersonIds once
    const { ports } = await setupServerWithEditor();
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'editor@example.com', author_name: 'Sidney Jones', author_type: 'human' },
      nowIso: '2026-06-01T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living-batch',
          slug: 'alex-garcia-batch',
          expected_parent_revision_id: null,
          summary: 'Create living person',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'p-living-batch',
            slug: 'alex-garcia-batch',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'direct',
            birth_edtf: '1995-01-01',
            death_edtf: '',
            portrait_url: '/media/living-portrait.jpg',
          },
        },
      ],
    });
    const getLivingSpy = vi.spyOn(ports.repository, 'getLivingPersonIds');
    const inMemResult = await findMediaBlobsLinkedToLiving(ports.repository, [
      '/media/living-portrait.jpg',
      '/media/safe-other.jpg',
    ]);
    expect(getLivingSpy).toHaveBeenCalledTimes(1);
    expect([...inMemResult]).toEqual(['/media/living-portrait.jpg']);

    // 3. Minimal EntityReadStore stub (snapshot scan fallback loads snapshot once and fails closed)
    let snapshotLoads = 0;
    const minimalRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      loadActiveSnapshot: async () => {
        snapshotLoads += 1;
        return {
          head_revision_id: asRevisionId(1),
          kinship: [],
          entities: [
            {
              entity_type: 'person',
              entity_id: 'p-living',
              slug: 'alex-garcia',
              current_revision_id: asRevisionId(1),
              has_primary_source: false,
              deleted_at: null,
              updated_at: '2026-06-01T12:00:00.000Z',
              data: { id: 'p-living', portrait_url: '/media/stub-portrait.jpg' },
            },
            {
              entity_type: 'media',
              entity_id: 'med-malformed',
              slug: null,
              current_revision_id: asRevisionId(1),
              has_primary_source: false,
              deleted_at: null,
              updated_at: '2026-06-01T12:00:00.000Z',
              data: { id: 'med-malformed', file: '/media/stub-malformed.mp3' },
            },
            {
              entity_type: 'event',
              entity_id: 'evt-living',
              slug: null,
              current_revision_id: asRevisionId(1),
              has_primary_source: false,
              deleted_at: null,
              updated_at: '2026-06-01T12:00:00.000Z',
              data: {
                id: 'evt-living',
                kind: 'other',
                title: 'Reunion',
                date_edtf: '2020',
                participants: [{ person_id: 'p-living', role: 'principal' }],
                photo_url: '/media/stub-event.jpg',
                sources: [],
              },
            },
          ],
        };
      },
    };
    const stubResult = await findMediaBlobsLinkedToLiving(minimalRepo, [
      '/media/stub-portrait.jpg',
      '/media/stub-malformed.mp3',
      '/media/stub-event.jpg',
      '/media/stub-safe.jpg',
    ]);
    expect(snapshotLoads).toBe(1);
    expect([...stubResult].sort()).toEqual([
      '/media/stub-event.jpg',
      '/media/stub-malformed.mp3',
      '/media/stub-portrait.jpg',
    ]);
  });

  it('findMediaBlobsLinkedToLiving fans out fallback checks with bounded concurrency and propagates errors cleanly', async () => {
    let activeByPerson = 0;
    let peakByPerson = 0;
    const urls = Array.from({ length: 20 }, (_, i) => `/media/item-${i + 1}.jpg`);
    const byPersonRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      loadActiveSnapshot: async () => ({ head_revision_id: asRevisionId(1), entities: [], kinship: [] }),
      isMediaUrlLinkedToLivingPerson: async (url) => {
        activeByPerson += 1;
        if (activeByPerson > peakByPerson) peakByPerson = activeByPerson;
        await new Promise((r) => setTimeout(r, 2));
        activeByPerson -= 1;
        return url.endsWith('3.jpg') || url.endsWith('17.jpg');
      },
    };
    const res1 = await findMediaBlobsLinkedToLiving(byPersonRepo, urls);
    expect([...res1].sort()).toEqual(['/media/item-13.jpg', '/media/item-17.jpg', '/media/item-3.jpg']);
    expect(peakByPerson).toBeGreaterThan(1);
    expect(peakByPerson).toBeLessThanOrEqual(8);

    // Propagates errors cleanly with zero unhandled rejections on isMediaUrlLinkedToLiving path
    let activeByUrl = 0;
    let peakByUrl = 0;
    const failingRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      loadActiveSnapshot: async () => ({ head_revision_id: asRevisionId(1), entities: [], kinship: [] }),
      isMediaUrlLinkedToLiving: async (url) => {
        activeByUrl += 1;
        if (activeByUrl > peakByUrl) peakByUrl = activeByUrl;
        await new Promise((r) => setTimeout(r, 2));
        activeByUrl -= 1;
        if (url === '/media/item-4.jpg') {
          throw new Error('D1 transient lookup failure');
        }
        return false;
      },
    };
    await expect(findMediaBlobsLinkedToLiving(failingRepo, urls)).rejects.toThrow(
      'D1 transient lookup failure'
    );
    expect(peakByUrl).toBeGreaterThan(1);
    expect(peakByUrl).toBeLessThanOrEqual(8);
  });

  it('enforces MIME-before-empty check order, exact MediaUploadRejectionInfo payloads, and preserveOrientation: true', async () => {
    const { ports, siteConfig } = await setupServerWithEditor();
    const smallLimitConfig = {
      ...siteConfig,
      wiki: {
        allowTalk: true,
        allowWatchlists: true,
        ...siteConfig.wiki,
        maxUploadBytes: 64,
      },
    };
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig: smallLimitConfig,
    });
    const mediaService = new MediaService({
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig: smallLimitConfig,
    });
    const author = {
      author_id: 'editor@example.com',
      author_name: 'Sidney Jones',
      author_type: 'human' as const,
    };
    const rejections: MediaUploadRejectionInfo[] = [];
    const onUploadRejected = (info: MediaUploadRejectionInfo) => {
      rejections.push(info);
    };

    // Empty file with unsupported MIME -> 415 unsupported_media_type (MIME checked before empty)
    await expect(
      mediaService.uploadMedia({
        bytes: new Uint8Array(0),
        contentType: 'IMAGE/SVG+XML; charset=utf-8',
        metadata: { kind: 'family_photo', caption: 'Empty SVG' },
        summary: 'addition: Upload empty SVG',
        author,
        onUploadRejected,
      })
    ).rejects.toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    // Empty file with allowed MIME -> 400 empty_file
    await expect(
      mediaService.uploadMedia({
        bytes: new Uint8Array(0),
        contentType: 'image/jpeg; charset=binary',
        metadata: { kind: 'family_photo', caption: 'Empty JPEG' },
        summary: 'addition: Upload empty JPEG',
        author,
        onUploadRejected,
      })
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Oversized file -> 413 file_too_large with maxBytes
    await expect(
      mediaService.uploadMedia({
        bytes: new Uint8Array(100).fill(0xff),
        contentType: 'image/jpeg',
        metadata: { kind: 'family_photo', caption: 'Oversized JPEG' },
        summary: 'addition: Upload oversized JPEG',
        author,
        onUploadRejected,
      })
    ).rejects.toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });

    // Spoofed magic bytes -> 415 magic_bytes_mismatch
    await expect(
      mediaService.uploadMedia({
        bytes: ascii('not-a-jpeg'),
        contentType: 'image/jpeg',
        metadata: { kind: 'family_photo', caption: 'Spoofed JPEG' },
        summary: 'addition: Upload spoofed JPEG',
        author,
        onUploadRejected,
      })
    ).rejects.toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    expect(rejections).toEqual([
      {
        reason: 'unsupported_media_type',
        status: 415,
        contentType: 'image/svg+xml',
        sizeBytes: 0,
      },
      {
        reason: 'empty_file',
        status: 400,
        contentType: 'image/jpeg',
        sizeBytes: 0,
      },
      {
        reason: 'file_too_large',
        status: 413,
        contentType: 'image/jpeg',
        sizeBytes: 100,
        maxBytes: 64,
      },
      {
        reason: 'magic_bytes_mismatch',
        status: 415,
        contentType: 'image/jpeg',
        sizeBytes: 10,
      },
    ]);

    // Valid JPEG with EXIF Orientation 6 -> preserves minimal orientation APP1 segment
    const defaultMediaService = new MediaService({
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
    });
    const orientedJpeg = buildJpegWithExifOrientation(6, 'GPS_CANARY_42');
    const uploaded = await defaultMediaService.uploadMedia({
      bytes: orientedJpeg,
      contentType: 'image/jpeg',
      metadata: { kind: 'family_photo', caption: 'Portrait orientation 6' },
      summary: 'addition: Upload oriented JPEG',
      author,
    });
    const stored = await ports.mediaStore.get(uploaded.url.slice(1));
    expect(stored).not.toBeNull();
    const storedBytes = new Uint8Array(await new Response(stored!.body).arrayBuffer());
    expect(new TextDecoder('latin1').decode(storedBytes)).not.toContain('GPS_CANARY_42');
    expect(stripImageMetadata(storedBytes, 'image/jpeg').orientation).toBe(6);
  });
});
