import {
  type BookIntermediateRepresentation,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrKinLink,
  type BookIrNarrativeBlock,
  type BookIrStubSegment,
  formatVolumeRoman,
  renderKinloomMarkPaths,
} from '@kinloom/core';
import { formatDisplayRegisterNumber, pluralize } from './bookFormatting.js';
import { resolvePedigreeSvgTokens, resolveVolumeDisplayTitle } from './typstEmitter.js';

export interface EpubResolvedMediaAsset {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
}

export interface EpubEmitOptions {
  readonly resolveMediaAsset?: ((mediaFile: string) => EpubResolvedMediaAsset | null) | undefined;
  /** Optional raw RFC 1951 deflate compressor (e.g. `zlib.deflateRawSync`) for compact EPUB packaging. */
  readonly deflateRaw?: ((uncompressed: Uint8Array) => Uint8Array | null) | undefined;
  /**
   * Optional async raw RFC 1951 deflate compressor (e.g. Web `CompressionStream('deflate-raw')`)
   * used by `emitEpubFromBookIrAsync` for compact Worker-compatible EPUB packaging.
   */
  readonly deflateRawAsync?: ((uncompressed: Uint8Array) => Promise<Uint8Array | null>) | undefined;
  /**
   * Optional pre-rasterized cover image (e.g. 600x900 PNG from Sharp or Resvg) registered as
   * `properties="cover-image"` with a matching `<meta name="cover">` entry for e-reader shelves.
   */
  readonly coverImage?: EpubResolvedMediaAsset | undefined;
}

export interface CompiledIrEpub {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly chapterCount: number;
  readonly embeddedImageCount?: number | undefined;
  readonly contentHash: string;
}

interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly storeOnly?: boolean;
}

const UTF8_ENCODER = new TextEncoder();
// Valid deterministic MS-DOS date/time: 2024-01-01 00:00:00 (avoids invalid 0x0000 month=0/day=0 in EPUBCheck)
const VALID_DOS_TIME = 0x0000;
const VALID_DOS_DATE = 0x5821;

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const HTML_ENTITY_DEC_MAP: Readonly<Record<string, string>> = {
  '&nbsp;': '\u00A0',
  '&#160;': '\u00A0',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function unescapeHtml(raw: string): string {
  return raw.replace(/&(?:nbsp|#160|amp|lt|gt|quot|#39);/g, (ent) => HTML_ENTITY_DEC_MAP[ent] ?? ent);
}

function trimEdgeChar(raw: string, ch: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw[start] === ch) {
    start += 1;
  }
  while (end > start && raw[end - 1] === ch) {
    end -= 1;
  }
  return raw.slice(start, end);
}

function trimTrailingChars(raw: string, chars: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (!ch || !chars.includes(ch)) {
      break;
    }
    end -= 1;
  }
  return raw.slice(0, end);
}

function stripHtmlTagsLinear(input: string): string {
  let result = '';
  let pos = 0;
  while (pos < input.length) {
    const open = input.indexOf('<', pos);
    if (open === -1) {
      result += input.slice(pos);
      break;
    }
    const close = input.indexOf('>', open + 1);
    if (close === -1) {
      result += input.slice(pos);
      break;
    }
    result += input.slice(pos, open);
    if (close === open + 1) {
      result += '<>';
    }
    pos = close + 1;
  }
  return result;
}

function indexOfAsciiCaseInsensitive(haystack: string, needleLower: string, fromIndex: number): number {
  const needleLen = needleLower.length;
  const limit = haystack.length - needleLen;
  for (let i = fromIndex; i <= limit; i += 1) {
    let matched = true;
    for (let j = 0; j < needleLen; j += 1) {
      const code = haystack.charCodeAt(i + j);
      const lowered = code >= 65 && code <= 90 ? code + 32 : code;
      if (lowered !== needleLower.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return i;
    }
  }
  return -1;
}

function slugify(raw: string): string {
  return trimEdgeChar(raw.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'), '-') || 'kinloom-book';
}

function safeXmlId(prefix: string, raw: string): string {
  const clean = trimEdgeChar(raw.replace(/[^A-Za-z0-9_-]/g, '_'), '_');
  if (clean === raw && clean.length > 0) {
    return `${prefix}-${clean}`;
  }
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${prefix}-${clean || 'id'}-${(hash >>> 0).toString(16).slice(0, 6)}`;
}

function formatOpfModifiedUtc(rawIso: string): string {
  const d = new Date(rawIso);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().replace(/\.\d+Z$/, 'Z');
  }
  return '2026-01-01T00:00:00Z';
}

function parseInlineDataImageAsset(uri: string): EpubResolvedMediaAsset | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    uri.trim()
  );
  if (!match?.[1] || !match[2]) return null;
  const rawMime = match[1].toLowerCase();
  const mediaType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const cleanB64 = match[2].replace(/\s+/g, '');
  try {
    if (typeof atob === 'function') {
      const bin = atob(cleanB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      return { bytes, mediaType };
    }
    return { bytes: new Uint8Array(Buffer.from(cleanB64, 'base64')), mediaType };
  } catch {
    return null;
  }
}

function extensionForMime(mime: string): string {
  const low = mime.toLowerCase();
  if (low.includes('png')) return 'png';
  if (low.includes('webp')) return 'webp';
  if (low.includes('gif')) return 'gif';
  if (low.includes('svg')) return 'svg';
  return 'jpg';
}

function isValidPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isValidJpegBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isValidRasterCoverImage(asset: EpubResolvedMediaAsset): boolean {
  const mime = asset.mediaType.trim().toLowerCase();
  if (mime === 'image/png') {
    return isValidPngBytes(asset.bytes);
  }
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    return isValidJpegBytes(asset.bytes);
  }
  return false;
}

function isAlreadyCompressedImageMime(mediaType: string): boolean {
  const low = mediaType.toLowerCase();
  return (
    low === 'image/png' ||
    low === 'image/jpeg' ||
    low === 'image/jpg' ||
    low === 'image/webp' ||
    low === 'image/gif'
  );
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    s1 = (s1 + (bytes[i] ?? 0)) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function wrapZlibStoredBlocks(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let inOffset = 0;
  let outOffset = 2;
  for (let b = 0; b < blockCount; b += 1) {
    const remaining = raw.length - inOffset;
    const len = Math.min(maxBlock, remaining);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    const nlen = ~len & 0xffff;
    out[outOffset] = isFinal;
    out[outOffset + 1] = len & 0xff;
    out[outOffset + 2] = (len >>> 8) & 0xff;
    out[outOffset + 3] = nlen & 0xff;
    out[outOffset + 4] = (nlen >>> 8) & 0xff;
    outOffset += 5;
    if (len > 0) {
      out.set(raw.subarray(inOffset, inOffset + len), outOffset);
      inOffset += len;
      outOffset += len;
    }
  }
  const checksum = adler32(raw);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(outOffset, checksum, false);
  return out;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

function buildFallbackCoverScanlines(width: number, height: number): Uint8Array {
  const rowDataBytes = Math.ceil((width * 2) / 8);
  const stride = 1 + rowDataBytes;
  const raw = new Uint8Array(stride * height);
  const outerPad = Math.max(4, Math.round(width * 0.06));
  const innerPad = Math.max(outerPad + 4, Math.round(width * 0.077));
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height * 0.48);
  const diamondOuter = Math.max(8, Math.round(width * 0.055));
  const diamondInner = Math.max(4, Math.round(width * 0.025));

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    const onOuterY =
      (y >= outerPad && y <= outerPad + 1) || (y >= height - 1 - outerPad - 1 && y <= height - 1 - outerPad);
    const inOuterY = y >= outerPad && y <= height - 1 - outerPad;
    const onInnerY = y === innerPad || y === height - 1 - innerPad;
    const inInnerY = y >= innerPad && y <= height - 1 - innerPad;
    const dy = Math.abs(y - centerY);

    for (let x = 0; x < width; x += 1) {
      let colorIdx = 0; // #1D2D44 archival navy
      const onOuterX =
        (x >= outerPad && x <= outerPad + 1) || (x >= width - 1 - outerPad - 1 && x <= width - 1 - outerPad);
      const inOuterX = x >= outerPad && x <= width - 1 - outerPad;
      const onInnerX = x === innerPad || x === width - 1 - innerPad;
      const inInnerX = x >= innerPad && x <= width - 1 - innerPad;

      if ((onOuterY && inOuterX) || (onOuterX && inOuterY)) {
        colorIdx = 1; // #C9A45C gold
      } else if ((onInnerY && inInnerX) || (onInnerX && inInnerY)) {
        colorIdx = 2; // #9E7F47 muted gold
      } else if (dy <= diamondOuter) {
        const dist = Math.abs(x - centerX) + dy;
        if (dist <= diamondInner) {
          colorIdx = 3; // #F5F0E6 ivory center
        } else if (dist <= diamondOuter) {
          colorIdx = 1; // #C9A45C gold diamond
        }
      }

      if (colorIdx !== 0) {
        const byteIdx = rowStart + 1 + (x >> 2);
        const shift = 6 - ((x & 3) << 1);
        raw[byteIdx] = (raw[byteIdx] ?? 0) | (colorIdx << shift);
      }
    }
  }
  return raw;
}

function assembleIndexedPng(width: number, height: number, idatPayload: Uint8Array): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 2; // 2-bit indexed
  ihdrData[9] = 3; // Indexed-color palette
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const plteData = new Uint8Array([
    0x1d,
    0x2d,
    0x44, // 0: #1D2D44 archival navy
    0xc9,
    0xa4,
    0x5c, // 1: #C9A45C gold
    0x9e,
    0x7f,
    0x47, // 2: #9E7F47 muted gold
    0xf5,
    0xf0,
    0xe6, // 3: #F5F0E6 ivory
  ]);

  const ihdr = makePngChunk('IHDR', ihdrData);
  const plte = makePngChunk('PLTE', plteData);
  const idat = makePngChunk('IDAT', idatPayload);
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdr.length + plte.length + idat.length + iend.length);
  let cursor = 0;
  for (const part of [sig, ihdr, plte, idat, iend]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

async function compressWithWebStream(
  uncompressed: Uint8Array,
  format: 'deflate' | 'deflate-raw'
): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== 'function') {
    return null;
  }
  try {
    const stream = new CompressionStream(format);
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(uncompressed.byteLength);
    copy.set(uncompressed);
    const writePromise = writer.write(copy).then(() => writer.close());
    const buf = await new Response(stream.readable).arrayBuffer();
    await writePromise;
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/**
 * Generates a deterministic, zero-dependency archival navy-and-gold raster PNG cover
 * for deployments where an SVG rasterizer binding (Sharp/Resvg) is unavailable.
 */
export function buildFallbackEpubCoverPng(width = 600, height = 900): Uint8Array {
  const safeWidth = Math.max(32, Math.min(2000, Math.round(width)));
  const safeHeight = Math.max(32, Math.min(3000, Math.round(height)));
  const raw = buildFallbackCoverScanlines(safeWidth, safeHeight);
  return assembleIndexedPng(safeWidth, safeHeight, wrapZlibStoredBlocks(raw));
}

/**
 * Async variant of `buildFallbackEpubCoverPng` that compresses the PNG IDAT stream via
 * Web `CompressionStream('deflate')` when available (Cloudflare Workers and Node 22+).
 */
export async function buildFallbackEpubCoverPngAsync(width = 600, height = 900): Promise<Uint8Array> {
  const safeWidth = Math.max(32, Math.min(2000, Math.round(width)));
  const safeHeight = Math.max(32, Math.min(3000, Math.round(height)));
  const raw = buildFallbackCoverScanlines(safeWidth, safeHeight);
  const compressed = await compressWithWebStream(raw, 'deflate');
  return assembleIndexedPng(safeWidth, safeHeight, compressed ?? wrapZlibStoredBlocks(raw));
}

interface PreparedZipEntry {
  readonly nameBytes: Uint8Array;
  readonly uncompressed: Uint8Array;
  readonly payload: Uint8Array;
  readonly method: number;
  readonly crc: number;
}

function assembleZipFromPreparedEntries(prepared: readonly PreparedZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of prepared) {
    const { nameBytes, uncompressed, payload, method, crc } = item;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, VALID_DOS_TIME, true);
    lv.setUint16(12, VALID_DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, uncompressed.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, payload);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, VALID_DOS_TIME, true);
    cv.setUint16(14, VALID_DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, uncompressed.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + payload.byteLength;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.byteLength;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, prepared.length, true);
  ev.setUint16(10, prepared.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const totalSize = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}

function buildEpubZip(
  entries: readonly ZipEntry[],
  deflateRaw?: ((uncompressed: Uint8Array) => Uint8Array | null) | undefined
): Uint8Array {
  const prepared: PreparedZipEntry[] = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const uncompressed = entry.data;
    const crc = crc32(uncompressed);

    let method = 0;
    let payload = uncompressed;
    if (!entry.storeOnly && deflateRaw && uncompressed.byteLength > 64) {
      const compressed = deflateRaw(uncompressed);
      if (compressed && compressed.byteLength < uncompressed.byteLength) {
        method = 8;
        payload = compressed;
      }
    }
    return { nameBytes, uncompressed, payload, method, crc };
  });
  return assembleZipFromPreparedEntries(prepared);
}

async function buildEpubZipAsync(
  entries: readonly ZipEntry[],
  deflateRawAsync?: ((uncompressed: Uint8Array) => Promise<Uint8Array | null>) | undefined,
  deflateRaw?: ((uncompressed: Uint8Array) => Uint8Array | null) | undefined
): Promise<Uint8Array> {
  const prepared: PreparedZipEntry[] = [];
  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const uncompressed = entry.data;
    const crc = crc32(uncompressed);

    let method = 0;
    let payload = uncompressed;
    if (!entry.storeOnly && uncompressed.byteLength > 64) {
      let compressed: Uint8Array | null = null;
      if (deflateRawAsync) {
        compressed = await deflateRawAsync(uncompressed);
      } else {
        compressed = await compressWithWebStream(uncompressed, 'deflate-raw');
        if (!compressed && deflateRaw) {
          compressed = deflateRaw(uncompressed);
        }
      }
      if (compressed && compressed.byteLength < uncompressed.byteLength) {
        method = 8;
        payload = compressed;
      }
    }
    prepared.push({ nameBytes, uncompressed, payload, method, crc });
  }
  return assembleZipFromPreparedEntries(prepared);
}

function wrapXhtml(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${body}
</body>
</html>`;
}

function sanitizeCitationXhtml(formattedHtml: string | undefined, fallbackText: string): string {
  if (!formattedHtml) {
    return styleCircaXhtml(escapeXml(fallbackText));
  }
  if (!formattedHtml.includes('<em>')) {
    return styleCircaXhtml(escapeXml(unescapeHtml(stripHtmlTagsLinear(formattedHtml))));
  }
  const parts: string[] = [];
  let cursor = 0;

  while (cursor < formattedHtml.length) {
    const openIdx = indexOfAsciiCaseInsensitive(formattedHtml, '<em>', cursor);
    if (openIdx === -1) {
      break;
    }
    const contentStart = openIdx + 4;
    const closeIdx = indexOfAsciiCaseInsensitive(formattedHtml, '</em>', contentStart);
    if (closeIdx === -1) {
      break;
    }
    if (openIdx > cursor) {
      parts.push(
        styleCircaXhtml(escapeXml(unescapeHtml(stripHtmlTagsLinear(formattedHtml.slice(cursor, openIdx)))))
      );
    }
    const italicTxt = unescapeHtml(stripHtmlTagsLinear(formattedHtml.slice(contentStart, closeIdx)));
    if (italicTxt) {
      parts.push(`<em>${escapeXml(italicTxt)}</em>`);
    }
    cursor = closeIdx + 5;
  }
  if (cursor < formattedHtml.length) {
    parts.push(styleCircaXhtml(escapeXml(unescapeHtml(stripHtmlTagsLinear(formattedHtml.slice(cursor))))));
  }
  return parts.join('');
}

function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x0c ||
    code === 0x0b ||
    code === 0xa0
  );
}

function skipWhitespace(input: string, start: number): number {
  let pos = start;
  while (pos < input.length && isWhitespaceCode(input.charCodeAt(pos))) {
    pos += 1;
  }
  return pos;
}

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

function stripDossierLegendTspanLinear(input: string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const openIdx = input.indexOf('<tspan', cursor);
    if (openIdx === -1) {
      parts.push(input.slice(cursor));
      break;
    }
    const openEnd = input.indexOf('>', openIdx + 6);
    if (openEnd === -1) {
      parts.push(input.slice(cursor));
      break;
    }
    let pos = openEnd + 1;
    let matched = false;
    if (input.startsWith('p.', pos)) {
      pos = skipWhitespace(input, pos + 2);
      if (input.startsWith('n</tspan>', pos)) {
        pos = skipWhitespace(input, pos + 9);
        if (input[pos] === '=') {
          pos = skipWhitespace(input, pos + 1);
          if (input.startsWith('Biographical dossier', pos)) {
            pos = skipWhitespace(input, pos + 'Biographical dossier'.length);
            if (input[pos] === '·') {
              pos = skipWhitespace(input, pos + 1);
            }
            matched = true;
          }
        }
      }
    }
    if (matched) {
      parts.push(input.slice(cursor, openIdx));
      cursor = pos;
    } else {
      parts.push(input.slice(cursor, openEnd + 1));
      cursor = openEnd + 1;
    }
  }
  return parts.join('');
}

