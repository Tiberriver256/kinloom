import type { ArchiveBundle, KinloomSiteConfig } from '../schemas/index.js';
import { BOOK_IR_SCHEMA_VERSION, BOOK_TYPST_ENGINE_VERSION } from './contracts.js';

const INITIAL_BUFFER_BYTES = 65_536;
const MAX_INITIAL_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_SHAPE_CACHE_ENTRIES = 512;
const MAX_KEY_CACHE_ENTRIES = 1024;

// Lowercase hex ASCII codes for \uXXXX escapes ('0'-'9', 'a'-'f').
const HEX_ASCII_CODES = new Uint8Array([
  0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66,
]);

interface EncodedKeyEntry {
  readonly key: string;
  readonly firstBytes: Uint8Array;
  readonly commaBytes: Uint8Array;
}

interface CompiledObjectShape {
  readonly rawKeys: readonly string[];
  readonly sortedEntries: readonly EncodedKeyEntry[];
}

function rawKeysMatch(expected: readonly string[], actual: readonly string[]): boolean {
  if (expected.length !== actual.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] !== actual[i]) {
      return false;
    }
  }
  return true;
}

function encodeJsonKeyEntries(key: string): EncodedKeyEntry {
  const writer = new CanonicalUtf8Writer(key.length * 3 + 5);
  writer.writeQuotedString(key);
  writer.writeColon();
  const firstBytes = writer.toBytes().slice();
  const commaBytes = new Uint8Array(firstBytes.length + 1);
  commaBytes[0] = 0x2c; // ,
  commaBytes.set(firstBytes, 1);
  return { key, firstBytes, commaBytes };
}

class CanonicalUtf8Writer {
  private buf: Uint8Array<ArrayBuffer>;
  private pos = 0;
  private readonly hasCleanObjectProto: boolean;
  private readonly shapeCache = new Map<string, CompiledObjectShape>();
  private readonly keyEntryCache = new Map<string, EncodedKeyEntry>();

  constructor(initialSize = INITIAL_BUFFER_BYTES) {
    this.buf = new Uint8Array(initialSize);
    let clean = true;
    for (const _k in {}) {
      clean = false;
      break;
    }
    this.hasCleanObjectProto = clean;
  }

