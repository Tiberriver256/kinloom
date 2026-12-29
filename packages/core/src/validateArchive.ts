import { validateNarrativeCitations } from './citations.js';
import { fastLocaleCompare } from './fastCompare.js';
import { validateNarrativeInlineMediaStrips } from './inlineMediaStrip.js';
import type {
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from './schemas/entities.js';
import { getMediaPersonIds } from './schemas/pureHelpers.js';

/**
 * Entity collection keys checked for duplicate IDs.
 */
export type DuplicateEntityCollection = 'people' | 'places' | 'sources' | 'events' | 'media' | 'narratives';

/**
 * One duplicate entity ID detected within an archive collection.
 */
export interface DuplicateEntityIdEntry {
  readonly collection: DuplicateEntityCollection;
  readonly file: string;
  readonly id: string;
  readonly count: number;
}

/**
 * Raw archive collections checked by {@link findDuplicateEntityIds}.
 */
export interface DuplicateEntityIdInput {
  readonly people?: readonly Pick<RawPerson, 'id'>[];
  readonly places?: readonly Pick<Place, 'id'>[];
  readonly sources?: readonly Pick<SourceRecord, 'id'>[];
  readonly events?: readonly Pick<RawEvent, 'id'>[];
  readonly media?: readonly Pick<MediaItem, 'id'>[];
  readonly narratives?: readonly Pick<Narrative, 'id'>[];
}

const DUPLICATE_ID_COLLECTIONS: readonly {
  readonly collection: DuplicateEntityCollection;
  readonly file: string;
}[] = [
  { collection: 'people', file: 'data/people.yaml' },
  { collection: 'places', file: 'data/places.yaml' },
  { collection: 'sources', file: 'data/sources.yaml' },
  { collection: 'events', file: 'data/events.yaml' },
  { collection: 'media', file: 'data/media.yaml' },
  { collection: 'narratives', file: 'data/narratives.yaml' },
];

/**
 * Scans raw entity collections before any Map or Set deduplication and reports every duplicate ID
 * with its collection name, YAML file path, and occurrence count in deterministic order.
 *
 * @remarks
 * Operates on raw pre-filtered collections without emitting living-person PII beyond the duplicate
 * entity identifier itself.
 */
export function findDuplicateEntityIds(input: DuplicateEntityIdInput): DuplicateEntityIdEntry[] {
  const duplicates: DuplicateEntityIdEntry[] = [];
  for (const { collection, file } of DUPLICATE_ID_COLLECTIONS) {
    const items = input[collection];
    if (!items || items.length < 2) {
      continue;
    }
    const seen = new Set<string>();
    let dupCounts: Map<string, number> | null = null;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item === undefined) continue;
      const id = item.id;
      const prevSize = seen.size;
      seen.add(id);
      if (seen.size === prevSize) {
        if (!dupCounts) {
          dupCounts = new Map<string, number>();
        }
        dupCounts.set(id, (dupCounts.get(id) ?? 1) + 1);
      }
    }
    if (!dupCounts) {
      continue;
    }
    const collectionDuplicates: DuplicateEntityIdEntry[] = [];
    for (const [id, count] of dupCounts.entries()) {
      collectionDuplicates.push({ collection, file, id, count });
    }
    collectionDuplicates.sort((a, b) => fastLocaleCompare(a.id, b.id));
    duplicates.push(...collectionDuplicates);
  }
  return duplicates;
}

/**
 * Formats one {@link DuplicateEntityIdEntry} into a human-readable validation error.
 */
export function formatDuplicateEntityIdError(dup: DuplicateEntityIdEntry): string {
  return `Duplicate ${dup.collection} id '${dup.id}' in ${dup.file} (${dup.count} occurrences).`;
}

/**
 * Raw archive collections passed to {@link validateArchive} for referential integrity checks.
 */
export interface ValidateArchiveInput {
  people: readonly Pick<RawPerson, 'id'>[];
  places?: readonly Pick<Place, 'id'>[];
  events?: readonly Pick<RawEvent, 'id' | 'place_id' | 'participants' | 'sources'>[];
  sources?: readonly Pick<SourceRecord, 'id'>[];
  kinship?: readonly Pick<KinshipEdge, 'from' | 'to' | 'relation'>[];
  media?: readonly Pick<
    MediaItem,
    'id' | 'person_id' | 'person_ids' | 'event_id' | 'source_id' | 'callouts'
  >[];
  narratives?: readonly (Pick<
    Narrative,
    'id' | 'kind' | 'subject_person_id' | 'person_ids' | 'place_ids' | 'event_ids' | 'source_ids'
  > & { body_md?: string })[];
}

/**
 * Result returned by {@link validateArchive}.
 */
export interface ArchiveValidationResult {
  ok: boolean;
  errors: string[];
}