function stripEmptyTextElementsLinear(input: string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const openIdx = input.indexOf('<text', cursor);
    if (openIdx === -1) {
      parts.push(input.slice(cursor));
      break;
    }
    const openEnd = input.indexOf('>', openIdx + 5);
    if (openEnd === -1) {
      parts.push(input.slice(cursor));
      break;
    }
    const pos = skipWhitespace(input, openEnd + 1);
    if (input.startsWith('</text>', pos)) {
      parts.push(input.slice(cursor, openIdx));
      cursor = pos + 7;
    } else {
      parts.push(input.slice(cursor, openEnd + 1));
      cursor = openEnd + 1;
    }
  }
  return parts.join('');
}

function readSvgAttrValueLinear(attrs: string, attrName: string): string | undefined {
  let searchFrom = 0;
  while (searchFrom < attrs.length) {
    const idx = attrs.indexOf(attrName, searchFrom);
    if (idx === -1) {
      return undefined;
    }
    const beforeOk = idx === 0 || !isAsciiWordCode(attrs.charCodeAt(idx - 1));
    const afterName = idx + attrName.length;
    if (beforeOk && (afterName >= attrs.length || !isAsciiWordCode(attrs.charCodeAt(afterName)))) {
      let pos = skipWhitespace(attrs, afterName);
      if (attrs[pos] === '=') {
        pos = skipWhitespace(attrs, pos + 1);
        if (attrs[pos] === '"') {
          const closeQuote = attrs.indexOf('"', pos + 1);
          if (closeQuote === -1) {
            return undefined;
          }
          return attrs.slice(pos + 1, closeQuote);
        }
      }
    }
    searchFrom = afterName;
  }
  return undefined;
}

function hasSvgAttrLinear(attrs: string, attrName: string): boolean {
  let searchFrom = 0;
  while (searchFrom < attrs.length) {
    const idx = attrs.indexOf(attrName, searchFrom);
    if (idx === -1) {
      return false;
    }
    const beforeOk = idx === 0 || !isAsciiWordCode(attrs.charCodeAt(idx - 1));
    const afterName = idx + attrName.length;
    if (beforeOk && (afterName >= attrs.length || !isAsciiWordCode(attrs.charCodeAt(afterName)))) {
      const pos = skipWhitespace(attrs, afterName);
      if (attrs[pos] === '=') {
        return true;
      }
    }
    searchFrom = afterName;
  }
  return false;
}

function ensureSvgIntrinsicDimsLinear(rawSvg: string): string {
  let searchFrom = 0;
  while (searchFrom < rawSvg.length) {
    const openIdx = rawSvg.indexOf('<svg', searchFrom);
    if (openIdx === -1) {
      return rawSvg;
    }
    const afterTag = openIdx + 4;
    if (afterTag < rawSvg.length && isAsciiWordCode(rawSvg.charCodeAt(afterTag))) {
      searchFrom = afterTag;
      continue;
    }
    const openEnd = rawSvg.indexOf('>', afterTag);
    if (openEnd === -1) {
      return rawSvg;
    }
    const attrs = rawSvg.slice(afterTag, openEnd);
    const hasWidth = hasSvgAttrLinear(attrs, 'width');
    const hasHeight = hasSvgAttrLinear(attrs, 'height');
    if (hasWidth && hasHeight) {
      return rawSvg;
    }
    const viewBox = readSvgAttrValueLinear(attrs, 'viewBox');
    if (!viewBox) {
      return rawSvg;
    }
    const vbParts = viewBox.trim().split(/\s+/);
    const vbW = vbParts[2];
    const vbH = vbParts[3];
    if (!vbW || !vbH || !/^[0-9.]+$/.test(vbW) || !/^[0-9.]+$/.test(vbH)) {
      return rawSvg;
    }
    const addW = hasWidth ? '' : ` width="${vbW}"`;
    const addH = hasHeight ? '' : ` height="${vbH}"`;
    return `${rawSvg.slice(0, openEnd)}${addW}${addH}${rawSvg.slice(openEnd)}`;
  }
  return rawSvg;
}

function cleanPedigreeSvgForEpub(rawSvg: string): string {
  // Strip print-only `{{PG:...}}` / `{{CHART_PG:...}}` tokens and remove `p. n = Biographical dossier` legend
  return stripEmptyTextElementsLinear(stripDossierLegendTspanLinear(resolvePedigreeSvgTokens(rawSvg)));
}

function wrapSvgSubtitleLines(subtitle: string, maxChars = 50, maxLines = 6): readonly string[] {
  const words = subtitle.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), `${lines[maxLines - 1]?.slice(0, maxChars - 1)}…`];
}

const EPUB_PLATE_ITALIC_TITLES_RE =
  /(Evening Star|Chronicling America|New York Times|Illinois State Journal|Sangamo Journal|Chicago Tribune|History of the Town of Hingham|History of Fayette County)/g;

