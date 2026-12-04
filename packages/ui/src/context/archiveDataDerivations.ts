import type { ArchiveBundle, ArchiveEvent, Person, Place, ReadingsBundle, SourceRecord } from '@kinloom/core';

export interface ArchiveEntityMaps {
  readonly peopleById: Map<string, Person>;
  readonly peopleBySlug: Map<string, Person>;
  readonly placesById: Map<string, Place>;
  readonly placesBySlug: Map<string, Place>;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly eventsById: Map<string, ArchiveEvent>;
}

export function buildArchiveEntityMaps(bundle: ArchiveBundle | null): ArchiveEntityMaps {
  const peopleById = new Map<string, Person>();
  const peopleBySlug = new Map<string, Person>();
  const placesById = new Map<string, Place>();
  const placesBySlug = new Map<string, Place>();
  const sourcesById = new Map<string, SourceRecord>();
  const eventsById = new Map<string, ArchiveEvent>();
  if (bundle) {
    for (const p of bundle.people) {
      peopleById.set(p.id, p);
      peopleBySlug.set(p.slug, p);
    }
    for (const pl of bundle.places) {
      placesById.set(pl.id, pl);
      placesBySlug.set(pl.slug, pl);
    }
    for (const s of bundle.sources) {
      sourcesById.set(s.id, s);
    }
    for (const e of bundle.events) {
      eventsById.set(e.id, e);
    }
  }
  return { peopleById, peopleBySlug, placesById, placesBySlug, sourcesById, eventsById };
}

export function deriveReadableSourceIds(
  readings: ReadingsBundle | null,
  configuredFeaturedDocId: string | undefined
): ReadonlySet<string> {
  const set = new Set<string>();
  if (readings) {
    for (const [docId, doc] of Object.entries(readings.documents)) {
      if (doc.pages.length > 0) {
        set.add(docId);
      }
    }
  } else if (configuredFeaturedDocId) {
    set.add(configuredFeaturedDocId);
  }
  return set;
}

export function deriveFeaturedDocumentId(
  readings: ReadingsBundle | null,
  configuredFeaturedDocId: string | undefined
): string | null {
  if (configuredFeaturedDocId) {
    if (!readings || readings.documents[configuredFeaturedDocId]) {
      return configuredFeaturedDocId;
    }
  }
  if (readings) {
    const first = Object.values(readings.documents).find((doc) => doc.pages.length > 0);
    if (first) {
      return first.source_id;
    }
  }
  return configuredFeaturedDocId ?? null;
}
