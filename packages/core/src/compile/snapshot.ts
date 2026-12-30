import type { ArchiveRawSnapshot, NonKinshipEntityType, StoredEntityRow } from '../contracts.js';
import type {
  ArchiveEvent,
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

export function clonePronunciationLexiconFast(
  lexicon: Readonly<Record<string, Pronunciation>>
): Record<string, Pronunciation> {
  const out: Record<string, Pronunciation> = {};
  for (const [key, entry] of Object.entries(lexicon)) {
    out[key] = clonePronunciationFast(entry);
  }
  return out;
}

function cloneParticipantsFast(pts: readonly EventParticipant[]): EventParticipant[] {
  const len = pts.length;
  if (len === 0) {
    return [];
  }
  if (len === 1) {
    const pt0 = pts[0];
    return pt0 ? [{ person_id: pt0.person_id, role: pt0.role }] : [];
  }
  const out = new Array<EventParticipant>(len);
  for (let i = 0; i < len; i += 1) {
    const pt = pts[i];
    if (pt) {
      out[i] = { person_id: pt.person_id, role: pt.role };
    }
  }
  return out;
}

function cloneEventSourceRefFast(src: EventSourceRef): EventSourceRef {
  if (src.claimed_date === undefined && src.scan_url === undefined && src.scan_title === undefined) {
    if (src.citation_detail !== undefined) {
      return {
        source_id: src.source_id,
        confidence: src.confidence,
        citation_detail: src.citation_detail,
      };
    }
    return {
      source_id: src.source_id,
      confidence: src.confidence,
    };
  }
  const out: EventSourceRef = {
    source_id: src.source_id,
    confidence: src.confidence,
  };
  if (src.claimed_date !== undefined) {
    out.claimed_date = src.claimed_date;
  }
  if (src.citation_detail !== undefined) {
    out.citation_detail = src.citation_detail;
  }
  if (src.scan_url !== undefined) {
    out.scan_url = src.scan_url;
  }
  if (src.scan_title !== undefined) {
    out.scan_title = src.scan_title;
  }
  return out;
}

function cloneSourcesFast(srcs: readonly EventSourceRef[]): EventSourceRef[] {
  const len = srcs.length;
  if (len === 0) {
    return [];
  }
  if (len === 1) {
    const s0 = srcs[0];
    return s0 ? [cloneEventSourceRefFast(s0)] : [];
  }
  const out = new Array<EventSourceRef>(len);
  for (let i = 0; i < len; i += 1) {
    const s = srcs[i];
    if (s) {
      out[i] = cloneEventSourceRefFast(s);
    }
  }
  return out;
}

function clonePlaceAncestorsFast(anc: readonly string[] | undefined): string[] {
  if (!anc || anc.length === 0) {
    return [];
  }
  const len = anc.length;
  if (len === 4) {
    const a0 = anc[0];
    const a1 = anc[1];
    const a2 = anc[2];
    const a3 = anc[3];
    if (a0 !== undefined && a1 !== undefined && a2 !== undefined && a3 !== undefined) {
      return [a0, a1, a2, a3];
    }
  } else if (len === 3) {
    const a0 = anc[0];
    const a1 = anc[1];
    const a2 = anc[2];
    if (a0 !== undefined && a1 !== undefined && a2 !== undefined) {
      return [a0, a1, a2];
    }
  } else if (len === 2) {
    const a0 = anc[0];
    const a1 = anc[1];
    if (a0 !== undefined && a1 !== undefined) {
      return [a0, a1];
    }
  } else if (len === 1) {
    const a0 = anc[0];
    if (a0 !== undefined) {
      return [a0];
    }
  }
  return anc.slice();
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
  const participants = cloneParticipantsFast(e.participants);
  const sources = cloneSourcesFast(e.sources);
  if (
    e.category !== undefined &&
    e.has_primary_source !== undefined &&
    e.alternate_dates === undefined &&
    e.alternate_places === undefined &&
    e.fact_conflicts === undefined &&
    e.place_precision === undefined &&
    e.severity_rank === undefined &&
    e.weather_metrics === undefined &&
    e.source_url === undefined &&
    e.photo_url === undefined &&
    e.photo_placeholder_caption === undefined &&
    e.extensions === undefined
  ) {
    return {
      id: e.id,
      title: e.title,
      scope: e.scope,
      event_kind: e.event_kind,
      category: e.category,
      edtf_date: e.edtf_date,
      place_id: e.place_id,
      summary: e.summary,
      participants,
      sources,
      has_primary_source: e.has_primary_source,
    };
  }
  const out: RawEvent = {
    ...e,
    participants,
    sources,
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

export function cloneArchiveEvent(e: ArchiveEvent): ArchiveEvent {
  const participants = cloneParticipantsFast(e.participants);
  const sources = cloneSourcesFast(e.sources);
  const placeAncestors = clonePlaceAncestorsFast(e.place_ancestors);
  if (
    e.category !== undefined &&
    e.has_primary_source !== undefined &&
    e.alternate_dates === undefined &&
    e.alternate_places === undefined &&
    e.fact_conflicts === undefined &&
    e.place_precision === undefined &&
    e.severity_rank === undefined &&
    e.weather_metrics === undefined &&
    e.source_url === undefined &&
    e.photo_url === undefined &&
    e.photo_placeholder_caption === undefined &&
    e.extensions === undefined
  ) {
    return {
      id: e.id,
      title: e.title,
      scope: e.scope,
      event_kind: e.event_kind,
      category: e.category,
      edtf_date: e.edtf_date,
      place_id: e.place_id,
      summary: e.summary,
      participants,
      sources,
      has_primary_source: e.has_primary_source,
      time_min: e.time_min,
      time_max: e.time_max,
      display_date: e.display_date,
      year: e.year,
      place_ancestors: placeAncestors,
    };
  }
  const out: ArchiveEvent = {
    ...e,
    participants,
    sources,
    time_min: e.time_min,
    time_max: e.time_max,
    display_date: e.display_date,
    year: e.year,
    place_ancestors: placeAncestors,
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
  if (k.family_xref !== undefined) {
    return {
      from: k.from,
      to: k.to,
      relation: k.relation,
      family_xref: k.family_xref,
    };
  }
  return {
    from: k.from,
    to: k.to,
    relation: k.relation,
  };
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