function styleCircaXhtml(escapedXml: string): string {
  return escapedXml.replace(/\bc\.(?=(?:\s|&#160;|\u00A0)*\d)/g, '<em>c.</em>');
}

function renderStyledPlateTextXhtml(raw: string): string {
  const parts = raw.split(EPUB_PLATE_ITALIC_TITLES_RE);
  if (parts.length <= 1) {
    return styleCircaXhtml(escapeXml(raw));
  }
  return parts
    .map((seg, idx) =>
      idx % 2 === 1 ? `<em class="work-title">${escapeXml(seg)}</em>` : styleCircaXhtml(escapeXml(seg))
    )
    .join('');
}

function joinSeamlessPlateCaption(plateNumber: number, title: string, context: string): string {
  let cleanT = trimTrailingChars(title, '.,');
  if (cleanT.length >= 2 && cleanT.at(-2) === ',' && (cleanT.at(-1) === '”' || cleanT.at(-1) === '"')) {
    cleanT = `${cleanT.slice(0, -2)}${cleanT.at(-1)}`;
  }
  cleanT = cleanT.trim();
  const cleanC = context.trim();
  if (!cleanC) {
    return `<strong>Plate ${plateNumber}: ${renderStyledPlateTextXhtml(cleanT)}.</strong>`;
  }
  const isPrepositionalCont = /^(?:on|in|at|during|before|after|by|from|with|for|near|outside)\b/i.test(
    cleanC
  );
  const isParticipialCont =
    isPrepositionalCont ||
    /^[a-z]/.test(cleanC) ||
    /^(?:Photographed|Taken|Reporting|Issued|Redeemed|Attended|Resting|Showing|Depicting|Filed|Signed|Granted)\b/.test(
      cleanC
    );
  const formattedCtx = renderStyledPlateTextXhtml(
    isParticipialCont &&
      /^[A-Z][a-z]+\b/.test(cleanC) &&
      !/^(?:Washington|Springfield|Lincoln|National|Library)\b/.test(cleanC)
      ? `${cleanC[0]?.toLowerCase() ?? ''}${cleanC.slice(1)}`
      : cleanC
  );
  const endDot = /[.!?]$/.test(cleanC) ? '' : '.';
  if (isPrepositionalCont) {
    return `<strong>Plate ${plateNumber}: ${renderStyledPlateTextXhtml(cleanT)}</strong> ${formattedCtx}${endDot}`;
  }
  if (isParticipialCont) {
    return `<strong>Plate ${plateNumber}: ${renderStyledPlateTextXhtml(cleanT)}</strong> — ${formattedCtx}${endDot}`;
  }
  return `<strong>Plate ${plateNumber}: ${renderStyledPlateTextXhtml(cleanT)}.</strong> ${renderStyledPlateTextXhtml(cleanC)}${endDot}`;
}

export function buildShelfCoverSvg(ir: BookIntermediateRepresentation, editionDisplay?: string): string {
  const resolvedEditionDisplay =
    editionDisplay ??
    ir.editionLabel ??
    (ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition');
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const words = ir.title.trim().split(/\s+/);
  const mid = Math.ceil(words.length / 2);
  const line1 = words.length >= 3 ? words.slice(0, mid).join(' ') : ir.title;
  const line2 = words.length >= 3 ? words.slice(mid).join(' ') : '';
  const subLines = wrapSvgSubtitleLines(ir.subtitle, 50, 6);
  const subLineStep = subLines.length >= 5 ? 21 : 24;
  const subFontSize = subLines.length >= 5 ? '14.5' : '15.5';
  const subMarkup = subLines
    .map(
      (ln, idx) =>
        `<text x="300" y="${512 + idx * subLineStep}" text-anchor="middle" font-family="Georgia, serif" font-size="${subFontSize}" font-style="italic" fill="#D6CFC2">${escapeXml(ln)}</text>`
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 900" width="600" height="900" role="img" aria-label="${escapeXml(ir.title)}">
  <rect width="600" height="900" fill="#1D2D44"/>
  <rect x="36" y="36" width="528" height="828" fill="none" stroke="#C9A45C" stroke-width="2"/>
  <rect x="46" y="46" width="508" height="808" fill="none" stroke="#9E7F47" stroke-width="1"/>
  <text x="300" y="132" text-anchor="middle" font-family="Georgia, serif" font-size="13" letter-spacing="3.2" fill="#C9A45C">${escapeXml(ir.familyName.toUpperCase())} · ARCHIVAL MONOGRAPH</text>
  <g transform="translate(286, 168) scale(1.15)">${renderKinloomMarkPaths('#C9A45C', '#F5F0E6')}</g>
  <text x="300" y="${line2 ? '374' : '405'}" text-anchor="middle" font-family="Georgia, serif" font-size="40" fill="#F5F0E6">${escapeXml(line1)}</text>
  ${line2 ? `<text x="300" y="424" text-anchor="middle" font-family="Georgia, serif" font-size="40" fill="#F5F0E6">${escapeXml(line2)}</text>` : ''}
  <line x1="230" y1="466" x2="288" y2="466" stroke="#C9A45C" stroke-width="1.2"/>
  <polygon points="300,461 305,466 300,471 295,466" fill="#C9A45C"/>
  <line x1="312" y1="466" x2="370" y2="466" stroke="#C9A45C" stroke-width="1.2"/>
  ${subMarkup}
  <text x="300" y="788" text-anchor="middle" font-family="Georgia, serif" font-size="12" letter-spacing="2.8" fill="#C9A45C">KINLOOM ARCHIVAL PRESS</text>
  <text x="300" y="812" text-anchor="middle" font-family="Georgia, serif" font-size="11.5" font-style="italic" fill="#D6CFC2">${escapeXml(resolvedEditionDisplay)} · ${escapeXml(editionYear)}</text>
</svg>`;
}

interface EpubNoteRefTracker {
  allocateRefId(noteNum: number, chapterHref: string, dossierHref?: string, dossierLabel?: string): string;
  readonly firstRefHrefByNote: Map<number, string>;
  readonly citingDossiersByNote: Map<number, Map<string, { readonly href: string; readonly label: string }>>;
}

function createEpubNoteRefTracker(): EpubNoteRefTracker {
  const countByNote = new Map<number, number>();
  const firstRefHrefByNote = new Map<number, string>();
  const citingDossiersByNote = new Map<
    number,
    Map<string, { readonly href: string; readonly label: string }>
  >();
  return {
    firstRefHrefByNote,
    citingDossiersByNote,
    allocateRefId(noteNum, chapterHref, dossierHref, dossierLabel) {
      const prev = countByNote.get(noteNum) ?? 0;
      const next = prev + 1;
      countByNote.set(noteNum, next);
      const id = next === 1 ? `noteref-${noteNum}` : `noteref-${noteNum}-${next}`;
      if (next === 1) {
        firstRefHrefByNote.set(noteNum, `${chapterHref}#${id}`);
      }
      if (dossierHref && dossierLabel) {
        const dMap = citingDossiersByNote.get(noteNum) ?? new Map();
        if (!dMap.has(dossierHref)) {
          dMap.set(dossierHref, { href: dossierHref, label: dossierLabel });
        }
        citingDossiersByNote.set(noteNum, dMap);
      }
      return id;
    },
  };
}

function renderCiteSuperscriptXhtml(
  nums: readonly number[],
  hasEndnotes: boolean,
  tracker?: EpubNoteRefTracker,
  chapterHref = '',
  dossierHref?: string,
  dossierLabel?: string
): string {
  if (nums.length === 0) return '';
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  if (!hasEndnotes) {
    return `<sup class="cite-ref">${sorted.join(',')}</sup>`;
  }
  const links = sorted.map((n) => {
    const refId = tracker?.allocateRefId(n, chapterHref, dossierHref, dossierLabel);
    return `<a${refId ? ` id="${escapeXml(refId)}"` : ''} epub:type="noteref" href="endnotes.xhtml#endnote-${n}">${n}</a>`;
  });

  return `<sup class="cite-ref">${links.join(',&#8203;')}</sup>`;
}

function renderInlineRunsXhtml(
  runs: readonly BookIrInlineRun[],
  hasEndnotes: boolean,
  personIdPrefix = '',
  tracker?: EpubNoteRefTracker,
  chapterHref = '',
  dossierHref?: string,
  dossierLabel?: string
): string {
  return runs
    .map((r) => {
      if (r.kind === 'cite') {
        return renderCiteSuperscriptXhtml(
          r.citationIndices,
          hasEndnotes,
          tracker,
          chapterHref,
          dossierHref,
          dossierLabel
        );
      }
      if (r.kind === 'fig-callout') {
        const firstFig = r.figNums?.[0];
        if (firstFig && personIdPrefix) {
          return `<a class="fig-callout" href="#${escapeXml(personIdPrefix)}-fig-${firstFig}">${escapeXml(r.text)}</a>`;
        }
        return `<span class="fig-callout">${escapeXml(r.text)}</span>`;
      }
      const esc = escapeXml(r.text);
      if (r.bold && r.italic) return `<strong><em>${esc}</em></strong>`;
      if (r.bold) return `<strong>${styleCircaXhtml(esc)}</strong>`;
      if (r.italic) return `<em>${esc}</em>`;
      return styleCircaXhtml(esc);
    })
    .join('');
}

function renderNarrativeBlockXhtml(
  blk: BookIrNarrativeBlock,
  hasEndnotes: boolean,
  personIdPrefix = '',
  tracker?: EpubNoteRefTracker,
  chapterHref = '',
  dossierHref?: string,
  dossierLabel?: string
): string {
  if (blk.kind === 'heading') {
    return `  <h3 class="bio-subhead">${escapeXml(blk.plainText)}</h3>`;
  }
  if (blk.kind === 'blockquote') {
    return `  <blockquote class="bio-quote"><p>${renderInlineRunsXhtml(blk.runs, hasEndnotes, personIdPrefix, tracker, chapterHref, dossierHref, dossierLabel)}</p></blockquote>`;
  }
  const cls = blk.dropCap ? ' class="bio-opening"' : '';
  return `  <p${cls}>${renderInlineRunsXhtml(blk.runs, hasEndnotes, personIdPrefix, tracker, chapterHref, dossierHref, dossierLabel)}</p>`;
}

interface BuiltEpubIrPackage {
  readonly entries: readonly ZipEntry[];
  readonly filename: string;
  readonly chapterCount: number;
  readonly embeddedImageCount: number;
  readonly contentHash: string;
}

function buildEpubIrPackage(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions
): BuiltEpubIrPackage {
  const chapters: Array<{
    readonly id: string;
    readonly href: string;
    readonly title: string;
    readonly xhtml: string;
  }> = [];

  const assetItems: Array<{
    readonly id: string;
    readonly href: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
    readonly properties?: string | undefined;
  }> = [];

  const rasterHrefBySourceFile = new Map<string, string>();
  const registerRasterImage = (sourceFile: string | undefined): string | null => {
    if (!sourceFile) return null;
    const cached = rasterHrefBySourceFile.get(sourceFile);
    if (cached) return cached;
    const resolved = sourceFile.startsWith('data:image/')
      ? parseInlineDataImageAsset(sourceFile)
      : options?.resolveMediaAsset
        ? options.resolveMediaAsset(sourceFile)
        : null;
    if (!resolved || resolved.bytes.byteLength === 0) return null;
    const idx = assetItems.length + 1;
    const ext = extensionForMime(resolved.mediaType);
    const baseSlug = slugify(
      sourceFile
        .split('/')
        .pop()
        ?.replace(/\.[a-z0-9]+$/i, '') ?? `img-${idx}`
    );
    const href = `media/${String(idx).padStart(3, '0')}-${baseSlug.slice(0, 36)}.${ext}`;
    assetItems.push({
      id: `asset-${idx}`,
      href,
      mediaType: resolved.mediaType,
      bytes: resolved.bytes,
    });
    rasterHrefBySourceFile.set(sourceFile, href);
    return href;
  };

  const registerSvgPlate = (slug: string, rawSvg: string, properties?: string): string => {
    const idx = assetItems.length + 1;
    const href = `plates/${String(idx).padStart(2, '0')}-${slug}.svg`;
    const withIntrinsicDims = ensureSvgIntrinsicDimsLinear(rawSvg);
    const xmlPrefixed = withIntrinsicDims.trim().startsWith('<?xml')
      ? withIntrinsicDims
      : `<?xml version="1.0" encoding="UTF-8"?>\n${withIntrinsicDims}`;
    assetItems.push({
      id: `asset-${idx}`,
      href,
      mediaType: 'image/svg+xml',
      bytes: UTF8_ENCODER.encode(xmlPrefixed),
      properties,
    });
    return href;
  };

  const personTargetById = new Map<
    string,
    { readonly href: string; readonly displayName: string; readonly dossierNumber?: number | undefined }
  >();
  const gazetteerIds = new Set(ir.gazetteer.map((g) => g.id));
  let preScanCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      preScanCounter += 1;
      const chHref = `ch-${String(preScanCounter).padStart(3, '0')}.xhtml`;
      for (const person of chapter.people) {
        personTargetById.set(person.id, {
          href: `${chHref}#${safeXmlId('person', person.id)}`,
          displayName: person.displayName,
          dossierNumber: person.dossierNumber,
        });
      }
    }
  }

  const hasEndnotes = ir.endnotes.length > 0;
  const hasGazetteer = ir.gazetteer.length > 0;
  const editionDisplay =
    ir.editionLabel ?? (ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition');
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const shortHash = ir.contentHash.replace(/^sha256:/, '').slice(0, 16);

  const noteTracker = createEpubNoteRefTracker();

  // 0. EPUB Shelf Cover (`properties="cover-image"`)
  let coverAssetId: string;
  let coverImgHref: string;
  if (options?.coverImage) {
    const validCover = isValidRasterCoverImage(options.coverImage)
      ? options.coverImage
      : { bytes: buildFallbackEpubCoverPng(600, 900), mediaType: 'image/png' };
    const normalizedCoverMime =
      validCover.mediaType.trim().toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : validCover.mediaType.trim().toLowerCase();
    const coverExt = extensionForMime(normalizedCoverMime);
    coverAssetId = 'cover-image';
    coverImgHref = `media/cover.${coverExt}`;
    assetItems.push({
      id: coverAssetId,
      href: coverImgHref,
      mediaType: normalizedCoverMime,
      bytes: validCover.bytes,
      properties: 'cover-image',
    });
  } else {
    coverAssetId = `asset-${assetItems.length + 1}`;
    coverImgHref = registerSvgPlate('cover', buildShelfCoverSvg(ir, editionDisplay), 'cover-image');
  }
  chapters.push({
    id: 'ch-cover',
    href: 'cover.xhtml',
    title: 'Cover',
    xhtml: wrapXhtml(
      `${ir.title} — Cover`,
      `<section class="cover-page"><figure class="cover-figure"><img src="${escapeXml(coverImgHref)}" alt="${escapeXml(ir.title)}"/></figure></section>`
    ),
  });

  const crestHref = registerSvgPlate(
    'kinloom-crest',
    `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-2 -2 28 28" fill="none"><rect x="-1.5" y="-1.5" width="27" height="27" rx="4" fill="#FCF9F2" stroke="#9E7B46" stroke-width="0.9"/>${renderKinloomMarkPaths('#1B2A4A', '#9E7B46')}</svg>`
  );

  // 1. Frontispiece (dedicated leaf when present)
  const fpHref = ir.frontispiece ? registerRasterImage(ir.frontispiece.file) : null;
  const fpPersonTarget = ir.frontispiece?.linkedPersonId
    ? personTargetById.get(ir.frontispiece.linkedPersonId)
    : undefined;
  if (ir.frontispiece && fpHref) {
    chapters.push({
      id: 'ch-frontispiece',
      href: 'frontispiece.xhtml',
      title: 'Frontispiece',
      xhtml: wrapXhtml(
        'Frontispiece',
        `<section class="frontispiece-page">
  <figure class="frontispiece">
    <img src="${escapeXml(fpHref)}" alt="${escapeXml(fpPersonTarget ? `Frontispiece portrait of ${fpPersonTarget.displayName}` : 'Frontispiece portrait')}"/>
    <figcaption>${escapeXml(ir.frontispiece.caption)}.${
      ir.frontispiece.metaParts.length > 0 ? ` ${escapeXml(ir.frontispiece.metaParts.join(' · '))}.` : ''
    }${fpPersonTarget ? ` <a href="${escapeXml(fpPersonTarget.href)}">See biographical dossier</a>.` : ''}</figcaption>
  </figure>
</section>`
      ),
    });
  }

  // 2. Title Page & Copyright / Edition Notice
  const singleVolumeTitleParts =
    ir.volumes.length === 1 && ir.volumes[0] ? resolveVolumeDisplayTitle(ir, ir.volumes[0]) : null;
  const epubDisplayTitle = singleVolumeTitleParts?.mainTitle ?? ir.title;
  const epubVolumeSubtitle = singleVolumeTitleParts?.volumeSubtitle ?? null;
  const copyrightArchiveHtml = ir.digitalArchive
    ? `\n  <p class="archive-link"><strong>Online Archive:</strong> <a href="${escapeXml(ir.digitalArchive.url)}">${escapeXml(ir.digitalArchive.displayUrl)}</a>${
        ir.digitalArchive.accessScope === 'private-origin'
          ? ' — Sign-in required for private family archive access.'
          : ''
      }</p>`
    : '';
  chapters.push({
    id: 'ch-title',
    href: 'title.xhtml',
    title: 'Title & Copyright Notice',
    xhtml: wrapXhtml(
      epubDisplayTitle,
      `<section class="title-page">
  <p class="kicker">${escapeXml(ir.familyName.toUpperCase())} · ARCHIVAL MONOGRAPH</p>
  <h1>${escapeXml(epubDisplayTitle)}</h1>
  ${epubVolumeSubtitle ? `<p class="volume-subtitle">${escapeXml(epubVolumeSubtitle)}</p>` : ''}
  <p class="subtitle">${escapeXml(ir.subtitle)}</p>
  ${ir.dedication ? `<blockquote class="dedication"><p>${escapeXml(ir.dedication)}</p></blockquote>` : ''}
  <p class="press-brand"><img src="${escapeXml(crestHref)}" alt="" class="crest-icon"/> <strong>Kinloom Archival Press</strong> · ${escapeXml(editionDisplay)} · ${escapeXml(editionYear)}</p>
</section>
<section class="copyright-leaf" aria-label="Copyright and Edition Notice">
  <p>© ${escapeXml(editionYear)} ${escapeXml(ir.familyName)} Archive. Published by Kinloom Archival Press. Historical public-domain photographs and records remain in the public domain as credited in the endnotes.</p>${copyrightArchiveHtml}
  <p>${escapeXml(ir.privacyNotice)}</p>
  <p>Compiled and typeset in accordance with <em>The Chicago Manual of Style</em> (17th edition) and the Genealogical Proof Standard of the Board for Certification of Genealogists.</p>
  <p class="mono">${ir.stats.includedPeople} individuals · ${ir.stats.includedEvents} events · ${ir.stats.includedPlaces} localities · ${ir.stats.includedSources} cited sources · SHA-256 ${escapeXml(shortHash)}</p>
</section>`
    ),
  });

  // 3. Archival Preface & Methodology
  if (ir.preface) {
    const pf = ir.preface;
    const invRows = pf.inventoryRows
      .map((r) => `<tr><td>${escapeXml(r.category)}</td><td class="num">${r.count}</td></tr>`)
      .join('\n');
    const tierItems = pf.confidenceTiers
      .map(
        (t) =>
          `<li><span class="badge badge-${t.tier}">${escapeXml(t.label)}</span> — ${escapeXml(t.description)}</li>`
      )
      .join('\n');
    chapters.push({
      id: 'ch-preface',
      href: 'preface.xhtml',
      title: pf.heading,
      xhtml: wrapXhtml(
        pf.heading,
        `<section>
  <h1>${escapeXml(pf.heading)}</h1>
  <p class="section-sub">${escapeXml(pf.subtitle)}</p>
  <p class="bio-opening">${escapeXml(pf.openingParagraph)}</p>
  <p>${escapeXml(pf.privacyParagraph)}</p>
  <p><strong>Editorial &amp; Dating Conventions.</strong> ${escapeXml(pf.conventionsBody).replace(/\bc\.(?=\s)/g, '<em>c.</em>')}</p>
  <p><strong>Genealogical Proof Standard.</strong> ${escapeXml(pf.gpsBody)}</p>
  <h2>Archive Inventory</h2>
  <table><thead><tr><th scope="col">Category</th><th scope="col" class="num">Count</th></tr></thead><tbody>
${invRows}
  </tbody></table>
  <h2>Evidentiary Confidence Tiers</h2>
  <ul class="tier-list">
${tierItems}
  </ul>
</section>`
      ),
    });
  }

  // 3b. Front-Matter Modern Family Quick Finder (when present)
  if (ir.quickFinder) {
    const qf = ir.quickFinder;
    const groupSections = qf.groups
      .map((grp) => {
        const rows = grp.entries
          .map((e) => {
            const regText = formatDisplayRegisterNumber(e.registerNumber);
            const volReg = `Vol. ${formatVolumeRoman(e.volumeNumber)} · ${regText}`;
            const target = personTargetById.get(e.personId);
            const nameCell = target
              ? `<a href="${escapeXml(target.href)}"><strong>${escapeXml(e.displayName)}</strong></a>`
              : `<strong>${escapeXml(e.displayName)}</strong>`;
            const lifeCell = e.lifespan ? ` <span class="mono">(${escapeXml(e.lifespan)})</span>` : '';
            return `<tr><td>${nameCell}${lifeCell}</td><td>${escapeXml(e.relationLabel)}</td><td class="mono">${escapeXml(volReg)}</td></tr>`;
          })
          .join('\n');
        return `  <h2>${escapeXml(grp.heading)}</h2>\n  <table class="quick-finder-table"><thead><tr><th scope="col">Relative</th><th scope="col">Relation</th><th scope="col">Vol. &amp; Register</th></tr></thead><tbody>\n${rows}\n  </tbody></table>`;
      })
      .join('\n');
    chapters.push({
      id: 'ch-quick-finder',
      href: 'quick-finder.xhtml',
      title: qf.heading,
      xhtml: wrapXhtml(
        qf.heading,
        `<section class="quick-finder">\n  <h1>${escapeXml(qf.heading)}</h1>\n  <p class="section-sub">${escapeXml(qf.subtitle)}</p>\n${groupSections}\n</section>`
      ),
    });
  }

  // 4. Family Overview & Synoptic Timeline SVG
  const timelineSvg = ir.overview?.timelineSvgByTrim['quarto-8.5x11'] ?? '';
  const overviewMilestones = ir.overview?.milestonesByTrim['quarto-8.5x11'] ?? [];
  if (ir.overview && (timelineSvg.length > 0 || overviewMilestones.length > 0)) {
    const tlHref = timelineSvg.length > 0 ? registerSvgPlate('synoptic-timeline', timelineSvg) : null;
    const msRows = overviewMilestones
      .map(
        (m) =>
          `<tr><td class="mono">${escapeXml(m.year)}</td><td>${escapeXml(m.body)}${m.placeLabel ? ` <em>(${escapeXml(m.placeLabel)})</em>` : ''}</td></tr>`
      )
      .join('\n');
    chapters.push({
      id: 'ch-overview',
      href: 'overview.xhtml',
      title: ir.overview.heading,
      xhtml: wrapXhtml(
        ir.overview.heading,
        `<section>
  <h1>${escapeXml(ir.overview.heading)}</h1>
  <p class="section-sub">${escapeXml(ir.overview.subtitle)}</p>
  ${tlHref ? `<figure class="svg-plate"><img src="${escapeXml(tlHref)}" alt="Synoptic Lifespan Timeline"/></figure>` : ''}
  ${msRows ? `<h2>Representative Chronological Milestones</h2><table><thead><tr><th scope="col">Year</th><th scope="col">Milestone</th></tr></thead><tbody>\n${msRows}\n</tbody></table>` : ''}
</section>`
      ),
    });
  }

  // 5. Ancestor Pedigree Charts SVGs (prefer individual landscape plates in e-readers so each chart fills screen cleanly!)
  const pedigreePlates =
    ir.pedigreePlatesByTrim?.['us-letter-landscape'] ?? ir.pedigreePlatesByTrim?.['quarto-8.5x11'] ?? [];
  if (pedigreePlates.length > 0) {
    const plateBlocks = pedigreePlates.map((plate, idx) => {
      const cleanSvg = cleanPedigreeSvgForEpub(plate.svg);
      const svgHref = registerSvgPlate(`pedigree-${idx + 1}`, cleanSvg);
      return `<section class="pedigree-section">
  <h2>${escapeXml(plate.heading)}</h2>
  <p class="section-sub">${escapeXml(plate.subtitle)}</p>
  <figure class="svg-plate"><img src="${escapeXml(svgHref)}" alt="${escapeXml(plate.heading)}"/></figure>
</section>`;
    });
    chapters.push({
      id: 'ch-pedigree',
      href: 'pedigree.xhtml',
      title: 'Ancestor Pedigree Charts',
      xhtml: wrapXhtml(
        'Ancestor Pedigree Charts',
        `<h1>Ancestor Pedigree Charts</h1>\n${plateBlocks.join('\n')}`
      ),
    });
  }

  // 6. Lineage Chapters & Biographical Dossiers (with Chapter Roster + inline embedded photos!)
  const renderStubSegmentsXhtml = (segs: readonly BookIrStubSegment[]): string =>
    segs
      .map((s) => {
        if (s.middot) return ' · ';
        let txt = escapeXml(s.text);
        if (s.bold && s.italic) txt = `<strong><em>${txt}</em></strong>`;
        else if (s.bold) txt = `<strong>${styleCircaXhtml(txt)}</strong>`;
        else if (s.italic) txt = `<em>${txt}</em>`;
        else txt = styleCircaXhtml(txt);
        const target = s.personRefId && s.personInScope ? personTargetById.get(s.personRefId) : undefined;
        return target ? `<a href="${escapeXml(target.href)}">${txt}</a>` : txt;
      })
      .join('');

  let chapterCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      chapterCounter += 1;
      const roman = chapter.romanNumeral ?? String(chapter.number);
      const rosterItems = chapter.people
        .map(
          (p) =>
            `    <li><a href="#${escapeXml(safeXmlId('person', p.id))}">${escapeXml(
              (p.registerNumber
                ? `${formatDisplayRegisterNumber(p.registerNumber)} `
                : p.dossierNumber
                  ? `${p.dossierNumber}. `
                  : '') + p.displayName
            )}</a> <span class="mono">(${styleCircaXhtml(escapeXml(p.lifespan))})</span></li>`
        )
        .join('\n');

      const bodyParts: string[] = [
        `<header class="chapter-opener">`,
        `  <p class="kicker">Chapter ${escapeXml(roman)}</p>`,
        `  <h1>${escapeXml(chapter.title)}</h1>`,
        chapter.subtitle ? `  <p class="section-sub">${escapeXml(chapter.subtitle)}</p>` : '',
        chapter.people.length > 0
          ? `  <nav class="chapter-roster" aria-label="Biographical Dossiers in Chapter ${escapeXml(roman)}">\n    <p class="kicker">Biographical Dossiers in This Chapter (${chapter.people.length})</p>\n    <ol class="roster-list">\n${rosterItems}\n    </ol>\n  </nav>`
          : '',
        `</header>`,
      ].filter(Boolean);

      const currentChHref = `ch-${String(chapterCounter).padStart(3, '0')}.xhtml`;
      if (chapter.errataEntries && chapter.errataEntries.length > 0) {
        const errRows = chapter.errataEntries
          .map(
            (e) =>
              `<tr><td class="mono">${escapeXml(formatDisplayRegisterNumber(e.registerNumber))}</td><td>Vol. ${escapeXml(formatVolumeRoman(e.priorVolumeNumber))} (${e.priorEditionYear})</td><td><strong>${escapeXml(e.displayName)}</strong></td><td>${escapeXml(e.changes.join('; '))}</td></tr>`
          )
          .join('\n');
        bodyParts.push(
          `<section class="errata-section"><h2>Additions &amp; Corrections</h2><table><thead><tr><th scope="col">Reg. No.</th><th scope="col">Prior Edition</th><th scope="col">Individual</th><th scope="col">Correction</th></tr></thead><tbody>\n${errRows}\n</tbody></table></section>`
        );
      }
      for (const person of chapter.people) {
        const anchorId = safeXmlId('person', person.id);
        const displayReg = formatDisplayRegisterNumber(person.registerNumber ?? '');

        if (person.entryKind === 'living_minimal') {
          const spouses = person.kinship?.spouses ?? [];
          const children = person.kinship?.children ?? [];
          const spouseHtml =
            spouses.length > 0
              ? `<p class="living-line"><strong>${spouses.length === 1 ? 'Spouse' : 'Spouses'}:</strong> ${spouses
                  .map((s) => {
                    const span = s.lifespan ? ` (${escapeXml(s.lifespan)})` : '';
                    const reg = s.registerNumber
                      ? ` (${escapeXml(formatDisplayRegisterNumber(s.registerNumber))})`
                      : '';
                    return `${escapeXml(s.displayName)}${span}${reg}`;
                  })
                  .join('; ')}</p>`
              : '';
          const childHtml =
            children.length > 0
              ? `<p class="living-line"><strong>${children.length === 1 ? 'Child' : 'Children'}:</strong> ${children
                  .map((c, ci) => {
                    const num = c.numeral ?? `${ci + 1}.`;
                    const span = c.lifespan ? ` (${escapeXml(c.lifespan)})` : '';
                    const reg = c.registerNumber
                      ? ` [${escapeXml(formatDisplayRegisterNumber(c.registerNumber))}]`
                      : '';
                    return `<em>${escapeXml(num)}</em> ${escapeXml(c.displayName)}${span}${reg}`;
                  })
                  .join('; ')}</p>`
              : '';
          const contHtml = person.continuationCitation
            ? `<p class="continuation-callout"><em>${escapeXml(person.continuationCitation)}</em></p>`
            : '';
          const livingMeta = (displayReg ? `${displayReg} · ` : '') + person.lifespan;
          bodyParts.push(
            `<article class="living-unit" id="${escapeXml(anchorId)}">\n  <h2>${escapeXml(person.displayName)} <span class="mono">(${escapeXml(livingMeta)})</span></h2>\n  ${contHtml}\n  ${spouseHtml}\n  ${childHtml}\n</article>`
          );
          continue;
        }

        const genPrefix = person.preProgenitorSuperscript
          ? `Pre-Progenitor Gen. ${person.preProgenitorSuperscript} · `
          : person.generationRoman
            ? `Generation ${person.generationRoman} · `
            : '';
        const dossierFullHref = `${currentChHref}#${anchorId}`;
        const dossierShortLabel = displayReg
          ? `${displayReg} ${person.displayName}`
          : person.dossierNumber
            ? `§${person.dossierNumber} ${person.displayName}`
            : person.displayName;
        const metaPrefix = displayReg ? `${displayReg} · ${genPrefix}` : genPrefix;

        bodyParts.push(`<article class="dossier" id="${escapeXml(anchorId)}">`);
        bodyParts.push(`  <h2>${escapeXml(person.displayName)}</h2>`);
        bodyParts.push(`  <p class="lifespan">${escapeXml(metaPrefix + person.lifespan)}</p>`);
        if (person.continuationCitation) {
          bodyParts.push(
            `  <p class="continuation-callout"><em>${escapeXml(person.continuationCitation)}</em></p>`
          );
        }
        if (person.errataNotes && person.errataNotes.length > 0) {
          bodyParts.push(
            `  <p class="errata-note"><em>Archival update: ${escapeXml(person.errataNotes.join('; '))}.</em></p>`
          );
        }

        const portraitHref = registerRasterImage(person.portraitFile);
        if (portraitHref) {
          const cap = [person.portraitCaption || person.displayName, person.portraitProvenance]
            .filter(Boolean)
            .join(' · ');
          bodyParts.push(
            `  <figure class="portrait-cameo"><img src="${escapeXml(portraitHref)}" alt="${escapeXml(person.displayName)}"/><figcaption>${styleCircaXhtml(escapeXml(cap))}.</figcaption></figure>`
          );
        }

        // Orientation Callout (Prototype v2 parity)
        if (person.lineageContext) {
          const lc = person.lineageContext;
          const anchorTarget =
            lc.anchorPersonId && lc.anchorPersonId !== person.id
              ? personTargetById.get(lc.anchorPersonId)
              : undefined;
          const summaryHtml =
            lc.summarySegments && lc.summarySegments.length > 0
              ? lc.summarySegments
                  .map((seg) => {
                    const textHtml = escapeXml(seg.text);
                    const target =
                      seg.personRefId && seg.personInScope
                        ? personTargetById.get(seg.personRefId)
                        : undefined;
                    const styled = seg.bold
                      ? `<strong>${textHtml}</strong>`
                      : seg.italic
                        ? `<em>${textHtml}</em>`
                        : textHtml;
                    return target ? `<a href="${escapeXml(target.href)}">${styled}</a>` : styled;
                  })
                  .join('')
              : escapeXml(lc.summaryText);
          const descentHtml =
            lc.descentTrail && lc.descentTrail.length > 0
              ? `<p class="lineage-descent"><em>Descent:</em> ${lc.descentTrail
                  .map((step) => {
                    const target = personTargetById.get(step.personId);
                    return target
                      ? `<a href="${escapeXml(target.href)}">${escapeXml(step.shortName)}</a>`
                      : escapeXml(step.shortName);
                  })
                  .join(' · ')}.</p>`
              : '';
          const anchorLinkHtml = anchorTarget
            ? ` <a class="lineage-anchor-link" href="${escapeXml(anchorTarget.href)}">${anchorTarget.dossierNumber ? `§${anchorTarget.dossierNumber}` : escapeXml(anchorTarget.displayName)}</a>`
            : '';
          bodyParts.push(
            `  <aside class="lineage-callout"><p class="lineage-kicker">${escapeXml(lc.kickerLabel)}${anchorLinkHtml}</p><p class="lineage-summary">${summaryHtml}</p>${descentHtml}</aside>`
          );
        }

        // Vital & Kinship Summary Box
        const vitalRows: string[] = [];
        const bLbl = person.vitalBirthLabel === 'BAPTIZED' ? 'Baptized' : 'Born';
        const dLbl = person.vitalDeathLabel === 'BURIED' ? 'Buried' : 'Died';
        const bLine =
          person.vitalBirthLine ??
          ([person.birthDateLabel, person.birthPlace].filter(Boolean).join(' · ') || '');
        const dLine =
          person.vitalDeathLine ??
          ([person.deathDateLabel, person.deathPlace].filter(Boolean).join(' · ') || '');
        if (bLine) vitalRows.push(`<li><strong>${bLbl}:</strong> ${styleCircaXhtml(escapeXml(bLine))}</li>`);
        if (dLine) vitalRows.push(`<li><strong>${dLbl}:</strong> ${styleCircaXhtml(escapeXml(dLine))}</li>`);

        const kin = person.kinship;
        if (kin) {
          const fmtKinList = (list: typeof kin.parents): string =>
            list
              .map((k) => {
                const span = k.lifespan ? ` (${styleCircaXhtml(escapeXml(k.lifespan))})` : '';
                const mar =
                  !k.isLiving && k.marriageDateLabel
                    ? ` <em>(m. ${escapeXml(k.marriageDateLabel)})</em>`
                    : '';
                const target = k.inScope && !k.isLiving ? personTargetById.get(k.personId) : undefined;
                const nameHtml = target
                  ? `<a href="${escapeXml(target.href)}">${escapeXml(k.displayName)}</a>`
                  : escapeXml(k.displayName);
                const coPar = k.coParentLabel ? ` <em>(${escapeXml(k.coParentLabel)})</em>` : '';
                return `${k.numeral ? `<em>${escapeXml(k.numeral)}</em> ` : ''}${nameHtml}${span}${mar}${coPar}`;
              })
              .join('; ');

          const twoHop = person.lineageContext?.twoHopRelatives;

          if (kin.parents.length > 0) {
            const bioP = kin.parents.filter((p) => !p.isAdoptive);
            const adoptP = kin.parents.filter((p) => p.isAdoptive);
            if (bioP.length > 0 && adoptP.length > 0) {
              vitalRows.push(
                `<li><strong>${bioP.length === 1 ? 'Biological Parent' : 'Biological Parents'}:</strong> ${fmtKinList(bioP)}</li>`
              );
              vitalRows.push(
                `<li><strong>${adoptP.length === 1 ? 'Adoptive Parent' : 'Adoptive Parents'}:</strong> ${fmtKinList(adoptP)}</li>`
              );
            } else if (adoptP.length > 0) {
              vitalRows.push(
                `<li><strong>${adoptP.length === 1 ? 'Adoptive Parent' : 'Adoptive Parents'}:</strong> ${fmtKinList(adoptP)}</li>`
              );
            } else {
              vitalRows.push(
                `<li><strong>${kin.parents.length === 1 ? 'Parent' : 'Parents'}:</strong> ${fmtKinList(kin.parents)}</li>`
              );
            }
          }
          if (twoHop && twoHop.label === 'Grandparents (2-Hop)' && twoHop.links.length > 0) {
            vitalRows.push(
              `<li><strong>${escapeXml(twoHop.label)}:</strong> ${fmtKinList(twoHop.links)}</li>`
            );
          }
          if (kin.spouses.length > 0) {
            vitalRows.push(
              `<li><strong>${kin.spouses.length === 1 ? 'Spouse' : 'Spouses'}:</strong> ${fmtKinList(kin.spouses)}</li>`
            );
          }
          if (twoHop && twoHop.label === 'Parents-in-law (2-Hop)' && twoHop.links.length > 0) {
            vitalRows.push(
              `<li><strong>${escapeXml(twoHop.label)}:</strong> ${fmtKinList(twoHop.links)}</li>`
            );
          }
          if (kin.children.length > 0) {
            vitalRows.push(
              `<li><strong>${kin.children.length === 1 ? 'Child' : `Children (${kin.children.length})`}:</strong> ${fmtKinList(kin.children)}</li>`
            );
          }
          if (!person.stubContext && kin.siblings && kin.siblings.length > 0) {
            vitalRows.push(
              `<li><strong>${kin.siblings.length === 1 ? 'Sibling' : `Siblings (${kin.siblings.length})`}:</strong> ${fmtKinList(kin.siblings)}</li>`
            );
          }
          if (!person.stubContext && kin.halfSiblings && kin.halfSiblings.length > 0) {
            vitalRows.push(
              `<li><strong>${kin.halfSiblings.length === 1 ? 'Half-Sibling' : `Half-Siblings (${kin.halfSiblings.length})`}:</strong> ${fmtKinList(kin.halfSiblings)}</li>`
            );
          }
        }
        if (vitalRows.length > 0) {
          bodyParts.push(`  <ul class="vital-box">\n    ${vitalRows.join('\n    ')}\n  </ul>`);
        }

        if (person.narrativeLeadTitle) {
          bodyParts.push(`  <h3 class="bio-subhead">${escapeXml(person.narrativeLeadTitle)}</h3>`);
        }

        // Interleave inline proof exhibits directly inside biography prose (rail exhibits first so Fig. 1 precedes Fig. 2!)
        const exhibits = person.inlineExhibits ?? [];
        const leadRailExhibits = exhibits.filter((ex) => ex.placement === 'rail');
        const proseExhibits = exhibits.filter((ex) => ex.placement !== 'rail');
        const exhibitsByBlock = new Map<number, BookIrInlineExhibit[]>();
        const unanchoredExhibits: BookIrInlineExhibit[] = [];
        const blocks = person.narrativeBlocks ?? [];

        for (const rEx of leadRailExhibits) {
          if (blocks.length > 0) {
            const rAnchor = Math.max(0, Math.min(blocks.length - 1, rEx.afterBlockIndex ?? 0));
            const list = exhibitsByBlock.get(rAnchor) ?? [];
            list.push(rEx);
            exhibitsByBlock.set(rAnchor, list);
          } else {
            unanchoredExhibits.push(rEx);
          }
        }
        for (const ex of proseExhibits) {
          if (
            blocks.length > 0 &&
            ex.afterBlockIndex !== undefined &&
            ex.afterBlockIndex >= 0 &&
            ex.afterBlockIndex < blocks.length
          ) {
            const list = exhibitsByBlock.get(ex.afterBlockIndex) ?? [];
            list.push(ex);
            exhibitsByBlock.set(ex.afterBlockIndex, list);
          } else {
            unanchoredExhibits.push(ex);
          }
        }

        const renderInlineExhibitXhtml = (ex: BookIrInlineExhibit): string => {
          const imgHref = registerRasterImage(ex.file);
          const noteLinks =
            ex.footnoteNums.length > 0
              ? ` · ${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${ex.footnoteNums
                  .map((n) => {
                    if (!hasEndnotes) return String(n);
                    const refId = noteTracker.allocateRefId(
                      n,
                      currentChHref,
                      dossierFullHref,
                      dossierShortLabel
                    );
                    return `<a id="${escapeXml(refId)}" epub:type="noteref" href="endnotes.xhtml#endnote-${n}">${n}</a>`;
                  })
                  .join(', ')}`
              : '';
          return `  <figure class="proof-exhibit" id="${escapeXml(anchorId)}-fig-${ex.figNum}">
    ${imgHref ? `<img src="${escapeXml(imgHref)}" alt="${escapeXml(`Fig. ${ex.figNum} archival exhibit`)}"/>` : ''}
    <figcaption><strong>Fig. ${ex.figNum}${noteLinks}</strong>${ex.provenanceLine ? ` <span class="prov">(${escapeXml(ex.provenanceLine)})</span>` : ''} — ${escapeXml(ex.caption)}</figcaption>
  </figure>`;
        };

        if (blocks.length > 0) {
          blocks.forEach((blk, bIdx) => {
            bodyParts.push(
              renderNarrativeBlockXhtml(
                blk,
                hasEndnotes,
                anchorId,
                noteTracker,
                currentChHref,
                dossierFullHref,
                dossierShortLabel
              )
            );
            for (const ex of exhibitsByBlock.get(bIdx) ?? []) {
              bodyParts.push(renderInlineExhibitXhtml(ex));
            }
          });
        } else if (person.biographyParagraphs.length > 0) {
          person.biographyParagraphs.forEach((para, pIdx) => {
            bodyParts.push(`  <p${pIdx === 0 ? ' class="bio-opening"' : ''}>${escapeXml(para)}</p>`);
          });
        } else if (person.stubContext?.leadSegments) {
          bodyParts.push(`  <p>${renderStubSegmentsXhtml(person.stubContext.leadSegments)}</p>`);
        }

        for (const ex of unanchoredExhibits) {
          bodyParts.push(renderInlineExhibitXhtml(ex));
        }

        // Stub-person Archival Context Table + Cited Sources & Scans
        if (person.stubContext) {
          if (person.stubContext.rows.length > 0) {
            bodyParts.push(`  <table class="context-ledger"><tbody>`);
            for (const row of person.stubContext.rows) {
              bodyParts.push(
                `    <tr><th scope="row">${escapeXml(row.label)}</th><td>${renderStubSegmentsXhtml(row.segments)}</td></tr>`
              );
            }
            bodyParts.push(`  </tbody></table>`);
          }
          if (person.stubContext.citedSources.length > 0 || person.stubContext.archivalScans.length > 0) {
            bodyParts.push(
              `  <h3>Cited Archival Sources &amp; Documentary Evidence</h3>\n  <ul class="stub-sources">`
            );
            for (const cs of person.stubContext.citedSources) {
              const refId =
                cs.citationNum !== null && hasEndnotes
                  ? noteTracker.allocateRefId(
                      cs.citationNum,
                      currentChHref,
                      dossierFullHref,
                      dossierShortLabel
                    )
                  : undefined;
              const noteLink =
                cs.citationNum !== null && hasEndnotes
                  ? `<a${refId ? ` id="${escapeXml(refId)}"` : ''} epub:type="noteref" href="endnotes.xhtml#endnote-${cs.citationNum}" class="mono"><strong>Note ${cs.citationNum}:</strong></a> `
                  : cs.citationNum !== null
                    ? `<strong class="mono">Note ${cs.citationNum}:</strong> `
                    : '';
              bodyParts.push(
                `    <li>${noteLink}${sanitizeCitationXhtml(cs.formattedHtml, cs.formattedText)}</li>`
              );
            }
            for (const scan of person.stubContext.archivalScans) {
              bodyParts.push(
                `    <li><strong class="mono">Archival Scan:</strong> <em>${escapeXml(scan)}</em></li>`
              );
            }
            bodyParts.push(`  </ul>`);
          }
        }

        // Chronological Life Events (suppress duplicate place echo when already embedded in titleLabel, and link to Gazetteer!)
        if (person.events.length > 0) {
          bodyParts.push(
            '  <h3>Chronological Life Events</h3>\n  <table class="events-table"><thead><tr><th scope="col">Date</th><th scope="col">Event &amp; Locality</th><th scope="col">Tier</th></tr></thead><tbody>'
          );
          for (const ev of person.events) {
            const titleTxt = ev.titleLabel ?? (ev.description ? `${ev.kind}: ${ev.description}` : ev.kind);
            const rawPlaceDisp = ev.placeLabel ?? (!ev.titleLabel ? ev.placeName : undefined);
            const linkedGazId = (ev.placeIds ?? []).find((pid) => gazetteerIds.has(pid));
            const placeHtml = rawPlaceDisp
              ? linkedGazId && hasGazetteer
                ? ` — <a href="gazetteer.xhtml#${escapeXml(safeXmlId('gaz', linkedGazId))}"><em>${escapeXml(rawPlaceDisp)}</em></a>`
                : ` — <em>${escapeXml(rawPlaceDisp)}</em>`
              : '';
            const cites = renderCiteSuperscriptXhtml(
              ev.citationIndices,
              hasEndnotes,
              noteTracker,
              currentChHref,
              dossierFullHref,
              dossierShortLabel
            );
            const tierLbl = ev.confidenceLabel ?? 'Confirmed';
            const tierKey = ev.confidenceTier ?? 'confirmed';
            bodyParts.push(
              `    <tr><td class="mono">${styleCircaXhtml(escapeXml(ev.dateLabel))}</td><td>${styleCircaXhtml(escapeXml(titleTxt))}${placeHtml}${cites}</td><td><span class="badge badge-${tierKey}">${escapeXml(tierLbl)}</span></td></tr>`
            );
          }
          bodyParts.push('  </tbody></table>');
        }

        // Per-person Exhibition Plates
        for (const plate of person.personExhibitionPlates ?? []) {
          const pHref = registerRasterImage(plate.file);
          if (pHref) {
            const captionLead = joinSeamlessPlateCaption(plate.plateNumber, plate.title, plate.context);
            bodyParts.push(
              `  <figure class="exhibition-plate"><img src="${escapeXml(pHref)}" alt="${escapeXml(`Plate ${plate.plateNumber} archival plate`)}"/><figcaption>${captionLead}${plate.metaLine ? ` <em>(${renderStyledPlateTextXhtml(plate.metaLine)})</em>` : ''}</figcaption></figure>`
            );
          }
        }

        bodyParts.push('</article>');
      }

      const id = `ch-${String(chapterCounter).padStart(3, '0')}`;
      chapters.push({
        id,
        href: `${id}.xhtml`,
        title: chapter.title,
        xhtml: wrapXhtml(chapter.title, bodyParts.join('\n')),
      });
    }
  }

  // 7. Selected Archival Plates & Historic Sites Gallery
  const allGalleryCards = ir.volumes.flatMap((v) => v.galleryPlates ?? []);
  const renderedGalleryFigures: string[] = [];
  for (const card of allGalleryCards) {
    const gHref = registerRasterImage(card.file);
    if (gHref) {
      const captionLead = joinSeamlessPlateCaption(card.plateNumber, card.title, card.context);
      renderedGalleryFigures.push(
        `<figure class="exhibition-plate">
  <img src="${escapeXml(gHref)}" alt="${escapeXml(`Plate ${card.plateNumber} archival plate`)}"/>
  <figcaption>${captionLead}${card.metaLine || card.rightsLine ? ` <em>(${renderStyledPlateTextXhtml(card.metaLine || card.rightsLine)})</em>` : ''}</figcaption>
</figure>`
      );
    }
  }
  if (renderedGalleryFigures.length > 0) {
    chapters.push({
      id: 'ch-plates',
      href: 'plates.xhtml',
      title: 'Selected Archival Plates & Historic Sites',
      xhtml: wrapXhtml(
        'Selected Archival Plates & Historic Sites',
        `<h1>Selected Archival Plates &amp; Historic Sites</h1>\n${renderedGalleryFigures.join('\n')}`
      ),
    });
  }

  // 8. Historical Place Gazetteer (full untruncated resident links!)
  const atlas = ir.migrationAtlasByTrim?.['quarto-8.5x11'];
  const hasAtlas = Boolean(atlas && atlas.stopCount > 0 && atlas.svg.length > 0);
  if (hasGazetteer) {
    const items = ir.gazetteer
      .map((p) => {
        const accessibleStopColor = p.stopColor?.toUpperCase() === '#9A7434' ? '#7D5D26' : p.stopColor;
        const stopColAttr =
          accessibleStopColor && /^#[0-9A-Fa-f]{6}$/.test(accessibleStopColor)
            ? ` style="background:${accessibleStopColor}"`
            : '';
        const stopBadge =
          p.stopNumber !== undefined ? `<span class="atlas-stop"${stopColAttr}>${p.stopNumber}</span> ` : '';
        const meta = [p.placeTypeLabel, p.coordinatesLabel].filter(Boolean).join(' · ');
        const thumbHref = registerRasterImage(p.thumbnailFile);
        const linkedPeopleLinks = (p.linkedPersonIds ?? [])
          .map((pid) => personTargetById.get(pid))
          .filter(
            (
              t
            ): t is {
              readonly href: string;
              readonly displayName: string;
              readonly dossierNumber?: number | undefined;
            } => Boolean(t)
          )
          .map(
            (t) =>
              `<a href="${escapeXml(t.href)}">${t.dossierNumber ? `§${t.dossierNumber} ` : ''}${escapeXml(t.displayName)}</a>`
          )
          .join(', ');
        return `<li id="${escapeXml(safeXmlId('gaz', p.id))}">
  ${stopBadge}<strong>${escapeXml(p.fullName ?? p.name)}</strong>${meta ? ` <span class="mono">(${escapeXml(meta)})</span>` : ''}
  ${thumbHref ? `<figure class="gaz-thumb"><img src="${escapeXml(thumbHref)}" alt="${escapeXml(`Historical view of ${p.name}`)}"/>${p.thumbnailCaption ? `<figcaption>${escapeXml(p.thumbnailCaption)}</figcaption>` : ''}</figure>` : ''}
  ${p.summary ? `<p>${escapeXml(p.summary)}</p>` : ''}
  ${linkedPeopleLinks ? `<p class="gaz-refs"><em>Documented dossiers:</em> ${linkedPeopleLinks}</p>` : ''}
</li>`;
      })
      .join('\n');

    chapters.push({
      id: 'ch-gazetteer',
      href: 'gazetteer.xhtml',
      title: 'Historical Place Gazetteer',
      xhtml: wrapXhtml(
        'Historical Place Gazetteer',
        `<h1>Historical Place Gazetteer</h1>
<p class="section-sub">${escapeXml(pluralize(ir.gazetteer.length, 'documented locality', 'documented localities'))}${hasAtlas ? ` · Numbered markers (1–${atlas?.stopCount}) correspond to the <a href="atlas.xhtml">Archival Migration Atlas</a>.` : ''}</p>
<ul class="gazetteer-list">\n${items}\n</ul>`
      ),
    });
  }

  // 9. Archival Migration Atlas SVG Map
  if (hasAtlas && atlas) {
    const atlasHref = registerSvgPlate('migration-atlas', atlas.svg.replace(/#9A7434/gi, '#7D5D26'));
    chapters.push({
      id: 'ch-atlas',
      href: 'atlas.xhtml',
      title: atlas.heading,
      xhtml: wrapXhtml(
        atlas.heading,
        `<h1>${escapeXml(atlas.heading)}</h1>
<p class="section-sub">${escapeXml(atlas.subtitle)}</p>
<figure class="svg-plate"><img src="${escapeXml(atlasHref)}" alt="Archival Migration Atlas"/></figure>`
      ),
    });
  }

  // 10. Source Citations & Provenance Endnotes (with bidirectional back-links & citing-dossier locators)
  if (hasEndnotes) {
    const items = ir.endnotes
      .map((n) => {
        const fallback = [n.title, n.author, n.date].filter(Boolean).join('. ');
        const formatted = sanitizeCitationXhtml(n.formattedHtml, n.formattedText ?? fallback);
        const urlLink =
          n.url && /^https?:\/\//i.test(n.url)
            ? ` <a href="${escapeXml(n.url)}" class="ext-url">[Archival Record]</a>`
            : '';
        const citingMap = noteTracker.citingDossiersByNote.get(n.index);
        const citingEntries = citingMap ? [...citingMap.values()] : [];
        const citedInMarkup =
          citingEntries.length > 0
            ? ` <span class="idx-mentions">[Cited in ${citingEntries
                .slice(0, 6)
                .map((c) => `<a href="${escapeXml(c.href)}">${escapeXml(c.label)}</a>`)
                .join(', ')}${citingEntries.length > 6 ? `, +${citingEntries.length - 6} more` : ''}]</span>`
            : '';
        const firstBackHref = noteTracker.firstRefHrefByNote.get(n.index);
        const backArrow = firstBackHref
          ? ` <a class="note-backlink" href="${escapeXml(firstBackHref)}" aria-label="Return to first citation of note ${n.index}">↩</a>`
          : '';
        return `<li id="endnote-${n.index}" epub:type="endnote"><strong>${n.index}.</strong> ${formatted}${urlLink}${citedInMarkup}${backArrow}</li>`;
      })
      .join('\n');
    chapters.push({
      id: 'ch-endnotes',
      href: 'endnotes.xhtml',
      title: 'Source Citations & Provenance Endnotes',
      xhtml: wrapXhtml(
        'Source Citations & Provenance Endnotes',
        `<section epub:type="endnotes"><h1>Source Citations &amp; Provenance Endnotes</h1><ol class="endnotes-list">\n${items}\n</ol></section>`
      ),
    });
  }

  // 10b. Living Family Connections (Private Family Editions ONLY; strictly Tier 2 minimal fields)
  const livingLedger = ir.edition === 'private' ? (ir.livingLedger ?? []) : [];
  const hasLivingLedger = livingLedger.length > 0;
  if (hasLivingLedger) {
    const fmtLivingRel = (list: readonly BookIrKinLink[]): string =>
      list
        .map((k) => {
          const span = k.lifespan ? ` (${styleCircaXhtml(escapeXml(k.lifespan))})` : '';
          const target = k.inScope && !k.isLiving ? personTargetById.get(k.personId) : undefined;
          const nameHtml = target
            ? `<a href="${escapeXml(target.href)}">${escapeXml(k.displayName)}</a>`
            : escapeXml(k.displayName);
          return `${nameHtml}${span}`;
        })
        .join(', ');

    const rows = livingLedger
      .map((entry) => {
        const yr = entry.birthYear !== null ? ` (b. ${entry.birthYear})` : '';
        const gen = entry.generationRoman
          ? ` <span class="kicker">Gen ${escapeXml(entry.generationRoman)}</span>`
          : '';
        const rels: string[] = [];
        if (entry.parents.length > 0) rels.push(`<em>Parents:</em> ${fmtLivingRel(entry.parents)}`);
        if (entry.spouses.length > 0) {
          rels.push(
            `<em>${entry.spouses.length === 1 ? 'Spouse' : 'Spouses'}:</em> ${fmtLivingRel(entry.spouses)}`
          );
        }
        if (entry.children.length > 0) {
          rels.push(
            `<em>${entry.children.length === 1 ? 'Child' : 'Children'}:</em> ${fmtLivingRel(entry.children)}`
          );
        }
        return `<li id="${escapeXml(safeXmlId('living', entry.id))}"><strong>${escapeXml(entry.displayName)}</strong>${escapeXml(yr)}${gen}${rels.length > 0 ? `<br/>${rels.join(' · ')}` : ''}</li>`;
      })
      .join('\n');

    chapters.push({
      id: 'ch-living-connections',
      href: 'living-connections.xhtml',
      title: 'Living Family Connections',
      xhtml: wrapXhtml(
        'Living Family Connections',
        `<h1>Living Family Connections</h1>
<p class="section-sub">${escapeXml(pluralize(livingLedger.length, 'living family member'))} · Names, birth years, and kinship ties only.</p>
<ul class="living-ledger">\n${rows}\n</ul>`
      ),
    });
  }

  // 11. Surname & Place Index (links principal AND secondary mentioning dossiers!)
  const indexTargets = ir.indexEntries ?? [];
  if (indexTargets.length > 0) {
    const renderIndexCat = (cat: 'person' | 'place', title: string): string => {
      const subset = indexTargets.filter((e) => e.category === cat);
      if (subset.length === 0) return '';
      const groups: string[] = [];
      let curLetter = '';
      let curRows: string[] = [];
      const flushGroup = (): void => {
        if (curRows.length > 0) {
          groups.push(
            `<h3 class="idx-letter">${escapeXml(curLetter)}</h3>\n<ul class="index-list">\n${curRows.join('\n')}\n</ul>`
          );
          curRows = [];
        }
      };
      for (const e of subset) {
        if (e.letter !== curLetter) {
          flushGroup();
          curLetter = e.letter;
        }
        const principalIds = [
          ...new Set([
            ...(e.principalPersonId ? [e.principalPersonId] : []),
            ...(e.principalPersonIds ?? []),
          ]),
        ];
        const principalPersonTargets = principalIds
          .map((pid) => personTargetById.get(pid))
          .filter(
            (
              t
            ): t is {
              readonly href: string;
              readonly displayName: string;
              readonly dossierNumber?: number | undefined;
            } => Boolean(t)
          );
        const primaryHref =
          principalPersonTargets[0]?.href ??
          (e.livingLedgerPersonId && hasLivingLedger
            ? `living-connections.xhtml#${safeXmlId('living', e.livingLedgerPersonId)}`
            : e.principalPlaceId && hasGazetteer
              ? `gazetteer.xhtml#${safeXmlId('gaz', e.principalPlaceId)}`
              : undefined);
        const principalSet = new Set(principalIds);
        const secondaryLinks = e.mentioningPersonIds
          .filter((pid) => !principalSet.has(pid))
          .map((pid) => personTargetById.get(pid))
          .filter(
            (
              t
            ): t is {
              readonly href: string;
              readonly displayName: string;
              readonly dossierNumber?: number | undefined;
            } => Boolean(t)
          );

        const label =
          principalPersonTargets.length > 1
            ? `<strong>${escapeXml(e.term)}</strong> (${principalPersonTargets
                .map(
                  (t, idx) =>
                    `<a href="${escapeXml(t.href)}"><strong>${t.dossierNumber ? `§${t.dossierNumber}` : `dossier ${idx + 1}`}</strong></a>`
                )
                .join(', ')})`
            : primaryHref
              ? `<a href="${escapeXml(primaryHref)}"><strong>${escapeXml(e.term)}</strong></a>`
              : secondaryLinks[0]
                ? `<a href="${escapeXml(secondaryLinks[0].href)}">${escapeXml(e.term)}</a>`
                : escapeXml(e.term);

        const secSuffix =
          secondaryLinks.length > 0
            ? ` <span class="idx-mentions">(also ${secondaryLinks
                .map(
                  (t, idx) =>
                    `<a href="${escapeXml(t.href)}">${t.dossierNumber ? `§${t.dossierNumber}` : `ref ${idx + 1}`}</a>`
                )
                .join(', ')})</span>`
            : '';
        curRows.push(`  <li>${label}${secSuffix}</li>`);
      }
      flushGroup();
      return `<h2>${escapeXml(title)}</h2>\n${groups.join('\n')}`;
    };
    chapters.push({
      id: 'ch-index',
      href: 'index.xhtml',
      title: 'Surname & Place Index',
      xhtml: wrapXhtml(
        'Surname & Place Index',
        `<h1>Surname &amp; Place Index</h1>\n${renderIndexCat('person', 'Index of Personal Names')}\n${renderIndexCat('place', 'Index of Historic Places')}`
      ),
    });
  }

  // 12. Colophon
  const colophonArchiveHtml = ir.digitalArchive
    ? `\n  <p class="archive-link"><strong>Online Archive:</strong> <a href="${escapeXml(ir.digitalArchive.url)}">${escapeXml(ir.digitalArchive.displayUrl)}</a>${
        ir.digitalArchive.accessScope === 'private-origin'
          ? ' — Sign-in required for private family archive access.'
          : ' — Visit online for archive updates, full-resolution records, and recordings.'
      }</p>`
    : '';
  chapters.push({
    id: 'ch-colophon',
    href: 'colophon.xhtml',
    title: 'Colophon',
    xhtml: wrapXhtml(
      'Colophon',
      `<section class="colophon-page">
  <p><img src="${escapeXml(crestHref)}" alt="" class="crest-icon"/></p>
  <h1>Colophon</h1>
  <p>This archival digital monograph of <em>${escapeXml(ir.title)}</em> was compiled on ${escapeXml(ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10))} by Kinloom Archival Press.</p>
  <p><em>${escapeXml(ir.privacyNotice)}</em></p>${colophonArchiveHtml}
</section>`
    ),
  });

  const dossierNavChildrenByHref = new Map<string, string>();
  let navChCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      navChCounter += 1;
      const href = `ch-${String(navChCounter).padStart(3, '0')}.xhtml`;
      if (chapter.people.length > 0) {
        const subItems = chapter.people
          .map(
            (p) =>
              `          <li><a href="${href}#${escapeXml(safeXmlId('person', p.id))}">${escapeXml((p.dossierNumber ? `${p.dossierNumber}. ` : '') + p.displayName)}</a></li>`
          )
          .join('\n');
        dossierNavChildrenByHref.set(href, `\n        <ol>\n${subItems}\n        </ol>`);
      }
    }
  }
  const navItems = chapters
    .map(
      (ch) =>
        `      <li><a href="${ch.href}">${escapeXml(ch.title)}</a>${dossierNavChildrenByHref.get(ch.href) ?? ''}</li>`
    )
    .join('\n');
  const firstBodyChapterHref =
    chapters.find((c) => c.id === 'ch-001')?.href ??
    chapters.find((c) => !['ch-cover', 'ch-frontispiece', 'ch-title'].includes(c.id))?.href ??
    'title.xhtml';
  const navXhtml = wrapXhtml(
    'Contents',
    `<nav epub:type="toc"><h1>Contents</h1><ol>\n${navItems}\n</ol></nav>
<nav epub:type="landmarks" hidden="hidden"><h2>Landmarks</h2><ol>
  <li><a epub:type="cover" href="cover.xhtml">Cover</a></li>
  <li><a epub:type="titlepage" href="title.xhtml">Title Page</a></li>
  <li><a epub:type="toc" href="nav.xhtml">Contents</a></li>
  <li><a epub:type="bodymatter" href="${escapeXml(firstBodyChapterHref)}">Biographical Dossiers</a></li>
  ${hasEndnotes ? '<li><a epub:type="endnotes" href="endnotes.xhtml">Endnotes</a></li>' : ''}
  ${indexTargets.length > 0 ? '<li><a epub:type="index" href="index.xhtml">Index</a></li>' : ''}
</ol></nav>`
  );

  const manifestItems = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="css" href="styles.css" media-type="text/css"/>',
    ...chapters.map((ch) => `    <item id="${ch.id}" href="${ch.href}" media-type="application/xhtml+xml"/>`),
    ...assetItems.map(
      (a) =>
        `    <item id="${a.id}" href="${escapeXml(a.href)}" media-type="${escapeXml(a.mediaType)}"${
          a.properties ? ` properties="${escapeXml(a.properties)}"` : ''
        }/>`
    ),
  ].join('\n');
  const spineIdrefs: string[] = [];
  for (const ch of chapters) {
    spineIdrefs.push(ch.id);
    if (ch.id === 'ch-title') {
      spineIdrefs.push('nav');
    }
  }
  if (!spineIdrefs.includes('nav')) {
    spineIdrefs.unshift('nav');
  }
  const spineItems = spineIdrefs.map((idref) => `    <itemref idref="${idref}"/>`).join('\n');
  const opfDescription = (
    ir.editorialSummary ?? `${ir.title} — ${ir.subtitle}. Compiled by Kinloom Archival Press.`
  ).replace(/^This hardcover archival monograph\b/, 'This archival digital monograph');

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:kinloom:${escapeXml(ir.contentHash)}</dc:identifier>
    <dc:title>${escapeXml(ir.title)}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>${escapeXml(ir.familyName)}</dc:creator>
    <dc:publisher>Kinloom Archival Press</dc:publisher>
    <dc:description>${escapeXml(opfDescription)}</dc:description>
    <dc:rights>© ${escapeXml(editionYear)} ${escapeXml(ir.familyName)} Archive. ${escapeXml(ir.privacyNotice)}</dc:rights>
    <meta property="dcterms:modified">${escapeXml(formatOpfModifiedUtc(ir.generatedAt))}</meta>
    <meta name="cover" content="${escapeXml(coverAssetId)}"/>
    <meta property="schema:accessMode">textual</meta>
    <meta property="schema:accessMode">visual</meta>
    <meta property="schema:accessModeSufficient">textual</meta>
    <meta property="schema:accessibilityFeature">structuralNavigation</meta>
    <meta property="schema:accessibilityFeature">tableOfContents</meta>
    <meta property="schema:accessibilityFeature">readingOrder</meta>
    <meta property="schema:accessibilityFeature">alternativeText</meta>
    <meta property="schema:accessibilityHazard">none</meta>
    <meta property="schema:accessibilitySummary">Structured genealogical monograph with full semantic headings, hyperlinked table of contents, bidirectional endnotes, index navigation, and descriptive captions for archival imagery and vector charts.</meta>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine>