  private ensure(extra: number): void {
    const required = this.pos + extra;
    if (required <= this.buf.length) {
      return;
    }
    let nextLength = this.buf.length * 2;
    while (nextLength < required) {
      nextLength *= 2;
    }
    const next = new Uint8Array(nextLength);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  private writeByte(byte: number): void {
    if (this.pos >= this.buf.length) {
      this.ensure(1);
    }
    this.buf[this.pos] = byte;
    this.pos += 1;
  }

  writeColon(): void {
    this.writeByte(0x3a); // :
  }

  private writeAscii(text: string): void {
    const len = text.length;
    this.ensure(len);
    const buf = this.buf;
    let p = this.pos;
    for (let i = 0; i < len; i += 1) {
      buf[p] = text.charCodeAt(i);
      p += 1;
    }
    this.pos = p;
  }

  private writeRawBytes(bytes: Uint8Array): void {
    const len = bytes.length;
    this.ensure(len);
    const buf = this.buf;
    let p = this.pos;
    if (len <= 24) {
      for (let i = 0; i < len; i += 1) {
        buf[p] = bytes[i] as number;
        p += 1;
      }
      this.pos = p;
      return;
    }
    buf.set(bytes, p);
    this.pos = p + len;
  }

  private writeNonNegativeInt(n: number): void {
    if (n === 0) {
      this.writeByte(0x30);
      return;
    }
    // Max 10 digits for n <= 2_147_483_647
    this.ensure(10);
    const buf = this.buf;
    let val = n;
    const start = this.pos;
    let p = start;
    while (val > 0) {
      const q = Math.floor(val / 10);
      buf[p] = 0x30 + (val - q * 10);
      p += 1;
      val = q;
    }
    // Reverse digits in place
    let lo = start;
    let hi = p - 1;
    while (lo < hi) {
      const tmp = buf[lo] as number;
      buf[lo] = buf[hi] as number;
      buf[hi] = tmp;
      lo += 1;
      hi -= 1;
    }
    this.pos = p;
  }

  writeQuotedString(text: string): void {
    const len = text.length;
    this.ensure(len + 2);
    let buf = this.buf;
    let p = this.pos;
    buf[p] = 0x22; // "
    p += 1;
    for (let i = 0; i < len; i += 1) {
      const code = text.charCodeAt(i);
      if (code >= 0x20 && code <= 0x7f && code !== 0x22 && code !== 0x5c) {
        buf[p] = code;
        p += 1;
        continue;
      }
      // Re-ensure worst-case remaining space (6 bytes per UTF-16 code unit + closing quote) once.
      this.pos = p;
      this.ensure((len - i) * 6 + 1);
      buf = this.buf;
      p = this.pos;
      for (; i < len; i += 1) {
        const c = text.charCodeAt(i);
        if (c >= 0x20 && c <= 0x7f) {
          if (c === 0x22 || c === 0x5c) {
            buf[p] = 0x5c;
            buf[p + 1] = c;
            p += 2;
          } else {
            buf[p] = c;
            p += 1;
          }
        } else if (c < 0x20) {
          buf[p] = 0x5c;
          if (c === 0x0a) {
            buf[p + 1] = 0x6e;
            p += 2;
          } else if (c === 0x0d) {
            buf[p + 1] = 0x72;
            p += 2;
          } else if (c === 0x09) {
            buf[p + 1] = 0x74;
            p += 2;
          } else if (c === 0x08) {
            buf[p + 1] = 0x62;
            p += 2;
          } else if (c === 0x0c) {
            buf[p + 1] = 0x66;
            p += 2;
          } else {
            buf[p + 1] = 0x75; // u
            buf[p + 2] = 0x30; // 0
            buf[p + 3] = 0x30; // 0
            buf[p + 4] = HEX_ASCII_CODES[c >> 4] as number;
            buf[p + 5] = HEX_ASCII_CODES[c & 0x0f] as number;
            p += 6;
          }
        } else if (c < 0x800) {
          buf[p] = 0xc0 | (c >> 6);
          buf[p + 1] = 0x80 | (c & 0x3f);
          p += 2;
        } else if (c < 0xd800 || c > 0xdfff) {
          buf[p] = 0xe0 | (c >> 12);
          buf[p + 1] = 0x80 | ((c >> 6) & 0x3f);
          buf[p + 2] = 0x80 | (c & 0x3f);
          p += 3;
        } else if (c <= 0xdbff && i + 1 < len) {
          const next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            const cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
            buf[p] = 0xf0 | (cp >> 18);
            buf[p + 1] = 0x80 | ((cp >> 12) & 0x3f);
            buf[p + 2] = 0x80 | ((cp >> 6) & 0x3f);
            buf[p + 3] = 0x80 | (cp & 0x3f);
            p += 4;
            i += 1;
          } else {
            // Unpaired high surrogate: match ES2019 well-formed JSON.stringify (\udxxx).
            buf[p] = 0x5c;
            buf[p + 1] = 0x75;
            buf[p + 2] = HEX_ASCII_CODES[(c >> 12) & 0x0f] as number;
            buf[p + 3] = HEX_ASCII_CODES[(c >> 8) & 0x0f] as number;
            buf[p + 4] = HEX_ASCII_CODES[(c >> 4) & 0x0f] as number;
            buf[p + 5] = HEX_ASCII_CODES[c & 0x0f] as number;
            p += 6;
          }
        } else {
          // Unpaired surrogate: match ES2019 well-formed JSON.stringify (\udxxx).
          buf[p] = 0x5c;
          buf[p + 1] = 0x75;
          buf[p + 2] = HEX_ASCII_CODES[(c >> 12) & 0x0f] as number;
          buf[p + 3] = HEX_ASCII_CODES[(c >> 8) & 0x0f] as number;
          buf[p + 4] = HEX_ASCII_CODES[(c >> 4) & 0x0f] as number;
          buf[p + 5] = HEX_ASCII_CODES[c & 0x0f] as number;
          p += 6;
        }
      }
      buf[p] = 0x22; // "
      this.pos = p + 1;
      return;
    }
    buf[p] = 0x22; // "
    this.pos = p + 1;
  }

  private getKeyEntry(key: string): EncodedKeyEntry {
    const cached = this.keyEntryCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const encoded = encodeJsonKeyEntries(key);
    if (this.keyEntryCache.size < MAX_KEY_CACHE_ENTRIES) {
      this.keyEntryCache.set(key, encoded);
    }
    return encoded;
  }

