import { KinloomHttpError } from '../errors.js';

export const STRIPPABLE_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type StrippableImageMime = (typeof STRIPPABLE_IMAGE_MIMES)[number];

export function isStrippableImageMime(mime: string): mime is StrippableImageMime {
  return (STRIPPABLE_IMAGE_MIMES as readonly string[]).includes(mime);
}

export interface StrippedImageResult {
  readonly bytes: Uint8Array;
  readonly mimeType: StrippableImageMime;
  readonly width: number | null;
  readonly height: number | null;
  readonly orientation: number;
  readonly strippedMetadataBytes: number;
}

export interface StripImageMetadataOptions {
  /**
   * When true, JPEG inputs whose EXIF Orientation tag is in 2..8 retain a
   * minimal 36-byte synthesized APP1 Exif segment containing only TIFF IFD0
   * tag 0x0112 (Orientation) and zero other metadata (no GPS, camera make/model,
   * timestamps, thumbnails, XMP, IPTC, or COM bytes). Defaults to false.
   */
  readonly preserveOrientation?: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const SAFE_PNG_CHUNKS = new Set<string>([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
  'sPLT',
]);

const JPEG_SOF_MARKERS = new Set<number>([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const ICC_PROFILE_PREFIX = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00] as const; // "ICC_PROFILE\0"

const EXIF_HEADER_PREFIX = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const; // "Exif\0\0"

function buildCrc32SlicingTables(): Int32Array {
  // Flat 8 x 256-entry Slicing-by-8 table (8 KiB total) for IEEE 802.3 CRC-32.
  const tables = new Int32Array(2048);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tables[n] = c;
  }
  for (let slice = 1; slice < 8; slice += 1) {
    const prevBase = (slice - 1) * 256;
    const curBase = slice * 256;
    for (let n = 0; n < 256; n += 1) {
      const prev = tables[prevBase + n] as number;
      tables[curBase + n] = (tables[prev & 0xff] as number) ^ (prev >>> 8);
    }
  }
  return tables;
}

const CRC32_SLICING_TABLES = buildCrc32SlicingTables();
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Computes IEEE 802.3 CRC-32 over a byte range (used to verify PNG chunks).
 * Uses pure-TypeScript Slicing-by-8 with aligned 32-bit word loads on little-endian hosts.
 */
export function computeCrc32(bytes: Uint8Array, start = 0, end = bytes.byteLength): number {
  const table = CRC32_SLICING_TABLES;
  let crc = -1;
  let i = Math.max(0, start);
  const limit = Math.min(bytes.byteLength, end);

  if (IS_LITTLE_ENDIAN && limit - i >= 16) {
    const alignLead = (4 - ((bytes.byteOffset + i) & 3)) & 3;
    const alignEnd = i + alignLead;
    while (i < alignEnd) {
      crc = (table[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
      i += 1;
    }
    const wordCount = (limit - i) >>> 2;
    const words = new Int32Array(bytes.buffer, bytes.byteOffset + i, wordCount);
    let w = 0;
    const wEnd = wordCount - 1;
    while (w < wEnd) {
      const lo = crc ^ (words[w] as number);
      const hi = words[w + 1] as number;
      crc =
        (table[1792 | (lo & 0xff)] as number) ^
        (table[1536 | ((lo >>> 8) & 0xff)] as number) ^
        (table[1280 | ((lo >>> 16) & 0xff)] as number) ^
        (table[1024 | (lo >>> 24)] as number) ^
        (table[768 | (hi & 0xff)] as number) ^
        (table[512 | ((hi >>> 8) & 0xff)] as number) ^
        (table[256 | ((hi >>> 16) & 0xff)] as number) ^
        (table[hi >>> 24] as number);
      w += 2;
    }
    i += w << 2;
  }

  while (i < limit) {
    crc = (table[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
    i += 1;
  }
  return ~crc >>> 0;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] as number) | ((bytes[offset + 1] as number) << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] as number) | ((bytes[offset + 1] as number) << 8) | ((bytes[offset + 2] as number) << 16)
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] as number) << 24) |
      ((bytes[offset + 1] as number) << 16) |
      ((bytes[offset + 2] as number) << 8) |
      (bytes[offset + 3] as number)) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function matchesPrefixAt(bytes: Uint8Array, offset: number, prefix: readonly number[]): boolean {
  if (offset + prefix.length > bytes.byteLength) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[offset + i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] as number,
    bytes[offset + 1] as number,
    bytes[offset + 2] as number,
    bytes[offset + 3] as number
  );
}

