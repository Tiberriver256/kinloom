import type { D1Database } from '../../types.js';

/**
 * Lazily discovered per-D1Database schema capability flags.
 *
 * Each flag is tri-state:
 * - `undefined`: not yet observed for this D1Database instance
 * - `true`: migration objects verified or observed present
 * - `false`: missing-table or missing-column error observed; skip failing SQL paths
 */
export interface D1SchemaCapabilities {
  /** Migration 0011_revision_batches.sql (`revision_batches` table and `revisions.change_kind`/`include_in_digest`). */
  changesetSchema?: boolean | undefined;
  /** Migration 0007_steward_reviews.sql (`steward_reviews` table). */
  stewardReviews?: boolean | undefined;
  /** Migration 0012_magic_link_next_path.sql (`magic_links.next_path` column). */
  magicLinksNextPath?: boolean | undefined;
}

export type D1SchemaCapabilityKey = keyof D1SchemaCapabilities;

const schemaCapabilityCaches = new WeakMap<D1Database, D1SchemaCapabilities>();

export function getD1SchemaCapabilities(db: D1Database): D1SchemaCapabilities {
  let entry = schemaCapabilityCaches.get(db);
  if (!entry) {
    entry = {};
    schemaCapabilityCaches.set(db, entry);
  }
  return entry;
}

export function getD1SchemaCapability(db: D1Database, key: D1SchemaCapabilityKey): boolean | undefined {
  return schemaCapabilityCaches.get(db)?.[key];
}

export function setD1SchemaCapability(db: D1Database, key: D1SchemaCapabilityKey, value: boolean): void {
  const entry = getD1SchemaCapabilities(db);
  entry[key] = value;
}