/**
 * Validates duplicate entity IDs and cross-entity referential integrity across raw archive collections.
 *
 * @remarks
 * Checks duplicate IDs across `people`, `places`, `sources`, `events`, `media`, and `narratives`
 * before building lookup sets, then checks event participants, places, and source references,
 * kinship endpoints, media links, narrative entity references, and inline Markdown citation tokens
 * against known IDs.
 *
 * @param input - Raw archive collections to cross-check.
 * @returns {@link ArchiveValidationResult} with `ok: true` when `errors` is empty.
 */
export function validateArchive(input: ValidateArchiveInput): ArchiveValidationResult {
  const errors: string[] = [];
  for (const dup of findDuplicateEntityIds(input)) {
    errors.push(formatDuplicateEntityIdError(dup));
  }
  const personIds = new Set(input.people.map((p) => p.id));
  const placeIds = input.places ? new Set(input.places.map((p) => p.id)) : null;
  const eventIds = input.events ? new Set(input.events.map((e) => e.id)) : null;
  const sourceIds = input.sources ? new Set(input.sources.map((s) => s.id)) : null;

  for (const ev of input.events ?? []) {
    if (ev.place_id && placeIds && !placeIds.has(ev.place_id)) {
      errors.push(`Event '${ev.id}' references missing place_id '${ev.place_id}'.`);
    }
    for (const pt of ev.participants) {
      if (!personIds.has(pt.person_id)) {
        errors.push(`Event '${ev.id}' references missing person_id '${pt.person_id}'.`);
      }
    }
    if (sourceIds) {
      for (const ref of ev.sources) {
        if (!sourceIds.has(ref.source_id)) {
          errors.push(`Event '${ev.id}' references missing source_id '${ref.source_id}'.`);
        }
      }
    }
  }

  for (const edge of input.kinship ?? []) {
    if (!personIds.has(edge.from)) {
      errors.push(
        `Kinship edge '${edge.from}|${edge.to}|${edge.relation}' references missing 'from' person '${edge.from}'.`
      );
    }
    if (!personIds.has(edge.to)) {
      errors.push(
        `Kinship edge '${edge.from}|${edge.to}|${edge.relation}' references missing 'to' person '${edge.to}'.`
      );
    }
  }

  for (const item of input.media ?? []) {
    for (const pid of getMediaPersonIds(item)) {
      if (!personIds.has(pid)) {
        errors.push(`Media '${item.id}' references missing person_id '${pid}'.`);
      }
    }
    if (item.event_id && eventIds && !eventIds.has(item.event_id)) {
      errors.push(`Media '${item.id}' references missing event_id '${item.event_id}'.`);
    }
    if (item.source_id && sourceIds && !sourceIds.has(item.source_id)) {
      errors.push(`Media '${item.id}' references missing source_id '${item.source_id}'.`);
    }
  }

  for (const nar of input.narratives ?? []) {
    if (nar.subject_person_id !== undefined) {
      if (!personIds.has(nar.subject_person_id)) {
        errors.push(`Narrative '${nar.id}' references missing subject_person_id '${nar.subject_person_id}'.`);
      } else if (
        nar.kind === 'biography' &&
        nar.person_ids.length > 0 &&
        !nar.person_ids.includes(nar.subject_person_id)
      ) {
        errors.push(
          `Biography narrative '${nar.id}' subject_person_id '${nar.subject_person_id}' is not listed in person_ids.`
        );
      }
    }
    for (const pid of nar.person_ids) {
      if (!personIds.has(pid)) {
        errors.push(`Narrative '${nar.id}' references missing person_id '${pid}'.`);
      }
    }
    if (placeIds) {
      for (const plId of nar.place_ids) {
        if (!placeIds.has(plId)) {
          errors.push(`Narrative '${nar.id}' references missing place_id '${plId}'.`);
        }
      }
    }
    if (eventIds) {
      for (const evId of nar.event_ids) {
        if (!eventIds.has(evId)) {
          errors.push(`Narrative '${nar.id}' references missing event_id '${evId}'.`);
        }
      }
    }
    if (sourceIds) {
      for (const srcId of nar.source_ids) {
        if (!sourceIds.has(srcId)) {
          errors.push(`Narrative '${nar.id}' references missing source_id '${srcId}'.`);
        }
      }
    }
  }

  if (sourceIds && input.narratives && input.narratives.length > 0) {
    const mediaIds = input.media ? new Set(input.media.map((m) => m.id)) : null;
    errors.push(...validateNarrativeCitations(input.narratives, sourceIds, mediaIds));
  }
  if (input.media && input.narratives && input.narratives.length > 0) {
    const mediaIds = new Set(input.media.map((m) => m.id));
    const mediaById = new Map(input.media.map((m) => [m.id, m]));
    errors.push(...validateNarrativeInlineMediaStrips(input.narratives, mediaIds, mediaById));
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}
