import {
  type BookIntermediateRepresentation,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrKinLink,
  type BookIrNarrativeBlock,
  type BookIrStubSegment,
  computeCrc32,
  EPUB_COVER_HEIGHT_PX,
  EPUB_COVER_WIDTH_PX,
  EPUB_KINDLE_HARD_CAP_BYTES,
  type EpubVolumeCrossRefTarget,
  escapeXml as escapeXmlCore,
  formatVolumeRoman,
  renderKinloomMarkPaths,
} from '@kinloom/core';
import { mapWithConcurrency } from '../../lib/concurrency.js';
import { formatDisplayRegisterNumber } from './bookPersonFormatting.js';
import { pluralize } from './bookTypography.js';
import { resolvePedigreeSvgTokens, resolveVolumeDisplayTitle } from './typstEmitter.js';

export interface EpubResolvedMediaAsset {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  /** Optional precomputed hex SHA-256 digest used for cross-path content deduplication. */
  readonly sha256?: string | undefined;
}

export interface EpubVolumeContext {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  /** Series/collection title used for EPUB 3 `belongs-to-collection` and Calibre series tags. */
  readonly collectionTitle?: string | undefined;
  /** Optional year span displayed on multi-volume cover plates and volume subtitles. */
  readonly yearSpanLabel?: string | undefined;
  /** Map of `personId -> target volume locator` for rewriting cross-volume links into plain text. */
  readonly crossVolumeTargetByPersonId?: ReadonlyMap<string, EpubVolumeCrossRefTarget> | undefined;
  /** Optional compact `personId -> epubVolumeNumber` lookup map (used if `crossVolumeTargetByPersonId` is omitted). */
  readonly personVolumeMap?: Readonly<Record<string, number>> | ReadonlyMap<string, number> | undefined;
}

export interface ShelfCoverVolumeBadge {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly yearSpanLabel?: string | undefined;
}

export type EpubSvgPlateRasterizer = (
  svg: string,
  widthPx: number,
  heightPx: number
) => Promise<Uint8Array | EpubResolvedMediaAsset | null> | Uint8Array | EpubResolvedMediaAsset | null;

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
   * Optional pre-rasterized cover image (e.g. 1000x1600 JPEG or PNG from Sharp/Resvg) registered as
   * `properties="cover-image"` with a matching `<meta name="cover">` entry for e-reader shelves.
   */
  readonly coverImage?: EpubResolvedMediaAsset | undefined;
  /** Multi-volume metadata and cross-volume locator map when emitting one volume of a set. */
  readonly volumeContext?: EpubVolumeContext | undefined;
  /**
   * Policy when an input image is `image/webp` (which Kindle Send-to-Kindle rejects).
   * `'skip'` (default) omits the WebP image and records a warning; `'throw'` fails closed.
   * WebP media is never emitted into an EPUB manifest.
   */
  readonly onWebpMedia?: 'skip' | 'throw' | undefined;
  /**
   * Optional SVG plate rasterizer hook (for example Sharp/librsvg in CLI builds) to convert
   * complex `<svg>` pedigree, timeline, and atlas plates into crisp PNG/JPEG for Kindle KFX.
   */
  readonly rasterizeSvgPlate?: EpubSvgPlateRasterizer | undefined;
}

export interface CompiledIrEpub {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly chapterCount: number;
  readonly embeddedImageCount?: number | undefined;
  readonly contentHash: string;
  readonly volumeNumber?: number | undefined;
  readonly totalVolumes?: number | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface EpubValidationOptions {
  /** Maximum permitted EPUB byte size (default `EPUB_KINDLE_HARD_CAP_BYTES = 50_000_000`). */
  readonly maxBytes?: number | undefined;
  /** Optional synchronous RFC 1951 raw inflater (e.g. `zlib.inflateRawSync`) for method-8 ZIP entries. */
  readonly inflateRaw?: ((compressed: Uint8Array) => Uint8Array) | undefined;
}

export interface EpubValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly byteLength: number;
  readonly entryCount: number;
  readonly checkedInternalLinks: number;
  readonly brokenLinks: readonly string[];
  readonly webpEntries: readonly string[];
  readonly hasTocNcx: boolean;
  readonly hasNavXhtml: boolean;
}

export interface EpubBundleVolumeInput {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly bytes: Uint8Array;
  readonly filename?: string | undefined;
  readonly volumeTitle?: string | undefined;
  readonly yearSpan?: string | undefined;
}

export interface BuildEpubBundleZipOptions {
  readonly title: string;
  readonly familyName: string;
  readonly editionLabel?: string | undefined;
  readonly customReadmeText?: string | undefined;
}

export interface CompiledEpubBundleZip {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly volumeCount: number;
  readonly entryNames: readonly string[];
  readonly readmeText: string;
}

interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly storeOnly?: boolean;
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
// Valid deterministic MS-DOS date/time: 2024-01-01 00:00:00 (avoids invalid 0x0000 month=0/day=0 in EPUBCheck)
const VALID_DOS_TIME = 0x0000;
const VALID_DOS_DATE = 0x5821;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

interface NodeCryptoSyncLike {
  createHash(algorithm: string): {
    update(data: Uint8Array): { digest(encoding: 'hex'): string };
  };
}

let resolvedNodeCryptoSync: NodeCryptoSyncLike | null | undefined;
function getNodeCryptoSync(): NodeCryptoSyncLike | null {
  if (resolvedNodeCryptoSync !== undefined) {
    return resolvedNodeCryptoSync;
  }
  try {
    const proc = Reflect.get(globalThis, 'process') as
      | { getBuiltinModule?: (id: string) => unknown }
      | undefined;
    const mod = proc?.getBuiltinModule?.('node:crypto') as NodeCryptoSyncLike | undefined;
    resolvedNodeCryptoSync = mod && typeof mod.createHash === 'function' ? mod : null;
  } catch {
    resolvedNodeCryptoSync = null;
  }
  return resolvedNodeCryptoSync;
}

const SHA256_W_SCRATCH = new Uint32Array(64);
const SHA256_TAIL_SCRATCH = new Uint8Array(128);

/**
 * Pure zero-dependency FIPS 180-4 SHA-256 hex digest (works identically in Node, Workers, and browsers).
 * Uses Node native OpenSSL SHA-NI when available and a zero-copy 64/128-byte tail-block fallback otherwise.
 */
export function sha256HexSync(data: Uint8Array): string {
  const nodeCrypto = getNodeCryptoSync();
  if (nodeCrypto) {
    return nodeCrypto.createHash('sha256').update(data).digest('hex');
  }

  const len = data.byteLength;
  const fullBlocksEnd = len & ~63;
  const rem = len - fullBlocksEnd;
  const tailLen = rem + 9 <= 64 ? 64 : 128;

  SHA256_TAIL_SCRATCH.fill(0, 0, tailLen);
  if (rem > 0) {
    SHA256_TAIL_SCRATCH.set(data.subarray(fullBlocksEnd), 0);
  }
  SHA256_TAIL_SCRATCH[rem] = 0x80;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  SHA256_TAIL_SCRATCH[tailLen - 8] = (bitLenHi >>> 24) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 7] = (bitLenHi >>> 16) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 6] = (bitLenHi >>> 8) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 5] = bitLenHi & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 4] = (bitLenLo >>> 24) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 3] = (bitLenLo >>> 16) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 2] = (bitLenLo >>> 8) & 0xff;
  SHA256_TAIL_SCRATCH[tailLen - 1] = bitLenLo & 0xff;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = SHA256_W_SCRATCH;
  const k = SHA256_K;

  const compressBlocks = (buf: Uint8Array, endOffset: number): void => {
    for (let offset = 0; offset < endOffset; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        const j = offset + (i << 2);
        w[i] =
          (((buf[j] ?? 0) << 24) |
            ((buf[j + 1] ?? 0) << 16) |
            ((buf[j + 2] ?? 0) << 8) |
            (buf[j + 3] ?? 0)) >>>
          0;
      }
      for (let i = 16; i < 64; i += 1) {
        const w15 = w[i - 15] ?? 0;
        const w2 = w[i - 2] ?? 0;
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i += 1) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + (k[i] ?? 0) + (w[i] ?? 0)) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
  };

  if (fullBlocksEnd > 0) {
    compressBlocks(data, fullBlocksEnd);
  }
  compressBlocks(SHA256_TAIL_SCRATCH, tailLen);

  return (
    h0.toString(16).padStart(8, '0') +
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0') +
    h5.toString(16).padStart(8, '0') +
    h6.toString(16).padStart(8, '0') +
    h7.toString(16).padStart(8, '0')
  );
}

/**
 * Pure-TS Slicing-by-8 IEEE 802.3 CRC-32 (delegates to canonical `@kinloom/core` implementation).
 */
export function computeEpubCrc32(bytes: Uint8Array): number {
  return computeCrc32(bytes);
}

function crc32(bytes: Uint8Array): number {
  return computeCrc32(bytes);
}

