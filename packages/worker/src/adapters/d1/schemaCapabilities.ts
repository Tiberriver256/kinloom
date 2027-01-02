import type { D1Database } from '../../types.js';

/**
 * Negative (`false`) capability observations expire after 30 seconds so
 * in-place D1 migrations (`wrangler d1 migrations apply` without redeploying
 * the Worker, or lazy migrations in tests) are picked up automatically without
 * isolate restarts. Positive (`true`) observations are monotonic in Kinloom and
 * remain cached for the isolate lifetime.
 */
export const D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS = 30_000;

/**
 * Lazily discovered per-D1Database schema capability flags.
 *
 * Each flag is tri-state:
 * - `undefined`: not yet observed (or expired negative observation) for this D1Database instance
 * - `true`: migration objects verified or observed present (cached for isolate lifetime)
 * - `false`: missing-table or missing-column error observed within the negative TTL window
 */
export interface D1SchemaCapabilities {
  /** Migration 0011_revision_batches.sql (`revision_batches` table and `revisions.change_kind`/`include_in_digest`). */
  changesetSchema?: boolean | undefined;
  /** Migration 0007_steward_reviews.sql (`steward_reviews` table). */
  stewardReviews?: boolean | undefined;
  /** Migration 0012_magic_link_next_path.sql (`magic_links.next_path` column). */
  magicLinksNextPath?: boolean | undefined;
  /** Migration 0015_media_url_references.sql (`media_url_references` table exists and backfill is complete). */
  mediaUrlReferences?: boolean | undefined;
  /** Migration 0015_media_url_references.sql (`media_url_references` table exists for atomic write-side inserts). */
  mediaUrlReferencesTable?: boolean | undefined;
  /** Migration 0015_media_url_references.sql (`media_url_references_meta` watermark row has been seeded). */
  mediaUrlReferencesMetaSeeded?: boolean | undefined;
  /** Migration 0018_portrait_media_links.sql (`portrait_media_links` table exists and backfill is complete). */
  portraitMediaLinks?: boolean | undefined;
  /** Migration 0018_portrait_media_links.sql (`portrait_media_links` table exists for atomic write-side sync). */
  portraitMediaLinksTable?: boolean | undefined;
  /** Migration 0018_portrait_media_links.sql (`portrait_media_links_meta` watermark row has been seeded). */
  portraitMediaLinksMetaSeeded?: boolean | undefined;
  /** Migration 0022_reading_source_links.sql (`reading_source_links` table exists and backfill is complete). */
  readingSourceLinks?: boolean | undefined;
  /** Migration 0022_reading_source_links.sql (`reading_source_links` table exists for atomic write-side sync). */
  readingSourceLinksTable?: boolean | undefined;
  /** Migration 0022_reading_source_links.sql (`reading_source_links_meta` watermark row has been seeded). */
  readingSourceLinksMetaSeeded?: boolean | undefined;
  /** Projection table `person_narrative_links` exists and backfill is complete. */
  personNarrativeLinks?: boolean | undefined;
  /** Projection table `person_narrative_links` exists for atomic write-side sync. */
  personNarrativeLinksTable?: boolean | undefined;
  /** Projection table `person_narrative_links_meta` watermark row has been seeded. */
  personNarrativeLinksMetaSeeded?: boolean | undefined;
  /** Migration 0024 (`person_privacy_index` table exists and backfill is complete). */
  personPrivacyIndex?: boolean | undefined;
  /** Migration 0024 (`person_privacy_index` table exists for atomic write-side sync). */
  personPrivacyIndexTable?: boolean | undefined;
  /** Migration 0024 (`person_privacy_index_meta` watermark row has been seeded). */
  personPrivacyIndexMetaSeeded?: boolean | undefined;
}

export type D1SchemaCapabilityKey = keyof D1SchemaCapabilities;

interface D1SchemaCapabilityEntry {
  readonly value: boolean;
  /** Epoch ms when a negative (`false`) observation expires; `null` for monotonic `true` entries. */
  readonly expiresAtMs: number | null;
}

type D1SchemaCapabilityStore = Partial<Record<D1SchemaCapabilityKey, D1SchemaCapabilityEntry>>;

const schemaCapabilityCaches = new WeakMap<D1Database, D1SchemaCapabilityStore>();

function getOrCreateSchemaCapabilityStore(db: D1Database): D1SchemaCapabilityStore {
  let store = schemaCapabilityCaches.get(db);
  if (!store) {
    store = {};
    schemaCapabilityCaches.set(db, store);
  }
  return store;
}

export function getD1SchemaCapability(
  db: D1Database,
  key: D1SchemaCapabilityKey,
  nowMs: number = Date.now()
): boolean | undefined {
  const store = schemaCapabilityCaches.get(db);
  const entry = store?.[key];
  if (!entry) {
    return undefined;
  }
  if (entry.value) {
    return true;
  }
  if (entry.expiresAtMs !== null && nowMs >= entry.expiresAtMs) {
    delete store[key];
    return undefined;
  }
  return false;
}

export function setD1SchemaCapability(
  db: D1Database,
  key: D1SchemaCapabilityKey,
  value: boolean,
  nowMs: number = Date.now()
): void {
  const store = getOrCreateSchemaCapabilityStore(db);
  store[key] = value
    ? { value: true, expiresAtMs: null }
    : { value: false, expiresAtMs: nowMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS };
}