  private resolveObjectShape(
    record: Record<string, unknown>,
    shapeHint: CompiledObjectShape | null
  ): CompiledObjectShape | null {
    if (shapeHint !== null) {
      const rawKeys = shapeHint.rawKeys;
      const rawLen = rawKeys.length;
      const proto = Object.getPrototypeOf(record);
      const skipHasOwn = this.hasCleanObjectProto && (proto === Object.prototype || proto === null);
      let idx = 0;
      let matched = true;
      if (skipHasOwn) {
        for (const k in record) {
          if (idx < rawLen && rawKeys[idx] === k) {
            idx += 1;
          } else {
            matched = false;
            break;
          }
        }
      } else {
        for (const k in record) {
          if (!Object.hasOwn(record, k)) {
            continue;
          }
          if (idx < rawLen && rawKeys[idx] === k) {
            idx += 1;
          } else {
            matched = false;
            break;
          }
        }
      }
      if (matched && idx === rawLen) {
        return shapeHint;
      }
    }

    const keys = Object.keys(record);
    const len = keys.length;
    if (len === 0) {
      return null;
    }

    const canCache = len <= 64;
    const cacheKey = canCache ? keys.join('\u0000') : '';
    if (canCache) {
      const cached = this.shapeCache.get(cacheKey);
      if (cached !== undefined && rawKeysMatch(cached.rawKeys, keys)) {
        return cached;
      }
    }

    const rawKeys = canCache ? keys.slice() : keys;
    if (len > 1) {
      let sorted = true;
      for (let i = 1; i < len; i += 1) {
        if ((keys[i - 1] as string) > (keys[i] as string)) {
          sorted = false;
          break;
        }
      }
      if (!sorted) {
        keys.sort();
      }
    }

    const sortedEntries: EncodedKeyEntry[] = new Array(len);
    for (let i = 0; i < len; i += 1) {
      sortedEntries[i] = this.getKeyEntry(keys[i] as string);
    }
    const compiled: CompiledObjectShape = { rawKeys, sortedEntries };
    if (canCache && this.shapeCache.size < MAX_SHAPE_CACHE_ENTRIES) {
      this.shapeCache.set(cacheKey, compiled);
    }
    return compiled;
  }

  private writeObject(
    record: Record<string, unknown>,
    shapeHint: CompiledObjectShape | null
  ): CompiledObjectShape | null {
    const shape = this.resolveObjectShape(record, shapeHint);
    if (this.pos >= this.buf.length) {
      this.ensure(1);
    }
    this.buf[this.pos] = 0x7b; // {
    this.pos += 1;
    if (shape !== null) {
      const entries = shape.sortedEntries;
      let wroteProperty = false;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i] as EncodedKeyEntry;
        const propValue = record[entry.key];
        if (propValue === undefined || typeof propValue === 'function' || typeof propValue === 'symbol') {
          continue;
        }
        if (wroteProperty) {
          this.writeRawBytes(entry.commaBytes);
        } else {
          wroteProperty = true;
          this.writeRawBytes(entry.firstBytes);
        }
        this.writeValue(propValue);
      }
    }
    if (this.pos >= this.buf.length) {
      this.ensure(1);
    }
    this.buf[this.pos] = 0x7d; // }
    this.pos += 1;
    return shape;
  }

  writeValue(value: unknown): void {
    if (value === null || value === undefined) {
      this.writeAscii('null');
      return;
    }
    const valueType = typeof value;
    if (valueType === 'string') {
      this.writeQuotedString(value as string);
      return;
    }
    if (valueType === 'number') {
      const num = value as number;
      if (!Number.isFinite(num)) {
        this.writeAscii('null');
      } else if (num >= 0 && num <= 2_147_483_647 && (num | 0) === num) {
        this.writeNonNegativeInt(num);
      } else {
        this.writeAscii(String(num));
      }
      return;
    }
    if (valueType === 'boolean') {
      this.writeAscii(value ? 'true' : 'false');
      return;
    }
    if (valueType !== 'object') {
      this.writeAscii('null');
      return;
    }
    if (Array.isArray(value)) {
      this.writeByte(0x5b); // [
      let elemShape: CompiledObjectShape | null = null;
      for (let i = 0; i < value.length; i += 1) {
        if (i > 0) {
          this.writeByte(0x2c); // ,
        }
        const elem = value[i];
        if (elem !== null && typeof elem === 'object' && !Array.isArray(elem)) {
          elemShape = this.writeObject(elem as Record<string, unknown>, elemShape);
        } else {
          this.writeValue(elem);
        }
      }
      this.writeByte(0x5d); // ]
      return;
    }
    this.writeObject(value as Record<string, unknown>, null);
  }

  toBytes(): Uint8Array<ArrayBuffer> {
    return this.buf.subarray(0, this.pos);
  }
}