function escapeXml(raw: string | null | undefined): string {
  if (!raw) return '';
  return escapeXmlCore(raw);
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
  if (raw.indexOf('&') === -1) return raw;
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
  if (input.indexOf('<') === -1) {
    return input;
  }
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
  const len = raw.length;
  if (len > 0 && raw.charCodeAt(0) !== 95 && raw.charCodeAt(len - 1) !== 95) {
    let allSafe = true;
    for (let i = 0; i < len; i += 1) {
      const c = raw.charCodeAt(i);
      if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || c === 45)) {
        allSafe = false;
        break;
      }
    }
    if (allSafe) {
      return `${prefix}-${raw}`;
    }
  }
  const clean = trimEdgeChar(raw.replace(/[^A-Za-z0-9_-]/g, '_'), '_');
  if (clean === raw && clean.length > 0) {
    return `${prefix}-${clean}`;
  }
  let hash = 2166136261;
  for (let i = 0; i < len; i += 1) {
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

function isWebpBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function isWebpMedia(mediaType: string, bytes: Uint8Array): boolean {
  return mediaType.trim().toLowerCase() === 'image/webp' || isWebpBytes(bytes);
}

function normalizeRasterMediaType(mediaType: string, bytes: Uint8Array): string {
  const low = mediaType.trim().toLowerCase();
  if (low === 'image/jpg') return 'image/jpeg';
  if (low === 'image/jpeg' || low === 'image/png' || low === 'image/gif') return low;
  if (isValidJpegBytes(bytes)) return 'image/jpeg';
  if (isValidPngBytes(bytes)) return 'image/png';
  return low || 'image/jpeg';
}

function isValidRasterCoverImage(asset: EpubResolvedMediaAsset): boolean {
  if (isWebpMedia(asset.mediaType, asset.bytes)) {
    return false;
  }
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

export const DEFAULT_ZIP_DEFLATE_CONCURRENCY = 4;
export const DEFAULT_SVG_RASTERIZE_CONCURRENCY = 4;

export interface EpubAsyncConcurrencyLimits {
  readonly zipDeflateConcurrency?: number | undefined;
  readonly svgRasterizeConcurrency?: number | undefined;
}

async function buildEpubZipAsync(
  entries: readonly ZipEntry[],
  deflateRawAsync?: ((uncompressed: Uint8Array) => Promise<Uint8Array | null>) | undefined,
  deflateRaw?: ((uncompressed: Uint8Array) => Uint8Array | null) | undefined,
  concurrency = DEFAULT_ZIP_DEFLATE_CONCURRENCY
): Promise<Uint8Array> {
  const prepared = await mapWithConcurrency(
    entries,
    concurrency,
    async (entry): Promise<PreparedZipEntry> => {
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
      return { nameBytes, uncompressed, payload, method, crc };
    }
  );
  return assembleZipFromPreparedEntries(prepared);
}

function wrapXhtml(title: string, body: string, bodyClass?: string): string {
  const bodyTag = bodyClass ? `<body class="${escapeXml(bodyClass)}">` : '<body>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
${bodyTag}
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
  // Strip print-only `{{PG:...}}` / `{{CHART_PG:...}}` tokens, remove `p. n = Biographical dossier` legend,
  // and clean any dangling middot separator left before continuation arrows (`·→`).
  return stripEmptyTextElementsLinear(stripDossierLegendTspanLinear(resolvePedigreeSvgTokens(rawSvg)))
    .replace(/·\s*→/g, ' →')
    .replace(/·\u00A0→/g, ' →');
}

function extractSvgIntrinsicDims(svg: string): { readonly width: number; readonly height: number } {
  const openIdx = svg.indexOf('<svg');
  if (openIdx === -1) return { width: 600, height: 400 };
  const openEnd = svg.indexOf('>', openIdx + 4);
  if (openEnd === -1) return { width: 600, height: 400 };
  const attrs = svg.slice(openIdx + 4, openEnd);
  const viewBox = readSvgAttrValueLinear(attrs, 'viewBox');
  if (viewBox) {
    const parts = viewBox.trim().split(/\s+/);
    const w = Number(parts[2]);
    const h = Number(parts[3]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h };
    }
  }
  const wAttr = Number(readSvgAttrValueLinear(attrs, 'width'));
  const hAttr = Number(readSvgAttrValueLinear(attrs, 'height'));
  if (Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr > 0 && hAttr > 0) {
    return { width: wAttr, height: hAttr };
  }
  return { width: 600, height: 400 };
}

function normalizeSvgForEpub(rawSvg: string, fallbackTitle: string): string {
  const withDims = ensureSvgIntrinsicDimsLinear(rawSvg)
    .replace(/['"]Caladea['"](?:\s*,\s*serif)?/g, "Georgia, 'Times New Roman', serif")
    .replace(/['"]DejaVu Sans Mono['"](?:\s*,\s*monospace)?/g, "'Courier New', monospace");

  let searchFrom = 0;
  let openEnd = -1;
  let svgAriaLabel: string | undefined;
  while (searchFrom < withDims.length) {
    const openIdx = withDims.indexOf('<svg', searchFrom);
    if (openIdx === -1) break;
    const afterTag = openIdx + 4;
    if (afterTag < withDims.length && isAsciiWordCode(withDims.charCodeAt(afterTag))) {
      searchFrom = afterTag;
      continue;
    }
    openEnd = withDims.indexOf('>', afterTag);
    if (openEnd !== -1) {
      const attrs = withDims.slice(afterTag, openEnd);
      svgAriaLabel = readSvgAttrValueLinear(attrs, 'aria-label');
    }
    break;
  }

  let withTitle = withDims;
  if (openEnd !== -1 && !/<title[\s>]/i.test(withDims)) {
    const titleText =
      svgAriaLabel && svgAriaLabel.trim().length > 0 ? unescapeHtml(svgAriaLabel) : fallbackTitle;
    withTitle = `${withDims.slice(0, openEnd + 1)}<title>${escapeXml(titleText)}</title>${withDims.slice(openEnd + 1)}`;
  }

  return withTitle.trim().startsWith('<?xml')
    ? withTitle
    : `<?xml version="1.0" encoding="UTF-8"?>\n${withTitle}`;
}

function resolveRasterPlateTargetSize(svg: string): { readonly widthPx: number; readonly heightPx: number } {
  const { width, height } = extractSvgIntrinsicDims(svg);
  const scale = width <= 64 ? 2 : Math.min(3, 1200 / Math.max(1, width));
  return {
    widthPx: Math.max(1, Math.round(width * scale)),
    heightPx: Math.max(1, Math.round(height * scale)),
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function normalizeRasterizedPlateResult(
  raw: Uint8Array | EpubResolvedMediaAsset | null | undefined
): EpubResolvedMediaAsset | null {
  if (!raw) return null;
  if (raw instanceof Uint8Array) {
    if (raw.byteLength === 0 || isWebpBytes(raw)) return null;
    const mediaType = isValidJpegBytes(raw) ? 'image/jpeg' : isValidPngBytes(raw) ? 'image/png' : null;
    return mediaType ? { bytes: raw, mediaType } : null;
  }
  if (raw.bytes.byteLength === 0 || isWebpMedia(raw.mediaType, raw.bytes)) {
    return null;
  }
  return {
    bytes: raw.bytes,
    mediaType: normalizeRasterMediaType(raw.mediaType, raw.bytes),
    sha256: raw.sha256,
  };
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

const STYLE_CIRCA_RE = /\bc\.(?=(?:\s|&#160;|\u00A0)*\d)/g;

function styleCircaXhtml(escapedXml: string): string {
  if (escapedXml.indexOf('c.') === -1) {
    return escapedXml;
  }
  return escapedXml.replace(STYLE_CIRCA_RE, '<em>c.</em>');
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

export function buildShelfCoverSvg(
  ir: BookIntermediateRepresentation,
  editionDisplay?: string,
  volumeBadge?: ShelfCoverVolumeBadge
): string {
  const resolvedEditionDisplay =
    editionDisplay ??
    ir.editionLabel ??
    (ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition');
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const showVolumeBadge = Boolean(volumeBadge && volumeBadge.totalVolumes > 1);
  const titleLines = wrapSvgSubtitleLines(ir.title, 22, 3);
  const titleBaseY = titleLines.length === 1 ? 610 : titleLines.length === 2 ? 560 : 525;
  const titleStep = 76;
  const titleMarkup = titleLines
    .map(
      (ln, idx) =>
        `<text x="500" y="${titleBaseY + idx * titleStep}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="64" font-weight="700" fill="#F5F0E6">${escapeXml(ln)}</text>`
    )
    .join('\n  ');
  const ruleY = titleBaseY + (titleLines.length - 1) * titleStep + 70;
  const maxSubLines = showVolumeBadge ? 4 : 6;
  const subLines = wrapSvgSubtitleLines(ir.subtitle, 44, maxSubLines);
  const subLineStep = subLines.length >= 5 ? 36 : 40;
  const subFontSize = subLines.length >= 5 ? '23' : '25';
  const subStartY = ruleY + 68;
  const subMarkup = subLines
    .map(
      (ln, idx) =>
        `<text x="500" y="${subStartY + idx * subLineStep}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${subFontSize}" font-style="italic" fill="#D6CFC2">${escapeXml(ln)}</text>`
    )
    .join('\n  ');
  const volumeLabel = showVolumeBadge
    ? `VOLUME ${volumeBadge?.volumeNumber} OF ${volumeBadge?.totalVolumes}`
    : '';
  const coverAriaLabel = showVolumeBadge ? `${ir.title} — ${volumeLabel}` : ir.title;
  const yearSpanClean = volumeBadge?.yearSpanLabel?.trim() ?? '';
  const volumeBadgeMarkup = showVolumeBadge
    ? `
  <rect x="200" y="1030" width="600" height="92" rx="6" fill="#F5F0E6" stroke="#C9A45C" stroke-width="3"/>
  <text x="500" y="1091" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="44" font-weight="700" letter-spacing="4" fill="#1D2D44">${escapeXml(volumeLabel)}</text>${
    yearSpanClean
      ? `\n  <text x="500" y="1172" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="30" fill="#F5F0E6">${escapeXml(yearSpanClean)}</text>`
      : ''
  }`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${EPUB_COVER_WIDTH_PX} ${EPUB_COVER_HEIGHT_PX}" width="${EPUB_COVER_WIDTH_PX}" height="${EPUB_COVER_HEIGHT_PX}" role="img" aria-label="${escapeXml(coverAriaLabel)}">
  <title>${escapeXml(coverAriaLabel)}</title>
  <rect width="${EPUB_COVER_WIDTH_PX}" height="${EPUB_COVER_HEIGHT_PX}" fill="#1D2D44"/>
  <rect x="60" y="60" width="880" height="1480" fill="none" stroke="#C9A45C" stroke-width="3"/>
  <rect x="76" y="76" width="848" height="1448" fill="none" stroke="#9E7F47" stroke-width="1.5"/>
  <text x="500" y="210" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="22" letter-spacing="5" fill="#C9A45C">${escapeXml(ir.familyName.toUpperCase())} · ARCHIVAL MONOGRAPH</text>
  <g transform="translate(477, 278) scale(1.9)">${renderKinloomMarkPaths('#C9A45C', '#F5F0E6')}</g>
  ${titleMarkup}
  <line x1="380" y1="${ruleY}" x2="480" y2="${ruleY}" stroke="#C9A45C" stroke-width="2"/>
  <polygon points="500,${ruleY - 8} 508,${ruleY} 500,${ruleY + 8} 492,${ruleY}" fill="#C9A45C"/>
  <line x1="520" y1="${ruleY}" x2="620" y2="${ruleY}" stroke="#C9A45C" stroke-width="2"/>
  ${subMarkup}${volumeBadgeMarkup}
  <text x="500" y="1400" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="20" letter-spacing="4.5" fill="#C9A45C">KINLOOM ARCHIVAL PRESS</text>
  <text x="500" y="1442" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="19" font-style="italic" fill="#D6CFC2">${escapeXml(resolvedEditionDisplay)} · ${escapeXml(editionYear)}</text>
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
  endnoteIndexSet: ReadonlySet<number>,
  tracker?: EpubNoteRefTracker,
  chapterHref = '',
  dossierHref?: string,
  dossierLabel?: string
): string {
  const len = nums.length;
  if (len === 0) return '';
  if (len === 1) {
    const n = nums[0] as number;
    if (endnoteIndexSet.size === 0 || !endnoteIndexSet.has(n)) {
      return `<sup class="cite-ref">[${n}]</sup>`;
    }
    const refId = tracker?.allocateRefId(n, chapterHref, dossierHref, dossierLabel);
    return `<sup class="cite-ref"><a${refId ? ` id="${escapeXml(refId)}"` : ''} epub:type="noteref" role="doc-noteref" href="endnotes.xhtml#endnote-${n}">[${n}]</a></sup>`;
  }
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  if (endnoteIndexSet.size === 0) {
    return `<sup class="cite-ref">[${sorted.join(',')}]</sup>`;
  }
  let linksOut = '';
  for (let i = 0; i < sorted.length; i += 1) {
    const n = sorted[i] as number;
    if (i > 0) linksOut += '&#8203;';
    if (!endnoteIndexSet.has(n)) {
      linksOut += `[${n}]`;
    } else {
      const refId = tracker?.allocateRefId(n, chapterHref, dossierHref, dossierLabel);
      linksOut += `<a${refId ? ` id="${escapeXml(refId)}"` : ''} epub:type="noteref" role="doc-noteref" href="endnotes.xhtml#endnote-${n}">[${n}]</a>`;
    }
  }
  return `<sup class="cite-ref">${linksOut}</sup>`;
}

function renderInlineRunsXhtml(
  runs: readonly BookIrInlineRun[],
  endnoteIndexSet: ReadonlySet<number>,
  personIdPrefix = '',
  renderedFigNums?: ReadonlySet<number>,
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
          endnoteIndexSet,
          tracker,
          chapterHref,
          dossierHref,
          dossierLabel
        );
      }
      if (r.kind === 'fig-callout') {
        const firstFig = r.figNums?.[0];
        if (firstFig && personIdPrefix && (!renderedFigNums || renderedFigNums.has(firstFig))) {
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
  endnoteIndexSet: ReadonlySet<number>,
  personIdPrefix = '',
  renderedFigNums?: ReadonlySet<number>,
  tracker?: EpubNoteRefTracker,
  chapterHref = '',
  dossierHref?: string,
  dossierLabel?: string
): string {
  if (blk.kind === 'heading') {
    return `  <h3 class="bio-subhead">${escapeXml(blk.plainText)}</h3>`;
  }
  if (blk.kind === 'blockquote') {
    return `  <blockquote class="bio-quote"><p>${renderInlineRunsXhtml(blk.runs, endnoteIndexSet, personIdPrefix, renderedFigNums, tracker, chapterHref, dossierHref, dossierLabel)}</p></blockquote>`;
  }
  const cls = blk.dropCap ? ' class="bio-opening"' : '';
  return `  <p${cls}>${renderInlineRunsXhtml(blk.runs, endnoteIndexSet, personIdPrefix, renderedFigNums, tracker, chapterHref, dossierHref, dossierLabel)}</p>`;
}

interface BuiltEpubIrPackage {
  readonly entries: readonly ZipEntry[];
  readonly filename: string;
  readonly chapterCount: number;
  readonly embeddedImageCount: number;
  readonly contentHash: string;
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly warnings: readonly string[];
}

function selectEpubTimelineSvg(ir: BookIntermediateRepresentation): string {
  const volTimeline = ir.volumes.length === 1 ? ir.volumes[0]?.timelineSvgByTrim : undefined;
  const candidates = [
    ir.overview?.timelineSvgByTrim['trade-6x9'],
    volTimeline?.['trade-6x9'],
    ir.overview?.timelineSvgByTrim['quarto-8.5x11'],
    volTimeline?.['quarto-8.5x11'],
    ir.overview?.timelineSvgByTrim['us-letter-landscape'],
    volTimeline?.['us-letter-landscape'],
  ];
  return candidates.find((svg): svg is string => typeof svg === 'string' && svg.length > 0) ?? '';
}

function selectEpubOverviewMilestones(ir: BookIntermediateRepresentation) {
  const candidates = [
    ir.overview?.milestonesByTrim['trade-6x9'],
    ir.overview?.milestonesByTrim['quarto-8.5x11'],
    ir.overview?.milestonesByTrim['us-letter-landscape'],
  ];
  return candidates.find((list) => Array.isArray(list) && list.length > 0) ?? [];
}

function selectEpubPedigreePlates(ir: BookIntermediateRepresentation) {
  const volPlates = ir.volumes.length === 1 ? ir.volumes[0]?.pedigreePlatesByTrim : undefined;
  const candidates = [
    ir.pedigreePlatesByTrim?.['trade-6x9'],
    volPlates?.['trade-6x9'],
    ir.pedigreePlatesByTrim?.['quarto-8.5x11'],
    volPlates?.['quarto-8.5x11'],
    ir.pedigreePlatesByTrim?.['us-letter-landscape'],
    volPlates?.['us-letter-landscape'],
  ];
  return candidates.find((list) => Array.isArray(list) && list.length > 0) ?? [];
}

function selectEpubMigrationAtlas(ir: BookIntermediateRepresentation) {
  const volAtlas = ir.volumes.length === 1 ? ir.volumes[0]?.migrationAtlasByTrim : undefined;
  const candidates = [
    ir.migrationAtlasByTrim?.['trade-6x9'],
    volAtlas?.['trade-6x9'],
    ir.migrationAtlasByTrim?.['quarto-8.5x11'],
    volAtlas?.['quarto-8.5x11'],
    ir.migrationAtlasByTrim?.['us-letter-landscape'],
    volAtlas?.['us-letter-landscape'],
  ];
  return candidates.find((atlas) => Boolean(atlas && atlas.stopCount > 0 && atlas.svg.length > 0));
}

function buildCrestSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-2 -2 28 28" fill="none" role="img" aria-label="Kinloom Archival Press Crest"><rect x="-1.5" y="-1.5" width="27" height="27" rx="4" fill="#FCF9F2" stroke="#9E7B46" stroke-width="0.9"/>${renderKinloomMarkPaths('#1B2A4A', '#9E7B46')}</svg>`;
}

async function preRasterizeSvgPlatesAsync(
  ir: BookIntermediateRepresentation,
  rasterize: EpubSvgPlateRasterizer,
  concurrency = DEFAULT_SVG_RASTERIZE_CONCURRENCY
): Promise<Map<string, EpubResolvedMediaAsset>> {
  const plates: Array<{ readonly slug: string; readonly svg: string }> = [
    { slug: 'kinloom-crest', svg: normalizeSvgForEpub(buildCrestSvg(), 'Kinloom Archival Press Crest') },
  ];
  const timelineSvg = selectEpubTimelineSvg(ir);
  if (ir.overview && timelineSvg.length > 0) {
    plates.push({
      slug: 'synoptic-timeline',
      svg: normalizeSvgForEpub(timelineSvg, 'Synoptic Lifespan Timeline'),
    });
  }
  const pedigreePlates = selectEpubPedigreePlates(ir);
  pedigreePlates.forEach((plate, idx) => {
    plates.push({
      slug: `pedigree-${idx + 1}`,
      svg: normalizeSvgForEpub(cleanPedigreeSvgForEpub(plate.svg), plate.heading),
    });
  });
  const atlas = selectEpubMigrationAtlas(ir);
  if (atlas && atlas.stopCount > 0 && atlas.svg.length > 0) {
    plates.push({
      slug: 'migration-atlas',
      svg: normalizeSvgForEpub(atlas.svg.replace(/#9A7434/gi, '#7D5D26'), atlas.heading),
    });
  }

  const results = await mapWithConcurrency(plates, concurrency, async (item) => {
    const { widthPx, heightPx } = resolveRasterPlateTargetSize(item.svg);
    const out = await rasterize(item.svg, widthPx, heightPx);
    return normalizeRasterizedPlateResult(out);
  });

  const rasterized = new Map<string, EpubResolvedMediaAsset>();
  for (let i = 0; i < plates.length; i += 1) {
    const plate = plates[i];
    const normalized = results[i];
    if (plate && normalized) {
      rasterized.set(plate.slug, normalized);
    }
  }
  return rasterized;
}

function buildCrossVolumeLookup(
  volumeContext: EpubVolumeContext | undefined
): ReadonlyMap<string, EpubVolumeCrossRefTarget> {
  const out = new Map<string, EpubVolumeCrossRefTarget>();
  if (!volumeContext) return out;
  if (volumeContext.crossVolumeTargetByPersonId) {
    for (const [pid, target] of volumeContext.crossVolumeTargetByPersonId.entries()) {
      out.set(pid, target);
    }
    return out;
  }
  if (volumeContext.personVolumeMap) {
    const entries: Iterable<[string, number]> =
      volumeContext.personVolumeMap instanceof Map
        ? volumeContext.personVolumeMap.entries()
        : Object.entries(volumeContext.personVolumeMap);
    for (const [pid, volNum] of entries) {
      if (volNum !== volumeContext.volumeNumber) {
        out.set(pid, {
          volumeNumber: volNum,
          totalVolumes: volumeContext.totalVolumes,
        });
      }
    }
  }
  return out;
}

function formatCrossVolumeLocatorText(
  target: EpubVolumeCrossRefTarget,
  fallbackRegisterNumber?: string
): string {
  const rawReg = target.registerNumber ?? fallbackRegisterNumber;
  if (rawReg && rawReg.trim().length > 0) {
    const cleanReg = rawReg.trim().replace(/^#/, '');
    return `(Vol. ${target.volumeNumber}, no. ${cleanReg})`;
  }
  return `(Volume ${target.volumeNumber})`;
}

function stripTrailingSentencePeriod(text: string): string {
  return trimTrailingChars(text.trim(), '.');
}

function truncateAltText(raw: string, maxChars = 140): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function buildEpubIrPackage(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions,
  preRasterizedPlates?: ReadonlyMap<string, EpubResolvedMediaAsset>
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

  const warnings: string[] = [];
  const volumeNumber = options?.volumeContext?.volumeNumber ?? 1;
  const totalVolumes = options?.volumeContext?.totalVolumes ?? 1;
  const isMultiVolumeSet = totalVolumes > 1;
  const collectionTitle = options?.volumeContext?.collectionTitle?.trim() || ir.title;
  const volumeYearSpan =
    options?.volumeContext?.yearSpanLabel ?? (ir.volumes.length === 1 ? ir.volumes[0]?.yearSpan : undefined);
  const crossVolumeByPersonId = buildCrossVolumeLookup(options?.volumeContext);

  const rasterHrefBySourceFile = new Map<string, string>();
  const rasterHrefBySha256 = new Map<string, string>();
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
    if (isWebpMedia(resolved.mediaType, resolved.bytes)) {
      const msg = `Rejected image/webp media for EPUB (${sourceFile}); transcode to image/jpeg or image/png for Kindle compatibility.`;
      if (options?.onWebpMedia === 'throw') {
        throw new Error(msg);
      }
      warnings.push(msg);
      return null;
    }
    const contentSha256 = resolved.sha256 ?? sha256HexSync(resolved.bytes);
    const dedupedHref = rasterHrefBySha256.get(contentSha256);
    if (dedupedHref) {
      rasterHrefBySourceFile.set(sourceFile, dedupedHref);
      return dedupedHref;
    }
    const normalizedMime = normalizeRasterMediaType(resolved.mediaType, resolved.bytes);
    const idx = assetItems.length + 1;
    const ext = extensionForMime(normalizedMime);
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
      mediaType: normalizedMime,
      bytes: resolved.bytes,
    });
    rasterHrefBySourceFile.set(sourceFile, href);
    rasterHrefBySha256.set(contentSha256, href);
    return href;
  };

  const registerSvgPlate = (
    slug: string,
    rawSvg: string,
    fallbackTitle: string,
    properties?: string,
    allowRasterHook = true
  ): string => {
    const normalizedSvg = normalizeSvgForEpub(rawSvg, fallbackTitle);
    let rasterAsset: EpubResolvedMediaAsset | null = null;
    if (allowRasterHook) {
      const pre = preRasterizedPlates?.get(slug);
      if (pre) {
        rasterAsset = pre;
      } else if (options?.rasterizeSvgPlate) {
        const { widthPx, heightPx } = resolveRasterPlateTargetSize(normalizedSvg);
        const maybeSync = options.rasterizeSvgPlate(normalizedSvg, widthPx, heightPx);
        if (!isThenable(maybeSync)) {
          rasterAsset = normalizeRasterizedPlateResult(maybeSync);
        }
      }
    }
    if (rasterAsset) {
      const idx = assetItems.length + 1;
      const ext = extensionForMime(rasterAsset.mediaType);
      const href = `plates/${String(idx).padStart(2, '0')}-${slug}.${ext}`;
      assetItems.push({
        id: `asset-${idx}`,
        href,
        mediaType: rasterAsset.mediaType,
        bytes: rasterAsset.bytes,
        properties,
      });
      return href;
    }
    const idx = assetItems.length + 1;
    const href = `plates/${String(idx).padStart(2, '0')}-${slug}.svg`;
    assetItems.push({
      id: `asset-${idx}`,
      href,
      mediaType: 'image/svg+xml',
      bytes: UTF8_ENCODER.encode(normalizedSvg),
      properties,
    });
    return href;
  };

  const personTargetById = new Map<
    string,
    {
      readonly anchorId: string;
      readonly href: string;
      readonly displayName: string;
      readonly dossierNumber?: number | undefined;
      readonly registerNumber?: string | undefined;
    }
  >();
  const gazetteerIds = new Set(ir.gazetteer.map((g) => g.id));
  const endnoteIndexSet = new Set(ir.endnotes.map((n) => n.index));
  const livingLedger = ir.edition === 'private' ? (ir.livingLedger ?? []) : [];
  const livingLedgerIds = new Set(livingLedger.map((entry) => entry.id));
  let preScanCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      preScanCounter += 1;
      const chHref = `ch-${String(preScanCounter).padStart(3, '0')}.xhtml`;
      for (const person of chapter.people) {
        const anchorId = safeXmlId('person', person.id);
        personTargetById.set(person.id, {
          anchorId,
          href: `${chHref}#${anchorId}`,
          displayName: person.displayName,
          dossierNumber: person.dossierNumber,
          registerNumber: person.registerNumber,
        });
      }
    }
  }

  const formatCrossVolumeRefHtml = (
    personId: string | undefined,
    innerHtml: string,
    fallbackRegisterNumber?: string
  ): string => {
    if (!personId) return innerHtml;
    const crossRef = crossVolumeByPersonId.get(personId);
    if (!crossRef || crossRef.volumeNumber === volumeNumber) {
      return innerHtml;
    }
    const locator = formatCrossVolumeLocatorText(crossRef, fallbackRegisterNumber);
    return `${innerHtml} <span class="vol-xref">${escapeXml(locator)}</span>`;
  };

  const hasEndnotes = ir.endnotes.length > 0;
  const hasGazetteer = ir.gazetteer.length > 0;
  const editionDisplay =
    ir.editionLabel ?? (ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition');
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const shortHash = ir.contentHash.replace(/^sha256:/, '').slice(0, 16);

  const noteTracker = createEpubNoteRefTracker();

  // 0. EPUB Shelf Cover (`properties="cover-image"`)
  const coverVolumeBadge: ShelfCoverVolumeBadge | undefined = isMultiVolumeSet
    ? { volumeNumber, totalVolumes, yearSpanLabel: volumeYearSpan }
    : undefined;
  let coverAssetId: string;
  let coverImgHref: string;
  if (options?.coverImage) {
    if (
      isWebpMedia(options.coverImage.mediaType, options.coverImage.bytes) &&
      options.onWebpMedia === 'throw'
    ) {
      throw new Error(
        'Rejected image/webp cover image for EPUB; transcode to image/jpeg or image/png for Kindle compatibility.'
      );
    }
    const validCover = isValidRasterCoverImage(options.coverImage)
      ? options.coverImage
      : { bytes: buildFallbackEpubCoverPng(600, 900), mediaType: 'image/png' };
    const normalizedCoverMime = normalizeRasterMediaType(validCover.mediaType, validCover.bytes);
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
    coverImgHref = registerSvgPlate(
      'cover',
      buildShelfCoverSvg(ir, editionDisplay, coverVolumeBadge),
      isMultiVolumeSet ? `${collectionTitle} — Volume ${volumeNumber} of ${totalVolumes}` : ir.title,
      'cover-image',
      false
    );
  }
  const coverDocTitle = isMultiVolumeSet
    ? `${collectionTitle} — Volume ${volumeNumber} of ${totalVolumes} — Cover`
    : `${ir.title} — Cover`;
  chapters.push({
    id: 'ch-cover',
    href: 'cover.xhtml',
    title: 'Cover',
    xhtml: wrapXhtml(
      coverDocTitle,
      `<section class="cover-page"><figure class="cover-figure"><img src="${escapeXml(coverImgHref)}" alt="${escapeXml(
        isMultiVolumeSet ? `${collectionTitle}, Volume ${volumeNumber} of ${totalVolumes}` : ir.title
      )}"/></figure></section>`,
      'cover-body'
    ),
  });

  const crestHref = registerSvgPlate(
    'kinloom-crest',
    buildCrestSvg(),
    'Kinloom Archival Press Crest',
    undefined,
    true
  );

  // 1. Frontispiece (dedicated leaf when present)
  const fpHref = ir.frontispiece ? registerRasterImage(ir.frontispiece.file) : null;
  const fpPersonTarget = ir.frontispiece?.linkedPersonId
    ? personTargetById.get(ir.frontispiece.linkedPersonId)
    : undefined;
  const fpCrossVolume =
    !fpPersonTarget && ir.frontispiece?.linkedPersonId
      ? crossVolumeByPersonId.get(ir.frontispiece.linkedPersonId)
      : undefined;
  if (ir.frontispiece && fpHref) {
    const cleanFpCaption = stripTrailingSentencePeriod(ir.frontispiece.caption);
    const cleanFpMeta =
      ir.frontispiece.metaParts.length > 0
        ? ` ${escapeXml(stripTrailingSentencePeriod(ir.frontispiece.metaParts.join(' · ')))}.`
        : '';
    const fpDossierSuffix = fpPersonTarget
      ? ` <a href="${escapeXml(fpPersonTarget.href)}">See biographical dossier</a>.`
      : fpCrossVolume && fpCrossVolume.volumeNumber !== volumeNumber
        ? ` See biographical dossier <span class="vol-xref">${escapeXml(formatCrossVolumeLocatorText(fpCrossVolume))}</span>.`
        : '';
    chapters.push({
      id: 'ch-frontispiece',
      href: 'frontispiece.xhtml',
      title: 'Frontispiece',
      xhtml: wrapXhtml(
        'Frontispiece',
        `<section class="frontispiece-page">
  <figure class="frontispiece">
    <img src="${escapeXml(fpHref)}" alt="${escapeXml(fpPersonTarget ? `Frontispiece portrait of ${fpPersonTarget.displayName}` : 'Frontispiece portrait')}"/>
    <figcaption>${escapeXml(cleanFpCaption)}.${cleanFpMeta}${fpDossierSuffix}</figcaption>
  </figure>
</section>`
      ),
    });
  }

  // 2. Title Page & Copyright / Edition Notice
  const singleVolumeTitleParts =
    ir.volumes.length === 1 && ir.volumes[0] ? resolveVolumeDisplayTitle(ir, ir.volumes[0]) : null;
  const epubDisplayTitle = isMultiVolumeSet
    ? collectionTitle
    : (singleVolumeTitleParts?.mainTitle ?? ir.title);
  const epubVolumeSubtitle = isMultiVolumeSet
    ? `Volume ${volumeNumber} of ${totalVolumes}${volumeYearSpan ? ` · ${volumeYearSpan}` : ''}`
    : (singleVolumeTitleParts?.volumeSubtitle ?? null);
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
  <table class="inventory-table"><thead><tr><th scope="col">Category</th><th scope="col" class="num">Count</th></tr></thead><tbody>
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
            const target = personTargetById.get(e.personId);
            const crossRef = !target ? crossVolumeByPersonId.get(e.personId) : undefined;
            const effectiveVolNum = target
              ? isMultiVolumeSet
                ? volumeNumber
                : e.volumeNumber
              : (crossRef?.volumeNumber ?? e.volumeNumber);
            const volReg = isMultiVolumeSet
              ? `Vol. ${effectiveVolNum} · ${regText}`
              : `Vol. ${formatVolumeRoman(effectiveVolNum)} · ${regText}`;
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

  // 4. Family Overview & Synoptic Timeline SVG (prefer compact trade-6x9 preset for 6-inch e-readers!)
  const timelineSvg = selectEpubTimelineSvg(ir);
  const overviewMilestones = selectEpubOverviewMilestones(ir);
  if (ir.overview && (timelineSvg.length > 0 || overviewMilestones.length > 0)) {
    const tlHref =
      timelineSvg.length > 0
        ? registerSvgPlate('synoptic-timeline', timelineSvg, 'Synoptic Lifespan Timeline')
        : null;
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
  ${msRows ? `<h2>Representative Chronological Milestones</h2><table class="milestones-table"><thead><tr><th scope="col">Year</th><th scope="col">Milestone</th></tr></thead><tbody>\n${msRows}\n</tbody></table>` : ''}
</section>`
      ),
    });
  }

  // 5. Ancestor Pedigree Charts SVGs (prefer compact trade-6x9 plates so labels stay readable on 6-inch Paperwhite screens!)
  const pedigreePlates = selectEpubPedigreePlates(ir);
  if (pedigreePlates.length > 0) {
    const plateBlocks = pedigreePlates.map((plate, idx) => {
      const cleanSvg = cleanPedigreeSvgForEpub(plate.svg);
      const svgHref = registerSvgPlate(`pedigree-${idx + 1}`, cleanSvg, plate.heading);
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
  const renderStubSegmentsXhtml = (segs: readonly BookIrStubSegment[]): string => {
    let out = '';
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i];
      if (!s) continue;
      if (s.middot) {
        out += ' · ';
        continue;
      }
      let txt = escapeXml(s.text);
      if (s.bold && s.italic) txt = `<strong><em>${txt}</em></strong>`;
      else if (s.bold) txt = `<strong>${styleCircaXhtml(txt)}</strong>`;
      else if (s.italic) txt = `<em>${txt}</em>`;
      else txt = styleCircaXhtml(txt);
      if (s.personRefId && s.personInScope) {
        const target = personTargetById.get(s.personRefId);
        if (target) {
          out += `<a href="${escapeXml(target.href)}">${txt}</a>`;
        } else {
          out += formatCrossVolumeRefHtml(s.personRefId, txt);
        }
      } else {
        out += txt;
      }
    }
    return out;
  };

  let chapterCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      chapterCounter += 1;
      const roman = chapter.romanNumeral ?? String(chapter.number);
      const rosterItems = chapter.people
        .map(
          (p) =>
            `    <li><a href="#${escapeXml(personTargetById.get(p.id)?.anchorId ?? safeXmlId('person', p.id))}">${escapeXml(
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
        const errItems = chapter.errataEntries
          .map(
            (e) =>
              `<li><span class="mono">${escapeXml(formatDisplayRegisterNumber(e.registerNumber))}</span> · <strong>${escapeXml(e.displayName)}</strong> <em>(Vol. ${escapeXml(formatVolumeRoman(e.priorVolumeNumber))}, ${e.priorEditionYear})</em>: ${escapeXml(e.changes.join('; '))}</li>`
          )
          .join('\n');
        bodyParts.push(
          `<section class="errata-section"><h2>Additions &amp; Corrections</h2><ul class="errata-list">\n${errItems}\n</ul></section>`
        );
      }
      for (const person of chapter.people) {
        const anchorId = personTargetById.get(person.id)?.anchorId ?? safeXmlId('person', person.id);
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
          const cap = stripTrailingSentencePeriod(
            [person.portraitCaption || person.displayName, person.portraitProvenance]
              .filter(Boolean)
              .join(' · ')
          );
          bodyParts.push(
            `  <figure class="portrait-cameo"><img src="${escapeXml(portraitHref)}" alt="${escapeXml(person.displayName)}"/><figcaption>${styleCircaXhtml(escapeXml(cap))}.</figcaption></figure>`
          );
        }

        // Orientation Callout (Prototype v2 parity, inline anchor without float:right)
        if (person.lineageContext) {
          const lc = person.lineageContext;
          const anchorTarget =
            lc.anchorPersonId && lc.anchorPersonId !== person.id
              ? personTargetById.get(lc.anchorPersonId)
              : undefined;
          const anchorCrossRef =
            !anchorTarget && lc.anchorPersonId && lc.anchorPersonId !== person.id
              ? crossVolumeByPersonId.get(lc.anchorPersonId)
              : undefined;
          const summaryHtml =
            lc.summarySegments && lc.summarySegments.length > 0
              ? lc.summarySegments
                  .map((seg) => {
                    const textHtml = escapeXml(seg.text);
                    const styled = seg.bold
                      ? `<strong>${textHtml}</strong>`
                      : seg.italic
                        ? `<em>${textHtml}</em>`
                        : textHtml;
                    if (seg.personRefId && seg.personInScope) {
                      const target = personTargetById.get(seg.personRefId);
                      if (target) {
                        return `<a href="${escapeXml(target.href)}">${styled}</a>`;
                      }
                      return formatCrossVolumeRefHtml(seg.personRefId, styled);
                    }
                    return styled;
                  })
                  .join('')
              : escapeXml(lc.summaryText);
          const descentHtml =
            lc.descentTrail && lc.descentTrail.length > 0
              ? `<p class="lineage-descent"><em>Descent:</em> ${lc.descentTrail
                  .map((step) => {
                    const target = personTargetById.get(step.personId);
                    if (target) {
                      return `<a href="${escapeXml(target.href)}">${escapeXml(step.shortName)}</a>`;
                    }
                    return formatCrossVolumeRefHtml(step.personId, escapeXml(step.shortName));
                  })
                  .join(' · ')}.</p>`
              : '';
          const anchorLinkHtml = anchorTarget
            ? ` · <a class="lineage-anchor-link" href="${escapeXml(anchorTarget.href)}">${anchorTarget.dossierNumber ? `§${anchorTarget.dossierNumber}` : escapeXml(anchorTarget.displayName)}</a>`
            : anchorCrossRef && anchorCrossRef.volumeNumber !== volumeNumber
              ? ` · <span class="lineage-anchor-link vol-xref">${escapeXml(formatCrossVolumeLocatorText(anchorCrossRef))}</span>`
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
          const fmtKinList = (list: typeof kin.parents): string => {
            let out = '';
            for (let i = 0; i < list.length; i += 1) {
              const k = list[i];
              if (!k) continue;
              if (i > 0) out += '; ';
              const span = k.lifespan ? ` (${styleCircaXhtml(escapeXml(k.lifespan))})` : '';
              const mar =
                !k.isLiving && k.marriageDateLabel ? ` <em>(m. ${escapeXml(k.marriageDateLabel)})</em>` : '';
              const target = k.inScope && !k.isLiving ? personTargetById.get(k.personId) : undefined;
              const nameHtml = target
                ? `<a href="${escapeXml(target.href)}">${escapeXml(k.displayName)}</a>`
                : k.inScope && !k.isLiving
                  ? formatCrossVolumeRefHtml(k.personId, escapeXml(k.displayName), k.registerNumber)
                  : escapeXml(k.displayName);
              const coPar = k.coParentLabel ? ` <em>(${escapeXml(k.coParentLabel)})</em>` : '';
              out += `${k.numeral ? `<em>${escapeXml(k.numeral)}</em> ` : ''}${nameHtml}${span}${mar}${coPar}`;
            }
            return out;
          };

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
        const resolvedExhibitHrefs = new Map<BookIrInlineExhibit, string>();
        const renderedFigNums = new Set<number>();
        for (const ex of exhibits) {
          const imgHref = registerRasterImage(ex.file);
          if (imgHref) {
            resolvedExhibitHrefs.set(ex, imgHref);
            renderedFigNums.add(ex.figNum);
          }
        }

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
          const imgHref = resolvedExhibitHrefs.get(ex);
          if (!imgHref) {
            return '';
          }
          const noteLinks =
            ex.footnoteNums.length > 0
              ? ` · ${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${ex.footnoteNums
                  .map((n) => {
                    if (!endnoteIndexSet.has(n)) return String(n);
                    const refId = noteTracker.allocateRefId(
                      n,
                      currentChHref,
                      dossierFullHref,
                      dossierShortLabel
                    );
                    return `<a id="${escapeXml(refId)}" epub:type="noteref" role="doc-noteref" href="endnotes.xhtml#endnote-${n}">${n}</a>`;
                  })
                  .join(', ')}`
              : '';
          const altText = truncateAltText(ex.caption || `Fig. ${ex.figNum} archival exhibit`);
          return `  <figure class="proof-exhibit" id="${escapeXml(anchorId)}-fig-${ex.figNum}">
    <img src="${escapeXml(imgHref)}" alt="${escapeXml(altText)}"/>
    <figcaption><strong>Fig. ${ex.figNum}${noteLinks}</strong>${ex.provenanceLine ? ` <span class="prov">(${escapeXml(ex.provenanceLine)})</span>` : ''} — ${escapeXml(ex.caption)}</figcaption>
  </figure>`;
        };

        if (blocks.length > 0) {
          blocks.forEach((blk, bIdx) => {
            bodyParts.push(
              renderNarrativeBlockXhtml(
                blk,
                endnoteIndexSet,
                anchorId,
                renderedFigNums,
                noteTracker,
                currentChHref,
                dossierFullHref,
                dossierShortLabel
              )
            );
            for (const ex of exhibitsByBlock.get(bIdx) ?? []) {
              const exHtml = renderInlineExhibitXhtml(ex);
              if (exHtml) bodyParts.push(exHtml);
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
          const exHtml = renderInlineExhibitXhtml(ex);
          if (exHtml) bodyParts.push(exHtml);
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
              const validCitationNum = cs.citationNum !== null && endnoteIndexSet.has(cs.citationNum);
              const refId =
                validCitationNum && cs.citationNum !== null
                  ? noteTracker.allocateRefId(
                      cs.citationNum,
                      currentChHref,
                      dossierFullHref,
                      dossierShortLabel
                    )
                  : undefined;
              const noteLink =
                validCitationNum && cs.citationNum !== null
                  ? `<a${refId ? ` id="${escapeXml(refId)}"` : ''} epub:type="noteref" role="doc-noteref" href="endnotes.xhtml#endnote-${cs.citationNum}" class="mono"><strong>Note ${cs.citationNum}:</strong></a> `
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
              endnoteIndexSet,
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
            const plateAlt = truncateAltText(plate.title || `Plate ${plate.plateNumber} archival plate`);
            bodyParts.push(
              `  <figure class="exhibition-plate"><img src="${escapeXml(pHref)}" alt="${escapeXml(plateAlt)}"/><figcaption>${captionLead}${plate.metaLine ? ` <em>(${renderStyledPlateTextXhtml(plate.metaLine)})</em>` : ''}</figcaption></figure>`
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
      const cardAlt = truncateAltText(card.title || `Plate ${card.plateNumber} archival plate`);
      renderedGalleryFigures.push(
        `<figure class="exhibition-plate">
  <img src="${escapeXml(gHref)}" alt="${escapeXml(cardAlt)}"/>
  <figcaption>${captionLead}${card.metaLine || card.rightsLine ? ` <em>(${renderStyledPlateTextXhtml(card.metaLine || card.rightsLine)})</em>` : ''}</figcaption>
</figure>`
      );
    }
  }
  const hasPlatesChapter = renderedGalleryFigures.length > 0;
  if (hasPlatesChapter) {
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
  const atlas = selectEpubMigrationAtlas(ir);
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
        let linkedPeopleLinks = '';
        for (const pid of p.linkedPersonIds ?? []) {
          const t = personTargetById.get(pid);
          if (!t) continue;
          if (linkedPeopleLinks.length > 0) linkedPeopleLinks += ', ';
          linkedPeopleLinks += `<a href="${escapeXml(t.href)}">${t.dossierNumber ? `§${t.dossierNumber} ` : ''}${escapeXml(t.displayName)}</a>`;
        }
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
    const atlasHref = registerSvgPlate(
      'migration-atlas',
      atlas.svg.replace(/#9A7434/gi, '#7D5D26'),
      atlas.heading
    );
    chapters.push({
      id: 'ch-atlas',
      href: 'atlas.xhtml',
      title: atlas.heading,
      xhtml: wrapXhtml(
        atlas.heading,
        `<h1>${escapeXml(atlas.heading)}</h1>
<p class="section-sub">${escapeXml(atlas.subtitle)}</p>
<figure class="svg-plate"><img src="${escapeXml(atlasHref)}" alt="${escapeXml(atlas.heading)}"/></figure>`
      ),
    });
  }

  // 10. Source Citations & Provenance Endnotes (Kindle & Apple Books pop-up `<aside epub:type="footnote">` cards!)
  if (hasEndnotes) {
    const items = ir.endnotes
      .map((n) => {
        const plainText = n.formattedText ?? [n.title, n.author, n.date].filter(Boolean).join('. ');
        const formatted = sanitizeCitationXhtml(n.formattedHtml, plainText);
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
          ? ` <a class="note-backlink" role="doc-backlink" href="${escapeXml(firstBackHref)}" aria-label="Return to first citation of note ${n.index}">↩</a>`
          : '';
        return `<aside id="endnote-${n.index}" epub:type="footnote" role="doc-footnote" class="endnote-item"><p><strong>${n.index}.</strong> ${formatted}${urlLink}${citedInMarkup}${backArrow}</p></aside>`;
      })
      .join('\n');
    chapters.push({
      id: 'ch-endnotes',
      href: 'endnotes.xhtml',
      title: 'Source Citations & Provenance Endnotes',
      xhtml: wrapXhtml(
        'Source Citations & Provenance Endnotes',
        `<section epub:type="endnotes" role="doc-endnotes"><h1>Source Citations &amp; Provenance Endnotes</h1><div class="endnotes-list">\n${items}\n</div></section>`
      ),
    });
  }

  // 10b. Living Family Connections (Private Family Editions ONLY; strictly Tier 2 minimal fields)
  const hasLivingLedger = livingLedger.length > 0;
  if (hasLivingLedger) {
    const fmtLivingRel = (list: readonly BookIrKinLink[]): string =>
      list
        .map((k) => {
          const span = k.lifespan ? ` (${styleCircaXhtml(escapeXml(k.lifespan))})` : '';
          const target = k.inScope && !k.isLiving ? personTargetById.get(k.personId) : undefined;
          const nameHtml = target
            ? `<a href="${escapeXml(target.href)}">${escapeXml(k.displayName)}</a>`
            : k.inScope && !k.isLiving
              ? formatCrossVolumeRefHtml(k.personId, escapeXml(k.displayName), k.registerNumber)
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

  // 10c. Family Kitchen — Optional Heirloom Recipe Chapter (privacy-gated in Book IR)
  if (ir.recipeChapter && ir.recipeChapter.totalRecipes > 0) {
    const groupHtml = ir.recipeChapter.groups
      .map((group) => {
        const recipesHtml = group.recipes
          .map((recipe) => {
            const metaParts: string[] = [];
            if (recipe.attributedAncestorName) {
              metaParts.push(recipe.attributedAncestorName);
            }
            if (recipe.sourceEra) metaParts.push(recipe.sourceEra);
            if (recipe.servings) metaParts.push(`Serves ${recipe.servings}`);
            if (recipe.prepMinutes !== null && recipe.prepMinutes !== undefined) {
              metaParts.push(`Prep ${recipe.prepMinutes} min`);
            }
            if (recipe.cookMinutes !== null && recipe.cookMinutes !== undefined) {
              metaParts.push(`Cook ${recipe.cookMinutes} min`);
            }

            const ingredientsHtml =
              recipe.ingredients.length > 0
                ? `<h4>Ingredients</h4>\n<ul>\n${recipe.ingredients
                    .map((ing) => {
                      const qty = [ing.quantity, ing.unit].filter(Boolean).join(' ');
                      const text =
                        `${qty ? `${qty} ` : ''}${ing.item}${ing.note ? ` (${ing.note})` : ''}`.trim();
                      return `<li>${escapeXml(text)}</li>`;
                    })
                    .join('\n')}\n</ul>`
                : '';

            const stepsHtml =
              recipe.steps.length > 0
                ? `<h4>Instructions</h4>\n<ol>\n${recipe.steps
                    .map((step) => {
                      const noteHtml = step.note ? ` <em>(${escapeXml(step.note)})</em>` : '';
                      return `<li>${escapeXml(step.instruction)}${noteHtml}</li>`;
                    })
                    .join('\n')}\n</ol>`
                : '';

            const storyParagraphs = recipe.storyParagraphs ?? [];
            const storyHtml =
              storyParagraphs.length > 0 || recipe.provenanceNote
                ? `<h4>Family Story &amp; Notes</h4>\n${storyParagraphs
                    .map((p) => `<p>${escapeXml(p)}</p>`)
                    .join('\n')}${
                    recipe.provenanceNote
                      ? `\n<p class="caption">Provenance: ${escapeXml(recipe.provenanceNote)}</p>`
                      : ''
                  }`
                : '';

            return `<article class="recipe-entry" id="${escapeXml(safeXmlId('recipe', recipe.id))}">
<h3>${escapeXml(recipe.title)}</h3>
${metaParts.length > 0 ? `<p class="section-sub">${escapeXml(metaParts.join(' · '))}</p>` : ''}
${recipe.summary ? `<p>${escapeXml(recipe.summary)}</p>` : ''}
${ingredientsHtml}
${stepsHtml}
${storyHtml}
</article>`;
          })
          .join('\n');

        return `<section id="${escapeXml(safeXmlId('kitchen-group', group.id))}">
<h2>${escapeXml(group.title)}</h2>
${recipesHtml}
</section>`;
      })
      .join('\n');

    chapters.push({
      id: 'ch-family-kitchen',
      href: 'family-kitchen.xhtml',
      title: ir.recipeChapter.title,
      xhtml: wrapXhtml(
        ir.recipeChapter.title,
        `<h1>${escapeXml(ir.recipeChapter.title)}</h1>
<p class="section-sub">${escapeXml(ir.recipeChapter.subtitle)}</p>
${groupHtml}`
      ),
    });
  }

  // 11. Surname & Place Index (links principal AND secondary mentioning dossiers; rewrites cross-volume refs!)
  const indexTargets = ir.indexEntries ?? [];
  if (indexTargets.length > 0) {
    const renderIndexCat = (cat: 'person' | 'place', title: string): string => {
      const groups: string[] = [];
      let curLetter = '';
      let curRows: string[] = [];
      let hasAny = false;
      const flushGroup = (): void => {
        if (curRows.length > 0) {
          groups.push(
            `<h3 class="idx-letter">${escapeXml(curLetter)}</h3>\n<ul class="index-list">\n${curRows.join('\n')}\n</ul>`
          );
          curRows = [];
        }
      };
      for (let ei = 0; ei < indexTargets.length; ei += 1) {
        const e = indexTargets[ei];
        if (!e || e.category !== cat) continue;
        hasAny = true;
        if (e.letter !== curLetter) {
          flushGroup();
          curLetter = e.letter;
        }
        const extraPrincipals = e.principalPersonIds;
        let singlePrincipalId: string | undefined;
        let principalSet: Set<string> | null = null;
        let firstPrincipalTarget:
          | {
              readonly anchorId: string;
              readonly href: string;
              readonly displayName: string;
              readonly dossierNumber?: number | undefined;
              readonly registerNumber?: string | undefined;
            }
          | undefined;
        let multiPrincipalHtml = '';
        let firstCrossVolumePrincipal: EpubVolumeCrossRefTarget | undefined;

        if (!extraPrincipals || extraPrincipals.length === 0) {
          singlePrincipalId = e.principalPersonId;
          if (singlePrincipalId) {
            firstPrincipalTarget = personTargetById.get(singlePrincipalId);
            if (!firstPrincipalTarget) {
              const ref = crossVolumeByPersonId.get(singlePrincipalId);
              if (ref && ref.volumeNumber !== volumeNumber) {
                firstCrossVolumePrincipal = ref;
              }
            }
          }
        } else {
          principalSet = new Set<string>();
          if (e.principalPersonId) principalSet.add(e.principalPersonId);
          for (let pi = 0; pi < extraPrincipals.length; pi += 1) {
            const pid = extraPrincipals[pi];
            if (pid) principalSet.add(pid);
          }
          let ptCount = 0;
          for (const pid of principalSet) {
            const t = personTargetById.get(pid);
            if (t) {
              if (ptCount === 0) {
                firstPrincipalTarget = t;
              } else {
                if (ptCount === 1 && firstPrincipalTarget) {
                  multiPrincipalHtml = `<a href="${escapeXml(firstPrincipalTarget.href)}"><strong>${firstPrincipalTarget.dossierNumber ? `§${firstPrincipalTarget.dossierNumber}` : 'dossier 1'}</strong></a>`;
                }
                multiPrincipalHtml += `, <a href="${escapeXml(t.href)}"><strong>${t.dossierNumber ? `§${t.dossierNumber}` : `dossier ${ptCount + 1}`}</strong></a>`;
              }
              ptCount += 1;
            } else if (!firstCrossVolumePrincipal) {
              const ref = crossVolumeByPersonId.get(pid);
              if (ref && ref.volumeNumber !== volumeNumber) {
                firstCrossVolumePrincipal = ref;
              }
            }
          }
        }

        const primaryHref =
          firstPrincipalTarget?.href ??
          (e.livingLedgerPersonId && hasLivingLedger && livingLedgerIds.has(e.livingLedgerPersonId)
            ? `living-connections.xhtml#${safeXmlId('living', e.livingLedgerPersonId)}`
            : e.principalPlaceId && hasGazetteer && gazetteerIds.has(e.principalPlaceId)
              ? `gazetteer.xhtml#${safeXmlId('gaz', e.principalPlaceId)}`
              : undefined);

        let firstSecondaryHref: string | undefined;
        let secLinksHtml = '';
        let secCount = 0;
        const mentioning = e.mentioningPersonIds;
        for (let mi = 0; mi < mentioning.length; mi += 1) {
          const pid = mentioning[mi];
          if (!pid) continue;
          if (principalSet ? principalSet.has(pid) : pid === singlePrincipalId) continue;
          const t = personTargetById.get(pid);
          if (!t) continue;
          if (secCount === 0) {
            firstSecondaryHref = t.href;
          } else {
            secLinksHtml += ', ';
          }
          secCount += 1;
          secLinksHtml += `<a href="${escapeXml(t.href)}">${t.dossierNumber ? `§${t.dossierNumber}` : `ref ${secCount}`}</a>`;
        }

        const escTerm = escapeXml(e.term);
        const label = multiPrincipalHtml
          ? `<strong>${escTerm}</strong> (${multiPrincipalHtml})`
          : primaryHref
            ? `<a href="${escapeXml(primaryHref)}"><strong>${escTerm}</strong></a>`
            : firstCrossVolumePrincipal
              ? `<strong>${escTerm}</strong> <span class="vol-xref">${escapeXml(formatCrossVolumeLocatorText(firstCrossVolumePrincipal))}</span>`
              : firstSecondaryHref
                ? `<a href="${escapeXml(firstSecondaryHref)}">${escTerm}</a>`
                : escTerm;

        const secSuffix = secCount > 0 ? ` <span class="idx-mentions">(also ${secLinksHtml})</span>` : '';
        curRows.push(`  <li>${label}${secSuffix}</li>`);
      }
      if (!hasAny) return '';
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
  <p>This archival digital monograph of <em>${escapeXml(
    isMultiVolumeSet ? `${collectionTitle}, Volume ${volumeNumber} of ${totalVolumes}` : ir.title
  )}</em> was compiled on ${escapeXml(ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10))} by Kinloom Archival Press.</p>
  <p><em>${escapeXml(ir.privacyNotice)}</em></p>${colophonArchiveHtml}
</section>`
    ),
  });

  // 13. Shared 2-level navigation tree for both EPUB 3 `nav.xhtml` and backwards-compatible `toc.ncx`
  const dossierNavEntriesByHref = new Map<
    string,
    readonly { readonly href: string; readonly label: string }[]
  >();
  let navChCounter = 0;
  for (const volume of ir.volumes) {
    for (const chapter of volume.chapters) {
      navChCounter += 1;
      const href = `ch-${String(navChCounter).padStart(3, '0')}.xhtml`;
      if (chapter.people.length > 0) {
        dossierNavEntriesByHref.set(
          href,
          chapter.people.map((p) => ({
            href: personTargetById.get(p.id)?.href ?? `${href}#${safeXmlId('person', p.id)}`,
            label:
              (p.registerNumber
                ? `${formatDisplayRegisterNumber(p.registerNumber)} `
                : p.dossierNumber
                  ? `${p.dossierNumber}. `
                  : '') + p.displayName,
          }))
        );
      }
    }
  }

  const navItems = chapters
    .map((ch) => {
      const children = dossierNavEntriesByHref.get(ch.href);
      const subList =
        children && children.length > 0
          ? `\n        <ol>\n${children
              .map((c) => `          <li><a href="${escapeXml(c.href)}">${escapeXml(c.label)}</a></li>`)
              .join('\n')}\n        </ol>`
          : '';
      return `      <li><a href="${ch.href}">${escapeXml(ch.title)}</a>${subList}</li>`;
    })
    .join('\n');

  const firstBodyChapterHref =
    chapters.find((c) => c.id === 'ch-001')?.href ??
    chapters.find((c) => !['ch-cover', 'ch-frontispiece', 'ch-title'].includes(c.id))?.href ??
    'title.xhtml';
  const landmarkLines = [
    '  <li><a epub:type="cover" href="cover.xhtml">Cover</a></li>',
    '  <li><a epub:type="titlepage" href="title.xhtml">Title Page</a></li>',
    '  <li><a epub:type="toc" href="nav.xhtml">Contents</a></li>',
    ...(ir.preface ? ['  <li><a epub:type="preface" href="preface.xhtml">Preface</a></li>'] : []),
    `  <li><a epub:type="bodymatter" href="${escapeXml(firstBodyChapterHref)}">Biographical Dossiers</a></li>`,
    ...(hasPlatesChapter ? ['  <li><a epub:type="loi" href="plates.xhtml">Archival Plates</a></li>'] : []),
    ...(hasEndnotes ? ['  <li><a epub:type="endnotes" href="endnotes.xhtml">Endnotes</a></li>'] : []),
    ...(indexTargets.length > 0 ? ['  <li><a epub:type="index" href="index.xhtml">Index</a></li>'] : []),
    '  <li><a epub:type="colophon" href="colophon.xhtml">Colophon</a></li>',
  ].join('\n');

  const navXhtml = wrapXhtml(
    'Contents',
    `<nav epub:type="toc" role="doc-toc"><h1>Contents</h1><ol>\n${navItems}\n</ol></nav>
<nav epub:type="landmarks" hidden="hidden"><h2>Landmarks</h2><ol>
${landmarkLines}
</ol></nav>`
  );

  const bookIdentifier = isMultiVolumeSet
    ? `urn:kinloom:${ir.contentHash}:v${volumeNumber}of${totalVolumes}`
    : `urn:kinloom:${ir.contentHash}`;
  const opfTitle = isMultiVolumeSet
    ? `${collectionTitle} — Volume ${volumeNumber} of ${totalVolumes}`
    : ir.title;

  let ncxPlayOrder = 0;
  let hasNestedNcxChildren = false;
  const ncxNavPoints = chapters
    .map((ch) => {
      ncxPlayOrder += 1;
      const parentOrder = ncxPlayOrder;
      const children = dossierNavEntriesByHref.get(ch.href) ?? [];
      if (children.length > 0) hasNestedNcxChildren = true;
      const childXml = children
        .map((child) => {
          ncxPlayOrder += 1;
          return `      <navPoint id="navPoint-${ncxPlayOrder}" playOrder="${ncxPlayOrder}">
        <navLabel><text>${escapeXml(child.label)}</text></navLabel>
        <content src="${escapeXml(child.href)}"/>
      </navPoint>`;
        })
        .join('\n');
      return `    <navPoint id="navPoint-${parentOrder}" playOrder="${parentOrder}">
      <navLabel><text>${escapeXml(ch.title)}</text></navLabel>
      <content src="${escapeXml(ch.href)}"/>${childXml ? `\n${childXml}` : ''}
    </navPoint>`;
    })
    .join('\n');

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="en">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookIdentifier)}"/>
    <meta name="dtb:depth" content="${hasNestedNcxChildren ? '2' : '1'}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(opfTitle)}</text></docTitle>
  <navMap>
${ncxNavPoints}
  </navMap>
</ncx>`;

  const manifestItems = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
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
    ir.editorialSummary ?? `${opfTitle} — ${ir.subtitle}. Compiled by Kinloom Archival Press.`
  ).replace(/^This hardcover archival monograph\b/, 'This archival digital monograph');

  const collectionMetadataXml = isMultiVolumeSet
    ? `
    <meta property="belongs-to-collection" id="collection-1">${escapeXml(collectionTitle)}</meta>
    <meta refines="#collection-1" property="collection-type">set</meta>
    <meta refines="#collection-1" property="group-position">${volumeNumber}</meta>
    <meta name="calibre:series" content="${escapeXml(collectionTitle)}"/>
    <meta name="calibre:series_index" content="${volumeNumber}"/>`
    : '';

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(bookIdentifier)}</dc:identifier>
    <dc:title>${escapeXml(opfTitle)}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>${escapeXml(ir.familyName)}</dc:creator>
    <dc:publisher>Kinloom Archival Press</dc:publisher>
    <dc:description>${escapeXml(opfDescription)}</dc:description>
    <dc:rights>© ${escapeXml(editionYear)} ${escapeXml(ir.familyName)} Archive. ${escapeXml(ir.privacyNotice)}</dc:rights>
    <meta property="dcterms:modified">${escapeXml(formatOpfModifiedUtc(ir.generatedAt))}</meta>
    <meta name="cover" content="${escapeXml(coverAssetId)}"/>${collectionMetadataXml}
    <meta property="schema:accessMode">textual</meta>
    <meta property="schema:accessMode">visual</meta>
    <meta property="schema:accessModeSufficient">textual</meta>
    <meta property="schema:accessibilityFeature">structuralNavigation</meta>
    <meta property="schema:accessibilityFeature">tableOfContents</meta>
    <meta property="schema:accessibilityFeature">readingOrder</meta>
    <meta property="schema:accessibilityFeature">alternativeText</meta>
    <meta property="schema:accessibilityHazard">none</meta>
    <meta property="schema:accessibilitySummary">Structured genealogical monograph with full semantic headings, hyperlinked table of contents, bidirectional pop-up footnotes, index navigation, and descriptive captions for archival imagery and vector charts.</meta>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine toc="ncx">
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
html,body{max-width:100%;overflow-wrap:break-word;word-wrap:break-word;}
body{margin:0;padding:0;}
body.cover-body{margin:0;padding:0;text-align:center;}
p{margin:0 0 0.7em;orphans:2;widows:2;-webkit-hyphens:auto;hyphens:auto;}
p.bio-opening{margin-top:0.4em;}
img,svg{max-width:100%;height:auto;}
em em.work-title{font-style:normal;}
a,a:link,a:visited{color:inherit;text-decoration:underline;overflow-wrap:break-word;}
a.ext-url{overflow-wrap:anywhere;}
a.note-backlink{text-decoration:none;font-style:normal;margin-left:0.25em;padding:0.15em 0.3em;}
h1,h2,h3,h4{page-break-after:avoid;break-after:avoid;color:inherit;font-weight:normal;-webkit-hyphens:none;hyphens:none;overflow-wrap:break-word;}
h1{border-bottom:1px solid #9e9689;padding-bottom:0.25em;margin-bottom:0.2em;}
h2{margin-top:1.4em;margin-bottom:0.2em;}
h3.bio-subhead{font-size:0.9em;letter-spacing:0.08em;text-transform:uppercase;margin-top:1.2em;}
h3.idx-letter{font-size:1.02em;font-weight:bold;border-bottom:1px solid #9e9689;margin-top:1em;margin-bottom:0.35em;}
.kicker{color:inherit;opacity:0.86;font-size:0.85em;letter-spacing:0.14em;text-transform:uppercase;}
.volume-subtitle{color:inherit;opacity:0.9;font-style:italic;font-size:1.05em;letter-spacing:0.04em;margin:0.35em 0 0.65em;}
.subtitle,.section-sub,.lifespan{color:inherit;opacity:0.82;font-style:italic;margin:0.15em 0 0.75em;}
.copyright-leaf,.vital-box,.chapter-roster{background:transparent;color:inherit;padding:0.85em 1.05em;border:1px solid #9e9689;font-size:0.92em;list-style:none;margin:1em 0;}
.copyright-leaf{page-break-inside:avoid;break-inside:avoid;}
.lineage-callout{background:transparent;color:inherit;border-left:3px solid #9e7f47;padding:0.65em 0.9em;margin:0.85em 0;font-size:0.92em;page-break-inside:avoid;break-inside:avoid;}
.lineage-kicker{color:inherit;opacity:0.88;font-size:0.88em;font-weight:bold;letter-spacing:0.1em;text-transform:uppercase;margin:0 0 0.25em;}
.lineage-anchor-link{font-weight:normal;letter-spacing:normal;text-transform:none;}
.lineage-summary{margin:0;}
.lineage-descent{margin:0.3em 0 0;color:inherit;opacity:0.84;font-size:0.94em;}
.living-unit{page-break-inside:avoid;break-inside:avoid;}
.living-ledger,.gazetteer-list,.tier-list,.errata-list,.index-list{list-style:none;padding-left:0;}
.living-ledger li,.errata-list li{border-bottom:1px solid #9e9689;padding:0.45em 0;}
.roster-list{margin:0.4em 0 0;padding-left:1.3em;}
.bio-quote{border-left:2px solid #9e7f47;padding-left:0.9em;margin-left:0.6em;color:inherit;opacity:0.86;font-style:italic;}
.cite-ref{font-size:0.8em;line-height:0;vertical-align:super;}
.cite-ref a{padding:0.15em 0.25em;text-decoration:none;}
.fig-callout,.idx-mentions,.ext-url,.vol-xref{color:inherit;opacity:0.84;font-style:italic;font-size:0.92em;}
figure{clear:both;background:transparent;color:inherit;border:1px solid #9e9689;padding:0.75em;margin:1em 0;text-align:center;page-break-inside:avoid;break-inside:avoid;max-width:100%;}
figure.cover-figure{padding:0;border:none;background:transparent;margin:0;}
figure img{display:block;margin:0 auto;max-width:100%;width:auto;height:auto;border:1px solid #9e9689;}
figure.cover-figure img{border:none;max-width:100%;max-height:none;width:auto;height:auto;display:block;margin:0 auto;}
figure.svg-plate img{display:block;width:100%;max-width:100%;height:auto;margin:0 auto;box-sizing:border-box;background:#fcf9f2;padding:4px;border:1px solid #9e9689;}
figure.portrait-cameo img,figure.gaz-thumb img{max-width:15em;}
figure.gaz-thumb{margin:0.5em 0;padding:0.45em;}
figcaption{page-break-before:avoid;break-before:avoid;font-size:0.88em;color:inherit;opacity:0.85;margin-top:0.45em;text-align:left;}
.crest-icon{width:1.35em;height:1.35em;vertical-align:middle;border:none;}
.atlas-stop{display:inline-block;border:1px solid currentColor;padding:0.05em 0.42em;border-radius:2px;font-weight:bold;font-size:0.86em;}
.badge{display:inline-block;font-size:0.86em;letter-spacing:0.04em;text-transform:uppercase;padding:0.1em 0.36em;max-width:100%;white-space:normal;background:transparent;color:inherit;border:1px solid currentColor;border-bottom-width:2px;}
.badge-confirmed{border-style:solid;}
.badge-inferred{border-style:dashed;}
.badge-possible{border-style:dotted;}
.mono{font-family:"Courier New",monospace;font-size:0.9em;overflow-wrap:anywhere;}
.num{text-align:right;font-family:"Courier New",monospace;}
table{width:100%;max-width:100%;table-layout:fixed;border-collapse:collapse;margin:0.85em 0;font-size:0.92em;}
th,td{border-bottom:1px solid #9e9689;padding:0.3em 0.34em;text-align:left;vertical-align:top;overflow-wrap:break-word;word-wrap:break-word;}
th{-webkit-hyphens:none;hyphens:none;}
td .mono,td .badge{font-size:0.92em;}
table.inventory-table th:first-child,table.inventory-table td:first-child{width:76%;}
table.inventory-table th:last-child,table.inventory-table td:last-child{width:24%;}
table.milestones-table th:first-child,table.milestones-table td:first-child{width:22%;}
table.milestones-table th:last-child,table.milestones-table td:last-child{width:78%;}
table.context-ledger th{width:30%;}
table.context-ledger td{width:70%;}
table.events-table th:first-child,table.events-table td:first-child{width:24%;}
table.events-table th:last-child,table.events-table td:last-child{width:25%;}
table.quick-finder-table th:first-child,table.quick-finder-table td:first-child{width:42%;}
table.quick-finder-table th:nth-child(2),table.quick-finder-table td:nth-child(2){width:28%;}
table.quick-finder-table th:last-child,table.quick-finder-table td:last-child{width:30%;}
.endnotes-list .endnote-item{margin-bottom:0.65em;}
.gazetteer-list li,.stub-sources li,.tier-list li{margin-bottom:0.55em;}
.index-list li{padding-left:1.2em;text-indent:-1.2em;margin-bottom:0.25em;}
nav[epub|type="toc"] ol{list-style:none;padding-left:0;}
nav[epub|type="toc"] li{margin-bottom:0.3em;}
nav[epub|type="toc"] ol ol{padding-left:1.25em;margin-top:0.2em;}`;

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: UTF8_ENCODER.encode('application/epub+zip'), storeOnly: true },
    { name: 'META-INF/container.xml', data: UTF8_ENCODER.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: UTF8_ENCODER.encode(opf) },
    { name: 'OEBPS/nav.xhtml', data: UTF8_ENCODER.encode(navXhtml) },
    { name: 'OEBPS/toc.ncx', data: UTF8_ENCODER.encode(tocNcx) },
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

  const filename = isMultiVolumeSet
    ? `${slugify(ir.familyName)}-vol-${String(volumeNumber).padStart(2, '0')}.epub`
    : `${slugify(ir.familyName)}-archival-book.epub`;

  return {
    entries,
    filename,
    chapterCount: chapters.length,
    embeddedImageCount: assetItems.length,
    contentHash: ir.contentHash,
    volumeNumber,
    totalVolumes,
    warnings,
  };
}

interface RawParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly rawData: Uint8Array;
}

function parseZipLocalEntries(zipBytes: Uint8Array): {
  readonly entries: readonly RawParsedZipEntry[];
  readonly error?: string | undefined;
} {
  if (zipBytes.byteLength < 22) {
    return { entries: [], error: 'Archive is too small to be a valid ZIP container.' };
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const entries: RawParsedZipEntry[] = [];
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
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart + compressedSize > zipBytes.byteLength) {
      return { entries, error: `Corrupt ZIP entry truncated at offset ${offset}.` };
    }
    const name = UTF8_DECODER.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const rawData = zipBytes.subarray(dataStart, dataStart + compressedSize);
    entries.push({ name, method, rawData });
    offset = dataStart + compressedSize;
  }

  if (entries.length === 0) {
    return { entries: [], error: 'No ZIP local file headers found.' };
  }
  return { entries };
}

async function decompressWithWebStream(compressed: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== 'function') {
    return null;
  }
  try {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const writePromise = writer.write(copy).then(() => writer.close());
    const buf = await new Response(stream.readable).arrayBuffer();
    await writePromise;
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function resolveRelativeZipPath(baseFilePath: string, relativeRef: string): string {
  const slashIdx = baseFilePath.lastIndexOf('/');
  const baseDirParts = slashIdx >= 0 ? baseFilePath.slice(0, slashIdx).split('/').filter(Boolean) : [];
  const cleanRef = relativeRef.split('?', 1)[0] ?? '';
  const refParts = cleanRef.split('/');
  const stack = cleanRef.startsWith('/') ? [] : [...baseDirParts];
  for (const part of refParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function evaluateDecodedEpubEntries(
  orderedEntries: readonly { readonly name: string; readonly method: number; readonly data: Uint8Array }[],
  byteLength: number,
  maxBytes: number,
  initialErrors: readonly string[],
  initialWarnings: readonly string[]
): EpubValidationResult {
  const errors = [...initialErrors];
  const warnings = [...initialWarnings];
  const brokenLinks: string[] = [];
  const webpEntries: string[] = [];
  const byName = new Map<string, { readonly method: number; readonly data: Uint8Array }>();

  for (const entry of orderedEntries) {
    byName.set(entry.name, { method: entry.method, data: entry.data });
  }

  if (byteLength > maxBytes) {
    errors.push(`EPUB size ${byteLength} bytes exceeds configured maxBytes limit (${maxBytes} bytes).`);
  }

  const first = orderedEntries[0];
  if (!first || first.name !== 'mimetype') {
    errors.push('First ZIP entry must be "mimetype".');
  } else {
    if (first.method !== 0) {
      errors.push('ZIP entry "mimetype" must be stored uncompressed (method 0).');
    }
    if (UTF8_DECODER.decode(first.data) !== 'application/epub+zip') {
      errors.push('ZIP entry "mimetype" must contain exact ASCII text "application/epub+zip".');
    }
  }

  const containerEntry = byName.get('META-INF/container.xml');
  let opfPath = 'OEBPS/content.opf';
  if (!containerEntry) {
    errors.push('Missing required META-INF/container.xml entry.');
  } else {
    const containerText = UTF8_DECODER.decode(containerEntry.data);
    const rootfileMatch = /full-path="([^"]+)"/.exec(containerText);
    if (!rootfileMatch?.[1]) {
      errors.push('META-INF/container.xml does not declare a rootfile full-path.');
    } else {
      opfPath = rootfileMatch[1];
    }
  }

  const opfEntry = byName.get(opfPath);
  let hasNavXhtml = false;
  let hasTocNcx = false;
  let opfUid: string | null = null;
  let ncxPath = 'OEBPS/toc.ncx';
  let navPath = 'OEBPS/nav.xhtml';

  if (!opfEntry) {
    errors.push(`Missing OPF package document "${opfPath}".`);
  } else {
    const opfText = UTF8_DECODER.decode(opfEntry.data);
    const uidMatch = /<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/.exec(opfText);
    opfUid = uidMatch?.[1] ? unescapeHtml(uidMatch[1].trim()) : null;

    let itemSearchFrom = 0;
    while (itemSearchFrom < opfText.length) {
      const openIdx = opfText.indexOf('<item', itemSearchFrom);
      if (openIdx === -1) break;
      const afterTag = openIdx + 5;
      const attrsStart = skipWhitespace(opfText, afterTag);
      if (attrsStart === afterTag) {
        itemSearchFrom = afterTag;
        continue;
      }
      const closeIdx = opfText.indexOf('>', attrsStart);
      if (closeIdx === -1) break;
      itemSearchFrom = closeIdx + 1;
      const rawAttrs = opfText.slice(attrsStart, closeIdx).trimEnd();
      if (!rawAttrs) continue;
      const attrs = rawAttrs.endsWith('/') ? rawAttrs.slice(0, -1) : rawAttrs;
      const href = readSvgAttrValueLinear(attrs, 'href');
      const mediaType = readSvgAttrValueLinear(attrs, 'media-type');
      const properties = readSvgAttrValueLinear(attrs, 'properties');
      const id = readSvgAttrValueLinear(attrs, 'id');
      if (mediaType?.toLowerCase() === 'image/webp') {
        const label = href ? `manifest:${href}` : `manifest:${id ?? 'unknown'}`;
        webpEntries.push(label);
        errors.push(`Forbidden image/webp manifest item found (${label}).`);
      }
      if (href) {
        const resolved = resolveRelativeZipPath(opfPath, href);
        if (!byName.has(resolved)) {
          brokenLinks.push(`${opfPath} -> ${href}`);
          errors.push(`Manifest item "${href}" missing from ZIP archive.`);
        }
        if (properties?.split(/\s+/).includes('nav')) {
          navPath = resolved;
          hasNavXhtml = byName.has(resolved);
        }
        if (mediaType === 'application/x-dtbncx+xml') {
          ncxPath = resolved;
          hasTocNcx = byName.has(resolved);
        }
      }
    }

    if (!/<spine\b[^>]*\btoc="ncx"/.test(opfText)) {
      errors.push('OPF <spine> must wire toc.ncx via toc="ncx".');
    }
  }

  for (const entry of orderedEntries) {
    if (entry.name.toLowerCase().endsWith('.webp') || isWebpBytes(entry.data)) {
      webpEntries.push(entry.name);
      errors.push(`Forbidden WebP media entry found in ZIP (${entry.name}).`);
    }
  }

  const navEntry = byName.get(navPath);
  if (!navEntry) {
    hasNavXhtml = false;
    errors.push(`Missing required EPUB 3 navigation document "${navPath}".`);
  } else {
    const navText = UTF8_DECODER.decode(navEntry.data);
    if (!navText.includes('epub:type="toc"')) {
      errors.push(`Navigation document "${navPath}" must contain epub:type="toc".`);
    }
    hasNavXhtml = true;
  }

  const ncxEntry = byName.get(ncxPath);
  if (!ncxEntry) {
    hasTocNcx = false;
    errors.push(`Missing required backwards-compatible NCX document "${ncxPath}".`);
  } else {
    const ncxText = UTF8_DECODER.decode(ncxEntry.data);
    if (!ncxText.includes('<navMap>')) {
      errors.push(`NCX document "${ncxPath}" must contain a <navMap> element.`);
    }
    const ncxUidMatch = /<meta\s+name="dtb:uid"\s+content="([^"]+)"/.exec(ncxText);
    const ncxUid = ncxUidMatch?.[1] ? unescapeHtml(ncxUidMatch[1].trim()) : null;
    if (opfUid && ncxUid && opfUid !== ncxUid) {
      errors.push(`NCX dtb:uid ("${ncxUid}") does not match OPF dc:identifier ("${opfUid}").`);
    }
    hasTocNcx = true;
  }

  // Collect all XML `id="..."` attributes per XHTML file
  const idsByPath = new Map<string, Set<string>>();
  const xhtmlTextByPath = new Map<string, string>();
  for (const entry of orderedEntries) {
    if (!entry.name.endsWith('.xhtml')) continue;
    const text = UTF8_DECODER.decode(entry.data);
    xhtmlTextByPath.set(entry.name, text);
    const ids = new Set<string>();
    const idRe = /\bid="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = idRe.exec(text)) !== null) {
      if (m[1]) ids.add(m[1]);
    }
    idsByPath.set(entry.name, ids);
  }

  // Check every internal href/src link in XHTML documents and NCX content src attributes
  let checkedInternalLinks = 0;
  const checkInternalRef = (sourcePath: string, rawRef: string): void => {
    const trimmed = unescapeHtml(rawRef.trim());
    if (
      !trimmed ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('mailto:') ||
      trimmed.startsWith('data:')
    ) {
      return;
    }
    checkedInternalLinks += 1;
    const hashIdx = trimmed.indexOf('#');
    const filePart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const fragPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
    const targetPath = filePart.length > 0 ? resolveRelativeZipPath(sourcePath, filePart) : sourcePath;

    if (!byName.has(targetPath)) {
      brokenLinks.push(`${sourcePath} -> ${trimmed}`);
      errors.push(`Broken internal link in ${sourcePath}: target file "${targetPath}" not found.`);
      return;
    }
    if (fragPart.length > 0 && targetPath.endsWith('.xhtml')) {
      const targetIds = idsByPath.get(targetPath);
      if (!targetIds || !targetIds.has(fragPart)) {
        brokenLinks.push(`${sourcePath} -> ${trimmed}`);
        errors.push(`Broken fragment anchor in ${sourcePath}: "#${fragPart}" not found in "${targetPath}".`);
      }
    }
  };

  const attrLinkRe = /\b(?:href|src)="([^"]+)"/g;
  for (const [path, text] of xhtmlTextByPath.entries()) {
    let m: RegExpExecArray | null;
    while ((m = attrLinkRe.exec(text)) !== null) {
      if (m[1]) checkInternalRef(path, m[1]);
    }
  }
  if (ncxEntry) {
    const ncxText = UTF8_DECODER.decode(ncxEntry.data);
    const ncxSrcRe = /<content\s+src="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = ncxSrcRe.exec(ncxText)) !== null) {
      if (m[1]) checkInternalRef(ncxPath, m[1]);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    byteLength,
    entryCount: orderedEntries.length,
    checkedInternalLinks,
    brokenLinks,
    webpEntries,
    hasTocNcx,
    hasNavXhtml,
  };
}

/**
 * Self-validates an emitted EPUB 3.0 archive for structural, Kindle, and internal-link invariants:
 * - Uncompressed `mimetype` first
 * - Valid `container.xml`, `content.opf`, `nav.xhtml`, and `toc.ncx` (`<spine toc="ncx">`)
 * - Zero `image/webp` manifest items or `.webp` / RIFF-WEBP payloads
 * - Zero broken internal `href`, `src`, or `#fragment` targets
 * - Total byte length `<= maxBytes` (defaults to `EPUB_KINDLE_HARD_CAP_BYTES = 50_000_000`)
 */
export function validateEpubPackage(
  epubBytes: Uint8Array,
  options?: EpubValidationOptions
): EpubValidationResult {
  const maxBytes = options?.maxBytes ?? EPUB_KINDLE_HARD_CAP_BYTES;
  const parsed = parseZipLocalEntries(epubBytes);
  if (parsed.error) {
    return {
      valid: false,
      errors: [parsed.error],
      warnings: [],
      byteLength: epubBytes.byteLength,
      entryCount: parsed.entries.length,
      checkedInternalLinks: 0,
      brokenLinks: [],
      webpEntries: [],
      hasTocNcx: false,
      hasNavXhtml: false,
    };
  }

  const decodeErrors: string[] = [];
  const decoded: Array<{ readonly name: string; readonly method: number; readonly data: Uint8Array }> = [];
  for (const entry of parsed.entries) {
    if (entry.method === 0) {
      decoded.push({ name: entry.name, method: 0, data: entry.rawData });
    } else if (entry.method === 8) {
      if (!options?.inflateRaw) {
        decodeErrors.push(
          `Entry "${entry.name}" uses deflate compression; pass options.inflateRaw or call validateEpubPackageAsync().`
        );
        decoded.push({ name: entry.name, method: 8, data: new Uint8Array(0) });
      } else {
        try {
          decoded.push({ name: entry.name, method: 8, data: options.inflateRaw(entry.rawData) });
        } catch {
          decodeErrors.push(`Failed to inflate entry "${entry.name}".`);
          decoded.push({ name: entry.name, method: 8, data: new Uint8Array(0) });
        }
      }
    } else {
      decodeErrors.push(`Unsupported ZIP compression method ${entry.method} on "${entry.name}".`);
    }
  }

  return evaluateDecodedEpubEntries(decoded, epubBytes.byteLength, maxBytes, decodeErrors, []);
}

/**
 * Async variant of `validateEpubPackage` that automatically inflates method-8 entries using
 * Web `DecompressionStream('deflate-raw')` (works in Node 22+ and Cloudflare Workers).
 */
export async function validateEpubPackageAsync(
  epubBytes: Uint8Array,
  options?: EpubValidationOptions
): Promise<EpubValidationResult> {
  const maxBytes = options?.maxBytes ?? EPUB_KINDLE_HARD_CAP_BYTES;
  const parsed = parseZipLocalEntries(epubBytes);
  if (parsed.error) {
    return {
      valid: false,
      errors: [parsed.error],
      warnings: [],
      byteLength: epubBytes.byteLength,
      entryCount: parsed.entries.length,
      checkedInternalLinks: 0,
      brokenLinks: [],
      webpEntries: [],
      hasTocNcx: false,
      hasNavXhtml: false,
    };
  }

  const decodeErrors: string[] = [];
  const decoded: Array<{ readonly name: string; readonly method: number; readonly data: Uint8Array }> = [];
  for (const entry of parsed.entries) {
    if (entry.method === 0) {
      decoded.push({ name: entry.name, method: 0, data: entry.rawData });
    } else if (entry.method === 8) {
      let inflated: Uint8Array | null = null;
      if (options?.inflateRaw) {
        try {
          inflated = options.inflateRaw(entry.rawData);
        } catch {
          inflated = null;
        }
      } else {
        inflated = await decompressWithWebStream(entry.rawData);
      }
      if (!inflated) {
        decodeErrors.push(`Failed to inflate entry "${entry.name}".`);
        decoded.push({ name: entry.name, method: 8, data: new Uint8Array(0) });
      } else {
        decoded.push({ name: entry.name, method: 8, data: inflated });
      }
    } else {
      decodeErrors.push(`Unsupported ZIP compression method ${entry.method} on "${entry.name}".`);
    }
  }

  return evaluateDecodedEpubEntries(decoded, epubBytes.byteLength, maxBytes, decodeErrors, []);
}

/**
 * Builds the plain-text family reader guide bundled inside multi-volume `.zip` EPUB box sets.
 */
export function buildEpubBundleReadmeText(
  volumes: readonly EpubBundleVolumeInput[],
  options: BuildEpubBundleZipOptions
): string {
  const sorted = [...volumes].sort((a, b) => a.volumeNumber - b.volumeNumber);
  const volumeLines = sorted.map((vol) => {
    const entryName = `Volume-${String(vol.volumeNumber).padStart(2, '0')}.epub`;
    const sizeMb = (vol.bytes.byteLength / (1024 * 1024)).toFixed(1);
    const spanPart = vol.yearSpan ? ` (${vol.yearSpan})` : '';
    return `- ${entryName}${spanPart} - ${sizeMb} MB`;
  });

  const editionLine = options.editionLabel ? `Edition: ${options.editionLabel}\n` : '';
  return `${options.title}
${editionLine}Complete ${sorted.length}-Volume EPUB Box Set
========================================

IMPORTANT: UNZIP THIS FOLDER FIRST.
Do NOT upload this .zip file directly to Amazon Send to Kindle.
Send to Kindle rejects .zip archives and requires each individual .epub file.

How to read on Amazon Kindle:
1. Extract (unzip) this folder on your computer, iPad, or phone.
2. Open https://www.amazon.com/sendtokindle in your web browser.
3. Select or drag the individual .epub files listed below (Volume-01.epub, Volume-02.epub, and so on) to upload them together.
4. Each volume stays under Amazon's 50 MB Send to Kindle limit and sorts in order on your Kindle shelf.

How to read on Apple Books (iPad, iPhone, or Mac):
1. Extract (unzip) this folder in the Files app or Finder.
2. Select each .epub file to open it in Apple Books.

Volumes included in this box set:
${volumeLines.join('\n')}
`;
}

/**
 * Packages multiple EPUB volumes into a single `.zip` box-set download using ZIP `STORE` mode
 * (method 0, avoiding wasted double compression on already-compressed `.epub` archives)
 * alongside a plain-English `READ-ME.txt` guide.
 */
export function buildEpubBundleZip(
  volumes: readonly EpubBundleVolumeInput[],
  options: BuildEpubBundleZipOptions
): CompiledEpubBundleZip {
  const sorted = [...volumes].sort((a, b) => a.volumeNumber - b.volumeNumber);
  const readmeText = options.customReadmeText ?? buildEpubBundleReadmeText(sorted, options);

  const entries: ZipEntry[] = [
    {
      name: 'READ-ME.txt',
      data: UTF8_ENCODER.encode(readmeText),
      storeOnly: true,
    },
    ...sorted.map((vol) => ({
      name: `Volume-${String(vol.volumeNumber).padStart(2, '0')}.epub`,
      data: vol.bytes,
      storeOnly: true,
    })),
  ];

  return {
    bytes: buildEpubZip(entries),
    filename: `${slugify(options.familyName)}-epub-volumes.zip`,
    volumeCount: sorted.length,
    entryNames: entries.map((e) => e.name),
    readmeText,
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
    volumeNumber: pkg.volumeNumber,
    totalVolumes: pkg.totalVolumes,
    ...(pkg.warnings.length > 0 ? { warnings: pkg.warnings } : {}),
  };
}

/**
 * Package-internal variant of `emitEpubFromBookIrAsync` that lets multi-volume callers
 * pass reduced inner concurrency limits so nested pools do not multiply memory pressure
 * under Cloudflare Workers limits.
 */
export async function emitEpubFromBookIrAsyncWithConcurrency(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions,
  concurrency?: EpubAsyncConcurrencyLimits
): Promise<CompiledIrEpub> {
  const preRasterized = options?.rasterizeSvgPlate
    ? await preRasterizeSvgPlatesAsync(
        ir,
        options.rasterizeSvgPlate,
        concurrency?.svgRasterizeConcurrency ?? DEFAULT_SVG_RASTERIZE_CONCURRENCY
      )
    : undefined;
  const pkg = buildEpubIrPackage(ir, options, preRasterized);
  return {
    bytes: await buildEpubZipAsync(
      pkg.entries,
      options?.deflateRawAsync,
      options?.deflateRaw,
      concurrency?.zipDeflateConcurrency ?? DEFAULT_ZIP_DEFLATE_CONCURRENCY
    ),
    filename: pkg.filename,
    chapterCount: pkg.chapterCount,
    embeddedImageCount: pkg.embeddedImageCount,
    contentHash: pkg.contentHash,
    volumeNumber: pkg.volumeNumber,
    totalVolumes: pkg.totalVolumes,
    ...(pkg.warnings.length > 0 ? { warnings: pkg.warnings } : {}),
  };
}

/**
 * Async variant of `emitEpubFromBookIr` that compresses text/XML/SVG entries using
 * Worker-compatible `CompressionStream('deflate-raw')` (or `options.deflateRawAsync`),
 * and awaits any async `options.rasterizeSvgPlate` hook.
 */
export async function emitEpubFromBookIrAsync(
  ir: BookIntermediateRepresentation,
  options?: EpubEmitOptions
): Promise<CompiledIrEpub> {
  return emitEpubFromBookIrAsyncWithConcurrency(ir, options);
}
