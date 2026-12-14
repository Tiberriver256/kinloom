import type { ArchiveBundle, KinloomSiteConfig } from '../schemas/index.js';
import { BOOK_IR_SCHEMA_VERSION, BOOK_TYPST_ENGINE_VERSION } from './contracts.js';

const TEXT_ENCODER = new TextEncoder();
const INITIAL_BUFFER_BYTES = 65_536;

class CanonicalUtf8Writer {
  private buf: Uint8Array<ArrayBuffer>;
  private pos = 0;

  constructor(initialSize = INITIAL_BUFFER_BYTES) {
    this.buf = new Uint8Array(initialSize);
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

  private writeQuotedString(text: string): void {
    const len = text.length;
    this.ensure(len + 2);
    const buf = this.buf;
    let p = this.pos;
    buf[p] = 0x22; // "
    p += 1;
    for (let i = 0; i < len; i += 1) {
      const code = text.charCodeAt(i);
      if (code >= 0x20 && code <= 0x7f && code !== 0x22 && code !== 0x5c) {
        buf[p] = code;
        p += 1;
      } else {
        // Fallback for escaped characters or non-ASCII UTF-8 sequences.
        const encoded = TEXT_ENCODER.encode(JSON.stringify(text));
        this.ensure(encoded.length);
        this.buf.set(encoded, this.pos);
        this.pos += encoded.length;
        return;
      }
    }
    buf[p] = 0x22; // "
    this.pos = p + 1;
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
      this.writeAscii(Number.isFinite(value as number) ? String(value) : 'null');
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
      for (let i = 0; i < value.length; i += 1) {
        if (i > 0) {
          this.writeByte(0x2c); // ,
        }
        this.writeValue(value[i]);
      }
      this.writeByte(0x5d); // ]
      return;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const len = keys.length;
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
    this.writeByte(0x7b); // {
    let wroteProperty = false;
    for (let i = 0; i < len; i += 1) {
      const key = keys[i] as string;
      const propValue = record[key];
      if (propValue === undefined || typeof propValue === 'function' || typeof propValue === 'symbol') {
        continue;
      }
      if (wroteProperty) {
        this.writeByte(0x2c); // ,
      } else {
        wroteProperty = true;
      }
      this.writeQuotedString(key);
      this.writeByte(0x3a); // :
      this.writeValue(propValue);
    }
    this.writeByte(0x7d); // }
  }

  toBytes(): Uint8Array<ArrayBuffer> {
    return this.buf.subarray(0, this.pos);
  }
}

function serializeCanonicalUtf8(value: unknown): Uint8Array<ArrayBuffer> {
  const writer = new CanonicalUtf8Writer();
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
  const encoded = serializeCanonicalUtf8({
    irSchemaVersion: options.irSchemaVersion ?? BOOK_IR_SCHEMA_VERSION,
    engineVersion: options.engineVersion ?? BOOK_TYPST_ENGINE_VERSION,
    edition: options.edition ?? 'public',
    title: options.title ?? null,
    subtitle: options.subtitle ?? null,
    dedication: options.dedication ?? null,
    people: bundle.people,
    events: bundle.events,
    places: bundle.places,
    sources: bundle.sources,
    media: bundle.media,
    narratives: bundle.narratives,
    kinship: bundle.kinship,
  });
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}