function serializeCanonicalUtf8(value: unknown, initialSize = INITIAL_BUFFER_BYTES): Uint8Array<ArrayBuffer> {
  const writer = new CanonicalUtf8Writer(initialSize);
  writer.writeValue(value);
  return writer.toBytes();
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    hex += b.toString(16).padStart(2, '0');
  }
  return hex;
}

export type BookContentHashSiteConfigSlice = Pick<
  KinloomSiteConfig,
  'book' | 'privacy' | 'branches' | 'pronunciations'
>;

export interface ComputeBookConfigHashOptions {
  readonly siteConfig?: BookContentHashSiteConfigSlice | undefined;
  readonly referenceYear?: number | undefined;
}

/**
 * Computes a deterministic SHA-256 hash over all site configuration and time inputs
 * that influence book compilation and archive living-person redaction:
 * `siteConfig.book`, `siteConfig.privacy`, `siteConfig.branches`,
 * `siteConfig.pronunciations`, and `referenceYear`.
 */
export async function computeBookConfigHash(options: ComputeBookConfigHashOptions = {}): Promise<string> {
  const siteConfig = options.siteConfig;
  const encoded = serializeCanonicalUtf8({
    book: siteConfig?.book ?? null,
    privacy: siteConfig?.privacy ?? null,
    branches: siteConfig?.branches ?? null,
    pronunciations: siteConfig?.pronunciations ?? null,
    referenceYear: options.referenceYear ?? siteConfig?.privacy?.referenceYear ?? null,
  });
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}

export interface ComputeBookContentHashOptions {
  readonly edition?: 'public' | 'private' | undefined;
  readonly engineVersion?: string | undefined;
  readonly irSchemaVersion?: string | undefined;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly dedication?: string | undefined;
}

interface BookHashCacheEntry {
  readonly people: unknown;
  readonly peopleLen: number;
  readonly events: unknown;
  readonly eventsLen: number;
  readonly places: unknown;
  readonly placesLen: number;
  readonly sources: unknown;
  readonly sourcesLen: number;
  readonly media: unknown;
  readonly mediaLen: number;
  readonly narratives: unknown;
  readonly narrativesLen: number;
  readonly kinship: unknown;
  readonly kinshipLen: number;
  readonly hashesByKey: Map<string, string>;
}

const bookContentHashCache = new WeakMap<ArchiveBundle, BookHashCacheEntry>();

function arrayLen(v: unknown): number {
  return Array.isArray(v) ? v.length : -1;
}

/**
 * Computes a deterministic SHA-256 content hash over all book-relevant archive
 * content (people, events, places, sources, media, narratives, kinship, and
 * edition/engine metadata). Volatile fields such as timestamps or build dates
 * are intentionally excluded so identical archive content always yields the
 * exact same hash.
 */