${spineItems}
  </spine>
</package>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const css = `:root{color-scheme:light dark;}
*,*::before,*::after{box-sizing:border-box;}
[hidden]{display:none!important;}
html,body{max-width:100%;overflow-wrap:anywhere;word-wrap:break-word;}
body{font-family:Georgia,"Caladea",serif;line-height:1.58;margin:0.9em;hyphens:auto;}
img,svg{max-width:100%;height:auto;}
em em.work-title{font-style:normal;}
a,a:link,a:visited{color:#1b2a4a;text-decoration:underline;overflow-wrap:anywhere;}
a.note-backlink{text-decoration:none;font-style:normal;margin-left:0.25em;}
h1,h2,h3,h4{page-break-after:avoid;break-after:avoid;color:#1b2a4a;font-weight:normal;overflow-wrap:anywhere;}
h1{border-bottom:1px solid #d4c8b4;padding-bottom:0.25em;}
h2{margin-top:1.5em;}
h3.bio-subhead{font-size:0.86em;letter-spacing:0.09em;text-transform:uppercase;margin-top:1.2em;}
h3.idx-letter{font-size:1.02em;font-weight:bold;border-bottom:1px solid #d4c8b4;margin-top:1em;margin-bottom:0.35em;}
p.bio-opening::first-letter{float:left;font-size:2.65em;line-height:0.84;padding-right:0.12em;padding-top:0.04em;color:#1b2a4a;}
p.bio-opening::after{content:"";display:block;clear:left;}
.kicker{color:#7a5c30;font-size:0.78em;letter-spacing:0.18em;text-transform:uppercase;}
.volume-subtitle{color:#7a5c30;font-style:italic;font-size:1.05em;letter-spacing:0.04em;margin:0.35em 0 0.65em;}
.subtitle,.section-sub,.lifespan{color:#5c5549;font-style:italic;margin-top:-0.25em;}
.copyright-leaf,.vital-box,.chapter-roster{background:#f3efe6;color:#1a1d23;padding:0.85em 1.1em;border:1px solid #c8c1b4;font-size:0.9em;list-style:none;margin:1em 0;page-break-inside:avoid;break-inside:avoid;}
.lineage-callout{background:#f3efe6;color:#1a1d23;border-left:3px solid #b08d57;padding:0.65em 0.9em;margin:0.85em 0;font-size:0.9em;page-break-inside:avoid;break-inside:avoid;}
.lineage-kicker{color:#7a5c30;font-size:0.78em;font-weight:bold;letter-spacing:0.12em;text-transform:uppercase;margin:0 0 0.25em;}
.lineage-anchor-link{float:right;font-weight:normal;letter-spacing:normal;text-transform:none;}
.lineage-summary{margin:0;}
.lineage-descent{margin:0.3em 0 0;color:#5c5549;font-size:0.9em;}
.living-unit{page-break-inside:avoid;break-inside:avoid;}
.living-ledger{list-style:none;padding-left:0;}
.living-ledger li{border-bottom:1px solid #e5dec9;padding:0.45em 0;}
.roster-list{margin:0.4em 0 0;padding-left:1.3em;}
.bio-quote{border-left:2px solid #b08d57;padding-left:0.9em;margin-left:0.6em;color:#5c5549;font-style:italic;}
.cite-ref{font-size:0.75em;line-height:0;}
.fig-callout,.idx-mentions,.ext-url{color:#5c5549;font-style:italic;font-size:0.9em;}
figure{clear:both;background:#f3efe6;color:#1a1d23;border:1px solid #c8c1b4;padding:0.75em;margin:1em 0;text-align:center;page-break-inside:avoid;break-inside:avoid;max-width:100%;}
figure.cover-figure{padding:0;border:none;background:transparent;margin:0;}
figure img{max-width:100%;max-height:72vh;width:auto;height:auto;}
figure.svg-plate img{display:block;width:100%;max-width:100%;height:auto;max-height:82vh;object-fit:contain;margin:0 auto;box-sizing:border-box;background:#fcf9f2;padding:4px;border-radius:2px;}
figcaption{font-size:0.86em;color:#4f483d;margin-top:0.45em;text-align:left;}
.crest-icon{width:22px;height:22px;vertical-align:middle;}
.atlas-stop{display:inline-block;background:#1b2a4a;color:#fcf9f2;padding:0.05em 0.42em;border-radius:2px;font-weight:bold;font-size:0.82em;}
.badge{display:inline-block;font-size:0.72em;letter-spacing:0.06em;text-transform:uppercase;padding:0.1em 0.36em;max-width:100%;white-space:normal;overflow-wrap:anywhere;}
.badge-confirmed{background:#eef3ef;color:#204237;border-bottom:1.5px solid #2d5a4c;}
.badge-inferred{background:#f6f0e4;color:#6e4e1b;border-bottom:1.5px solid #9c712b;}
.badge-possible{background:#f6ece8;color:#6e3622;border-bottom:1.5px solid #8c4a32;}
.mono{font-family:monospace;font-size:0.86em;overflow-wrap:anywhere;}
.num{text-align:right;font-family:monospace;}
table{width:100%;max-width:100%;table-layout:fixed;border-collapse:collapse;margin:0.85em 0;font-size:0.88em;}
th,td{border-bottom:1px solid #e5dec9;padding:0.28em 0.32em;text-align:left;vertical-align:top;overflow-wrap:anywhere;word-wrap:break-word;hyphens:auto;}
table.events-table th:first-child,table.events-table td:first-child{width:24%;}
table.events-table th:last-child,table.events-table td:last-child{width:25%;}
table.quick-finder-table th:first-child,table.quick-finder-table td:first-child{width:42%;}
table.quick-finder-table th:nth-child(2),table.quick-finder-table td:nth-child(2){width:28%;}
table.quick-finder-table th:last-child,table.quick-finder-table td:last-child{width:30%;}
@media (max-width:480px){body{margin:0.65em;}table{font-size:0.74em;}th,td{padding:0.22em 0.2em;}.badge{font-size:0.68em;letter-spacing:0.02em;padding:0.08em 0.24em;}.copyright-leaf,.vital-box,.chapter-roster{padding:0.65em 0.75em;}}
.endnotes-list li,.gazetteer-list li,.stub-sources li{margin-bottom:0.55em;}
.index-list{list-style:none;padding-left:0;}
.index-list li{padding-left:1.2em;text-indent:-1.2em;margin-bottom:0.25em;}
@media (prefers-color-scheme:dark){h1,h2,h3,p.bio-opening::first-letter{color:#e6cc96;}h1,h3.idx-letter{border-bottom-color:#3a4356;}a,a:link,a:visited,a.ext-url,a.fig-callout{color:#e2be78;}.kicker,.volume-subtitle{color:#dfc084;}.subtitle,.section-sub,.lifespan,.bio-quote,.fig-callout,.idx-mentions,figcaption{color:#cbc3b4;}.copyright-leaf,.vital-box,.chapter-roster,.lineage-callout,figure{background:#1d2330;color:#ebe6dc;border-color:#3a4356;}.lineage-kicker{color:#dfc084;}.lineage-descent{color:#cbc3b4;}.living-ledger li{border-bottom-color:#2e3646;}.atlas-stop{border:1px solid #6b768e;}.badge-confirmed{background:#1c332b;color:#bfe3d4;border-bottom-color:#4fa385;}.badge-inferred{background:#362b18;color:#f0d7a8;border-bottom-color:#c89845;}.badge-possible{background:#382019;color:#f2c4b6;border-bottom-color:#c46d50;}th,td{border-bottom-color:#2e3646;}}`;

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: UTF8_ENCODER.encode('application/epub+zip'), storeOnly: true },
    { name: 'META-INF/container.xml', data: UTF8_ENCODER.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: UTF8_ENCODER.encode(opf) },
    { name: 'OEBPS/nav.xhtml', data: UTF8_ENCODER.encode(navXhtml) },
    { name: 'OEBPS/styles.css', data: UTF8_ENCODER.encode(css) },
    ...chapters.map((ch) => ({
      name: `OEBPS/${ch.href}`,
      data: UTF8_ENCODER.encode(ch.xhtml),
    })),
    ...assetItems.map((asset) => ({
      name: `OEBPS/${asset.href}`,
      data: asset.bytes,
      storeOnly: isAlreadyCompressedImageMime(asset.mediaType),
    })),
  ];

  return {
    entries,
    filename: `${slugify(ir.familyName)}-archival-book.epub`,
    chapterCount: chapters.length,
    embeddedImageCount: assetItems.length,
    contentHash: ir.contentHash,
  };
}

/**
 * Emits a valid, richly illustrated EPUB 3.0 archive directly from the canonical Book IR
 * (the exact same IR that feeds Typst Portrait & Landscape PDFs).
 */
export function emitEpubFromBookIr(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions
): CompiledIrEpub {
  const pkg = buildEpubIrPackage(ir, options);
  return {
    bytes: buildEpubZip(pkg.entries, options?.deflateRaw),
    filename: pkg.filename,
    chapterCount: pkg.chapterCount,
    embeddedImageCount: pkg.embeddedImageCount,
    contentHash: pkg.contentHash,
  };
}

/**
 * Async variant of `emitEpubFromBookIr` that compresses text/XML/SVG entries using
 * Worker-compatible `CompressionStream('deflate-raw')` (or `options.deflateRawAsync`).
 */
export async function emitEpubFromBookIrAsync(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions
): Promise<CompiledIrEpub> {
  const pkg = buildEpubIrPackage(ir, options);
  return {
    bytes: await buildEpubZipAsync(pkg.entries, options?.deflateRawAsync, options?.deflateRaw),
    filename: pkg.filename,
    chapterCount: pkg.chapterCount,
    embeddedImageCount: pkg.embeddedImageCount,
    contentHash: pkg.contentHash,
  };
}