function copyByteRanges(bytes: Uint8Array, ranges: readonly number[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    total += (ranges[i + 1] ?? 0) - (ranges[i] ?? 0);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const rangeStart = ranges[i] ?? 0;
    const rangeEnd = ranges[i + 1] ?? 0;
    out.set(bytes.subarray(rangeStart, rangeEnd), pos);
    pos += rangeEnd - rangeStart;
  }
  return out;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

/**
 * Extracts TIFF IFD0 Orientation tag (0x0112) from a JPEG APP1 Exif payload.
 * Returns a value in 1..8 when present, or null otherwise.
 */
function parseExifOrientation(payload: Uint8Array): number | null {
  if (!matchesPrefixAt(payload, 0, EXIF_HEADER_PREFIX) || payload.byteLength < 14) {
    return null;
  }
  const tiffStart = 6;
  const b0 = payload[tiffStart];
  const b1 = payload[tiffStart + 1];
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) {
    littleEndian = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    littleEndian = false;
  } else {
    return null;
  }
  const readU16 = (off: number): number =>
    littleEndian ? readUint16LE(payload, off) : readUint16BE(payload, off);
  const readU32 = (off: number): number =>
    littleEndian ? readUint32LE(payload, off) : readUint32BE(payload, off);

  if (readU16(tiffStart + 2) !== 0x002a) {
    return null;
  }
  const ifd0RelOffset = readU32(tiffStart + 4);
  const ifd0Offset = tiffStart + ifd0RelOffset;
  if (ifd0Offset + 2 > payload.byteLength) {
    return null;
  }
  const entryCount = readU16(ifd0Offset);
  const entriesStart = ifd0Offset + 2;
  for (let i = 0; i < entryCount; i += 1) {
    const entryOffset = entriesStart + i * 12;
    if (entryOffset + 12 > payload.byteLength) {
      break;
    }
    const tag = readU16(entryOffset);
    if (tag === 0x0112) {
      const type = readU16(entryOffset + 2);
      const count = readU32(entryOffset + 4);
      if (type === 3 && count === 1) {
        const value = readU16(entryOffset + 8);
        if (value >= 1 && value <= 8) {
          return value;
        }
      }
      return null;
    }
  }
  return null;
}

/**
 * Synthesizes a minimal, spec-compliant 36-byte JPEG APP1 Exif segment
 * containing only TIFF IFD0 tag 0x0112 (Orientation) and zero other metadata.
 */
function buildMinimalOrientationExifSegment(orientation: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xe1, // APP1 marker
    0x00,
    0x22, // Segment length (34 bytes: 2 length + 6 Exif\0\0 + 26 TIFF)
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00, // "Exif\0\0"
    0x4d,
    0x4d, // Big-endian TIFF ("MM")
    0x00,
    0x2a, // TIFF magic (42)
    0x00,
    0x00,
    0x00,
    0x08, // IFD0 offset (8)
    0x00,
    0x01, // IFD0 entry count (1)
    0x01,
    0x12, // Tag 0x0112 (Orientation)
    0x00,
    0x03, // Type SHORT (3)
    0x00,
    0x00,
    0x00,
    0x01, // Count (1)
    0x00,
    orientation & 0xff,
    0x00,
    0x00, // Value (uint16 BE, left-justified in 4-byte slot)
    0x00,
    0x00,
    0x00,
    0x00, // Next IFD offset (0)
  ]);
}