export async function computeBookContentHash(
  bundle: ArchiveBundle,
  options: ComputeBookContentHashOptions = {}
): Promise<string> {
  const irSchemaVersion = options.irSchemaVersion ?? BOOK_IR_SCHEMA_VERSION;
  const engineVersion = options.engineVersion ?? BOOK_TYPST_ENGINE_VERSION;
  const edition = options.edition ?? 'public';
  const title = options.title ?? null;
  const subtitle = options.subtitle ?? null;
  const dedication = options.dedication ?? null;
  const optKey = `${irSchemaVersion}\0${engineVersion}\0${edition}\0${title ?? ''}\0${subtitle ?? ''}\0${dedication ?? ''}`;

  const peopleLen = arrayLen(bundle.people);
  const eventsLen = arrayLen(bundle.events);
  const placesLen = arrayLen(bundle.places);
  const sourcesLen = arrayLen(bundle.sources);
  const mediaLen = arrayLen(bundle.media);
  const narrativesLen = arrayLen(bundle.narratives);
  const kinshipLen = arrayLen(bundle.kinship);

  let entry = bookContentHashCache.get(bundle);
  if (
    entry &&
    entry.people === bundle.people &&
    entry.peopleLen === peopleLen &&
    entry.events === bundle.events &&
    entry.eventsLen === eventsLen &&
    entry.places === bundle.places &&
    entry.placesLen === placesLen &&
    entry.sources === bundle.sources &&
    entry.sourcesLen === sourcesLen &&
    entry.media === bundle.media &&
    entry.mediaLen === mediaLen &&
    entry.narratives === bundle.narratives &&
    entry.narrativesLen === narrativesLen &&
    entry.kinship === bundle.kinship &&
    entry.kinshipLen === kinshipLen
  ) {
    const cachedHash = entry.hashesByKey.get(optKey);
    if (cachedHash !== undefined) {
      return cachedHash;
    }
  } else {
    entry = {
      people: bundle.people,
      peopleLen,
      events: bundle.events,
      eventsLen,
      places: bundle.places,
      placesLen,
      sources: bundle.sources,
      sourcesLen,
      media: bundle.media,
      mediaLen,
      narratives: bundle.narratives,
      narrativesLen,
      kinship: bundle.kinship,
      kinshipLen,
      hashesByKey: new Map(),
    };
    bookContentHashCache.set(bundle, entry);
  }

  const estimatedBytes =
    Math.max(0, peopleLen) * 512 + Math.max(0, eventsLen) * 512 + Math.max(0, narrativesLen) * 1024;
  const initialSize =
    estimatedBytes > 0
      ? Math.min(MAX_INITIAL_BUFFER_BYTES, Math.max(INITIAL_BUFFER_BYTES, estimatedBytes))
      : INITIAL_BUFFER_BYTES;
  const encoded = serializeCanonicalUtf8(
    {
      irSchemaVersion,
      engineVersion,
      edition,
      title,
      subtitle,
      dedication,
      people: bundle.people,
      events: bundle.events,
      places: bundle.places,
      sources: bundle.sources,
      media: bundle.media,
      narratives: bundle.narratives,
      kinship: bundle.kinship,
    },
    initialSize
  );
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const hash = `sha256:${bytesToHex(new Uint8Array(digest))}`;
  if (entry.hashesByKey.size < 16) {
    entry.hashesByKey.set(optKey, hash);
  }
  return hash;
}

const CRC32_SLICING_TABLES: Int32Array = (() => {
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
      const prev = tables[prevBase + n] ?? 0;
      tables[curBase + n] = (tables[prev & 0xff] ?? 0) ^ (prev >>> 8);
    }
  }
  return tables;
})();

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Pure-TypeScript Slicing-by-8 IEEE 802.3 CRC-32 (zero `node:` imports; Worker-safe).
 */
export function computeCrc32(bytes: Uint8Array): number {
  const table = CRC32_SLICING_TABLES;
  let crc = -1;
  let i = 0;
  const limit = bytes.byteLength;

  if (IS_LITTLE_ENDIAN && limit >= 16) {
    const alignLead = (4 - (bytes.byteOffset & 3)) & 3;
    while (i < alignLead) {
      crc = (table[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
      i += 1;
    }
    const wordCount = (limit - i) >>> 2;
    const words = new Int32Array(bytes.buffer, bytes.byteOffset + i, wordCount);
    let w = 0;
    const wEnd = wordCount - 1;
    while (w < wEnd) {
      const lo = crc ^ (words[w] ?? 0);
      const hi = words[w + 1] ?? 0;
      crc =
        (table[1792 | (lo & 0xff)] ?? 0) ^
        (table[1536 | ((lo >>> 8) & 0xff)] ?? 0) ^
        (table[1280 | ((lo >>> 16) & 0xff)] ?? 0) ^
        (table[1024 | ((lo >>> 24) & 0xff)] ?? 0) ^
        (table[768 | (hi & 0xff)] ?? 0) ^
        (table[512 | ((hi >>> 8) & 0xff)] ?? 0) ^
        (table[256 | ((hi >>> 16) & 0xff)] ?? 0) ^
        (table[hi >>> 24] ?? 0);
      w += 2;
    }
    i += w << 2;
  }

  while (i < limit) {
    crc = (table[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
    i += 1;
  }
  return ~crc >>> 0;
}
