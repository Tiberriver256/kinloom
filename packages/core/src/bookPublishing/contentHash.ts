import type { ArchiveBundle } from '../schemas/index.js';
import { BOOK_IR_SCHEMA_VERSION, BOOK_TYPST_ENGINE_VERSION } from './contracts.js';

const TEXT_ENCODER = new TextEncoder();

function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = canonicalizeValue(v);
    }
    return out;
  }
  return value;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    hex += b.toString(16).padStart(2, '0');
  }
  return hex;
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
  const payload = canonicalizeValue({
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
  const encoded = TEXT_ENCODER.encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return `sha256:${bytesToHex(new Uint8Array(digest))}`;
}
