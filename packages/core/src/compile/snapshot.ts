import type { ArchiveRawSnapshot, NonKinshipEntityType, StoredEntityRow } from '../contracts.js';
import type {
  EventParticipant,
  EventSourceRef,
  KinshipEdge,
  MediaCalloutBbox,
  MediaItem,
  Narrative,
  Place,
  Pronunciation,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '../schemas/entities.js';
import { parseEntityPayload } from '../schemas/revisions.js';
import type { ExtractedSnapshotCollections } from './types.js';

export type ExtractedEntityCollections = Omit<ExtractedSnapshotCollections, 'kinship'>;

function applyPrimarySourceDefault<T extends { has_primary_source?: boolean | undefined }>(
  entity: T,
  rowHasPrimarySource: boolean
): T {
  if (!rowHasPrimarySource && entity.has_primary_source === undefined) {
    entity.has_primary_source = false;
  }
  return entity;
}

const SNAPSHOT_ENTITY_COLLECTORS: {
  [K in NonKinshipEntityType]: (collections: ExtractedEntityCollections, row: StoredEntityRow) => void;
} = {
  person(collections, row) {
    collections.people.push(
      applyPrimarySourceDefault(parseEntityPayload('person', row.data), row.has_primary_source)
    );
  },
  event(collections, row) {
    collections.events.push(
      applyPrimarySourceDefault(parseEntityPayload('event', row.data), row.has_primary_source)
    );
  },
  place(collections, row) {
    collections.places.push(
      applyPrimarySourceDefault(parseEntityPayload('place', row.data), row.has_primary_source)
    );
  },
  source(collections, row) {
    collections.sources.push(
      applyPrimarySourceDefault(parseEntityPayload('source', row.data), row.has_primary_source)
    );
  },
  media(collections, row) {
    collections.media.push(
      applyPrimarySourceDefault(parseEntityPayload('media', row.data), row.has_primary_source)
    );
  },
  narrative(collections, row) {
    collections.narratives.push(
      applyPrimarySourceDefault(parseEntityPayload('narrative', row.data), row.has_primary_source)
    );
  },
};

/**
 * Extracts active typed entity collections from raw stored entity rows, Zod-validating only
 * the requested entity types (or all non-kinship rows when `entityTypes` is omitted) and
 * applying `has_primary_source` defaults identically to {@link extractCollectionsFromSnapshot}.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered): returns raw, unfiltered archive entities so downstream
 * services can apply fail-closed living-person privacy checks with complete name lists.
 */
export function extractCollectionsFromEntityRows(
  entities: readonly StoredEntityRow[],
  entityTypes?: readonly NonKinshipEntityType[]
): ExtractedEntityCollections {
  const collections: ExtractedEntityCollections = {
    people: [],
    events: [],
    places: [],
    sources: [],
    media: [],
    narratives: [],
  };
  const allowedTypes = entityTypes ? new Set<NonKinshipEntityType>(entityTypes) : null;

  for (const row of entities) {
    if (row.deleted_at !== null) {
      continue;
    }
    if (allowedTypes !== null && !allowedTypes.has(row.entity_type)) {
      continue;
    }
    SNAPSHOT_ENTITY_COLLECTORS[row.entity_type](collections, row);
  }

  return collections;
}

/**
 * Extracts active typed entity collections from a raw storage snapshot for archive compilation or YAML export.
 */
export function extractCollectionsFromSnapshot(snapshot: ArchiveRawSnapshot): ExtractedSnapshotCollections {
  const collections: ExtractedSnapshotCollections = {
    ...extractCollectionsFromEntityRows(snapshot.entities),
    kinship: [],
  };

  for (const row of snapshot.kinship) {
    if (row.deleted_at === null) {
      collections.kinship.push(cloneKinship(row.edge));
    }
  }

  return collections;
}

function clonePronunciationFast(p: Pronunciation): Pronunciation {
  if (p.variants !== undefined || p.match_full_name_contains !== undefined) {
    return structuredClone(p);
  }
  return { ...p };
}

function cloneParticipantsFast(pts: readonly EventParticipant[]): EventParticipant[] {
  if (pts.length === 0) {
    return [];
  }
  return pts.map((pt) => ({ person_id: pt.person_id, role: pt.role }));
}

function cloneSourcesFast(srcs: readonly EventSourceRef[]): EventSourceRef[] {
  if (srcs.length === 0) {
    return [];
  }
  return srcs.map((src) => ({ ...src }));
}

export function clonePerson(p: RawPerson): RawPerson {
  const out: RawPerson = {
    ...p,
    alt_names: p.alt_names.length > 0 ? p.alt_names.slice() : [],
  };
  if (p.pronunciation) {
    out.pronunciation = clonePronunciationFast(p.pronunciation);
  }
  if (p.extensions !== undefined) {
    out.extensions = structuredClone(p.extensions);
  }
  return out;
}

export function cloneEvent(e: RawEvent): RawEvent {
  const out: RawEvent = {
    ...e,
    participants: cloneParticipantsFast(e.participants),
    sources: cloneSourcesFast(e.sources),
  };
  if (e.alternate_dates !== undefined) {
    out.alternate_dates = e.alternate_dates.map((a) => ({ ...a }));
  }
  if (e.alternate_places !== undefined) {
    out.alternate_places = e.alternate_places.map((a) => ({ ...a }));
  }
  if (e.fact_conflicts !== undefined) {
    out.fact_conflicts = e.fact_conflicts.map((a) => ({ ...a }));
  }
  if (e.weather_metrics !== undefined) {
    out.weather_metrics = { ...e.weather_metrics };
  }
  if (e.extensions !== undefined) {
    out.extensions = structuredClone(e.extensions);
  }
  return out;
}

export function clonePlace(p: Place): Place {
  const out: Place = { ...p };
  if (p.ancestor_ids !== undefined) {
    out.ancestor_ids = p.ancestor_ids.slice();
  }
  if (p.historical_names !== undefined) {
    out.historical_names = p.historical_names.map((h) => ({ ...h }));
  }
  if (p.pronunciation) {
    out.pronunciation = clonePronunciationFast(p.pronunciation);
  }
  if (p.sources !== undefined) {
    out.sources = cloneSourcesFast(p.sources);
  }
  if (p.extensions !== undefined) {
    out.extensions = structuredClone(p.extensions);
  }
  return out;
}

export function cloneSource(s: SourceRecord): SourceRecord {
  return { ...s };
}

export function cloneMedia(m: MediaItem): MediaItem {
  const out: MediaItem = { ...m };
  if (m.person_ids !== undefined) {
    out.person_ids = m.person_ids.slice();
  }
  if (m.callouts !== undefined) {
    out.callouts = m.callouts.map((c) => ({
      ...c,
      bbox: [...c.bbox] as MediaCalloutBbox,
    }));
  }
  if (m.extensions !== undefined) {
    out.extensions = structuredClone(m.extensions);
  }
  return out;
}

export function cloneKinship(k: KinshipEdge): KinshipEdge {
  return { ...k };
}

export function cloneNarrative(n: Narrative): Narrative {
  const out: Narrative = {
    ...n,
    person_ids: n.person_ids.slice(),
    place_ids: n.place_ids.slice(),
    event_ids: n.event_ids.slice(),
    source_ids: n.source_ids.slice(),
  };
  if (n.extensions !== undefined) {
    out.extensions = structuredClone(n.extensions);
  }
  return out;
}