function stripJpegMetadata(bytes: Uint8Array, preserveOrientation: boolean): StrippedImageResult {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Malformed JPEG image header.');
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let width: number | null = null;
  let height: number | null = null;
  let orientation = 1;
  let strippedMetadataBytes = 0;

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Malformed JPEG marker structure.');
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) {
      break;
    }

    const marker = bytes[offset] ?? 0;
    offset += 1;

    // EOI (0xD9) ends the image stream.
    if (marker === 0xd9) {
      kept.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    // Standalone markers without a length field (TEM 0x01, RST0..RST7 0xD0..0xD7).
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (offset + 2 > bytes.byteLength) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated JPEG segment length.');
    }
    const segmentLength = readUint16BE(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated JPEG segment payload.');
    }

    const segmentStart = offset - 2;
    const segmentEnd = offset + segmentLength;

    // SOS (0xDA): preserve header and the entire entropy-coded image stream to the end.
    if (marker === 0xda) {
      kept.push(bytes.subarray(segmentStart));
      break;
    }

    if (JPEG_SOF_MARKERS.has(marker) && segmentLength >= 7) {
      const parsedHeight = readUint16BE(bytes, offset + 3);
      const parsedWidth = readUint16BE(bytes, offset + 5);
      if (parsedWidth > 0 && parsedHeight > 0) {
        width = parsedWidth;
        height = parsedHeight;
      }
    }

    const isApp1 = marker === 0xe1;
    const isApp2 = marker === 0xe2;
    const isOtherApp = marker >= 0xe3 && marker <= 0xef;
    const isComment = marker === 0xfe;

    if (isApp1) {
      const parsedOrientation = parseExifOrientation(bytes.subarray(offset + 2, segmentEnd));
      if (parsedOrientation !== null) {
        orientation = parsedOrientation;
      }
      strippedMetadataBytes += segmentEnd - segmentStart;
      offset = segmentEnd;
      continue;
    }

    if (isComment || isOtherApp) {
      strippedMetadataBytes += segmentEnd - segmentStart;
      offset = segmentEnd;
      continue;
    }

    if (isApp2 && !matchesPrefixAt(bytes, offset + 2, ICC_PROFILE_PREFIX)) {
      strippedMetadataBytes += segmentEnd - segmentStart;
      offset = segmentEnd;
      continue;
    }

    kept.push(bytes.subarray(segmentStart, segmentEnd));
    offset = segmentEnd;
  }

  if (preserveOrientation && orientation >= 2 && orientation <= 8) {
    const minimalExif = buildMinimalOrientationExifSegment(orientation);
    kept.splice(1, 0, minimalExif);
    strippedMetadataBytes = Math.max(0, strippedMetadataBytes - minimalExif.byteLength);
  }

  return {
    bytes: concatChunks(kept),
    mimeType: 'image/jpeg',
    width,
    height,
    orientation,
    strippedMetadataBytes,
  };
}

function stripPngMetadata(bytes: Uint8Array): StrippedImageResult {
  if (!matchesPrefixAt(bytes, 0, PNG_SIGNATURE)) {
    throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Malformed PNG signature.');
  }

  const keptRanges: number[] = [0, 8];
  let offset = 8;
  let width: number | null = null;
  let height: number | null = null;
  let strippedMetadataBytes = 0;
  let sawIend = false;

  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated PNG chunk header.');
    }
    const dataLength = readUint32BE(bytes, offset);
    const chunkTotal = 12 + dataLength;
    if (offset + chunkTotal > bytes.byteLength) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated PNG chunk data.');
    }

    const chunkType = readAscii4(bytes, offset + 4);
    const expectedCrc = readUint32BE(bytes, offset + 8 + dataLength);
    const actualCrc = computeCrc32(bytes, offset + 4, offset + 8 + dataLength);
    if (actualCrc !== expectedCrc) {
      throw new KinloomHttpError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Corrupt PNG chunk '${chunkType}' failed CRC verification.`
      );
    }

    if (chunkType === 'IHDR' && dataLength >= 8) {
      const parsedWidth = readUint32BE(bytes, offset + 8);
      const parsedHeight = readUint32BE(bytes, offset + 12);
      if (parsedWidth > 0 && parsedHeight > 0) {
        width = parsedWidth;
        height = parsedHeight;
      }
    }

    const isCritical = ((bytes[offset + 4] ?? 0) & 0x20) === 0;
    const chunkEnd = offset + chunkTotal;
    if (isCritical || SAFE_PNG_CHUNKS.has(chunkType)) {
      if (keptRanges[keptRanges.length - 1] === offset) {
        keptRanges[keptRanges.length - 1] = chunkEnd;
      } else {
        keptRanges.push(offset, chunkEnd);
      }
    } else {
      strippedMetadataBytes += chunkTotal;
    }

    offset = chunkEnd;
    if (chunkType === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIend) {
    throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'PNG stream missing IEND terminator.');
  }

  return {
    bytes: copyByteRanges(bytes, keptRanges),
    mimeType: 'image/png',
    width,
    height,
    orientation: 1,
    strippedMetadataBytes,
  };
}

function stripWebpMetadata(bytes: Uint8Array): StrippedImageResult {
  if (bytes.byteLength < 12 || readAscii4(bytes, 0) !== 'RIFF' || readAscii4(bytes, 8) !== 'WEBP') {
    throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Malformed WebP RIFF container.');
  }

  const declaredRiffSize = readUint32LE(bytes, 4);
  const riffEnd = Math.min(bytes.byteLength, 8 + declaredRiffSize);
  if (riffEnd < 12) {
    throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated WebP RIFF container.');
  }

  const keptChunks: Uint8Array[] = [];
  let offset = 12;
  let width: number | null = null;
  let height: number | null = null;
  let strippedMetadataBytes = 0;

  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated WebP chunk header.');
    }
    const fourCC = readAscii4(bytes, offset);
    const payloadSize = readUint32LE(bytes, offset + 4);
    const paddedSize = payloadSize + (payloadSize % 2);
    const chunkEnd = offset + 8 + paddedSize;
    if (chunkEnd > bytes.byteLength) {
      throw new KinloomHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Truncated WebP chunk payload.');
    }

    if (fourCC === 'EXIF' || fourCC === 'XMP ') {
      strippedMetadataBytes += chunkEnd - offset;
      offset = chunkEnd;
      continue;
    }

    if (fourCC === 'VP8X' && payloadSize >= 10) {
      const vp8xCopy = bytes.slice(offset, chunkEnd);
      // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) feature flags in VP8X.
      vp8xCopy[8] = (vp8xCopy[8] ?? 0) & ~(0x08 | 0x04);
      width = readUint24LE(vp8xCopy, 12) + 1;
      height = readUint24LE(vp8xCopy, 15) + 1;
      keptChunks.push(vp8xCopy);
      offset = chunkEnd;
      continue;
    }

    if (
      width === null &&
      fourCC === 'VP8 ' &&
      payloadSize >= 10 &&
      bytes[offset + 11] === 0x9d &&
      bytes[offset + 12] === 0x01 &&
      bytes[offset + 13] === 0x2a
    ) {
      const parsedWidth = readUint16LE(bytes, offset + 14) & 0x3fff;
      const parsedHeight = readUint16LE(bytes, offset + 16) & 0x3fff;
      if (parsedWidth > 0 && parsedHeight > 0) {
        width = parsedWidth;
        height = parsedHeight;
      }
    } else if (width === null && fourCC === 'VP8L' && payloadSize >= 5 && bytes[offset + 8] === 0x2f) {
      const bits = readUint32LE(bytes, offset + 9);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    }

    keptChunks.push(bytes.subarray(offset, chunkEnd));
    offset = chunkEnd;
  }

  let bodyLength = 4; // 'WEBP'
  for (const chunk of keptChunks) {
    bodyLength += chunk.byteLength;
  }
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(header, 4, bodyLength);
  header.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  return {
    bytes: concatChunks([header, ...keptChunks]),
    mimeType: 'image/webp',
    width,
    height,
    orientation: 1,
    strippedMetadataBytes,
  };
}

/**
 * Pure-TypeScript EXIF/XMP/IPTC metadata stripper for JPEG, PNG, and WebP images.
 * Runs with zero native bindings inside Cloudflare Workers and Node.js.
 */
export function stripImageMetadata(
  bytes: Uint8Array,
  mimeType: StrippableImageMime,
  options?: StripImageMetadataOptions
): StrippedImageResult {
  switch (mimeType) {
    case 'image/jpeg':
      return stripJpegMetadata(bytes, options?.preserveOrientation === true);
    case 'image/png':
      return stripPngMetadata(bytes);
    case 'image/webp':
      return stripWebpMetadata(bytes);
  }
}
