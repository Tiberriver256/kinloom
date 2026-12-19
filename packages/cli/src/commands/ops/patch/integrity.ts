import {
  getMediaPersonIds,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Place,
  type RawEvent,
  type RawPerson,
  validateNarrativeCitations,
} from '@kinloom/core';
import { CliValidationError } from '../../../errors.js';
import { findDuplicateNormalizedMediaFiles } from '../shared/mediaFiles.js';

export interface ArchiveReferentialIntegrityInput {
  readonly events: readonly RawEvent[];
  readonly kinship: readonly KinshipEdge[];
  readonly media: readonly MediaItem[];
  readonly allMedia: readonly MediaItem[];
  readonly narratives: readonly Narrative[];
  readonly peopleById: ReadonlyMap<string, RawPerson>;
  readonly placeIds: ReadonlySet<string>;
  readonly sourceIds: ReadonlySet<string>;
  readonly eventsById: ReadonlyMap<string, RawEvent>;
  /** When provided, validates that every `place.parent_id` exists in `placeIds`. */
  readonly places?: readonly Place[] | undefined;
  /** When true, validates narrative citations against `sourceIds` and `mediaIds` (or `allMedia`). */
  readonly validateCitations?: boolean | undefined;
  readonly mediaIds?: ReadonlySet<string> | undefined;
}

export function validateArchiveReferentialIntegrity(input: ArchiveReferentialIntegrityInput): void {
  const {
    places,
    events,
    kinship,
    media,
    allMedia,
    narratives,
    peopleById,
    placeIds,
    sourceIds,
    eventsById,
    validateCitations,
    mediaIds,
  } = input;

  if (places !== undefined) {
    for (const place of places) {
      if (place.parent_id && !placeIds.has(place.parent_id)) {
        throw new CliValidationError(
          `Place '${place.id}' references missing parent_id '${place.parent_id}'.`
        );
      }
    }
  }

  for (const ev of events) {
    if (ev.place_id && !placeIds.has(ev.place_id)) {
      throw new CliValidationError(`Event '${ev.id}' references missing place_id '${ev.place_id}'.`);
    }
    for (const pt of ev.participants) {
      if (!peopleById.has(pt.person_id)) {
        throw new CliValidationError(`Event '${ev.id}' references missing person_id '${pt.person_id}'.`);
      }
    }
    for (const ref of ev.sources) {
      if (!sourceIds.has(ref.source_id)) {
        throw new CliValidationError(`Event '${ev.id}' references missing source_id '${ref.source_id}'.`);
      }
    }
  }

  for (const edge of kinship) {
    if (!peopleById.has(edge.from)) {
      throw new CliValidationError(`Kinship edge references missing 'from' person '${edge.from}'.`);
    }
    if (!peopleById.has(edge.to)) {
      throw new CliValidationError(`Kinship edge references missing 'to' person '${edge.to}'.`);
    }
  }

  for (const item of media) {
    for (const pid of getMediaPersonIds(item)) {
      if (!peopleById.has(pid)) {
        throw new CliValidationError(`Media '${item.id}' references missing person_id '${pid}'.`);
      }
    }
    if (item.event_id && !eventsById.has(item.event_id)) {
      throw new CliValidationError(`Media '${item.id}' references missing event_id '${item.event_id}'.`);
    }
    if (item.source_id && !sourceIds.has(item.source_id)) {
      throw new CliValidationError(`Media '${item.id}' references missing source_id '${item.source_id}'.`);
    }
  }

  const [firstDuplicateMedia] = findDuplicateNormalizedMediaFiles(allMedia);
  if (firstDuplicateMedia !== undefined) {
    throw new CliValidationError(
      `Duplicate media file path '${firstDuplicateMedia.file}' shared by media IDs: ${firstDuplicateMedia.mediaIds.join(', ')}.`
    );
  }

  for (const nar of narratives) {
    if (nar.subject_person_id && !peopleById.has(nar.subject_person_id)) {
      throw new CliValidationError(
        `Narrative '${nar.id}' references missing subject_person_id '${nar.subject_person_id}'.`
      );
    }
    for (const pid of nar.person_ids) {
      if (!peopleById.has(pid)) {
        throw new CliValidationError(`Narrative '${nar.id}' references missing person_id '${pid}'.`);
      }
    }
    for (const plId of nar.place_ids) {
      if (!placeIds.has(plId)) {
        throw new CliValidationError(`Narrative '${nar.id}' references missing place_id '${plId}'.`);
      }
    }
    for (const evId of nar.event_ids) {
      if (!eventsById.has(evId)) {
        throw new CliValidationError(`Narrative '${nar.id}' references missing event_id '${evId}'.`);
      }
    }
    for (const srcId of nar.source_ids) {
      if (!sourceIds.has(srcId)) {
        throw new CliValidationError(`Narrative '${nar.id}' references missing source_id '${srcId}'.`);
      }
    }
  }

  if (validateCitations) {
    const resolvedMediaIds = mediaIds ?? new Set(allMedia.map((m) => m.id));
    const [firstCitationError] = validateNarrativeCitations(narratives, sourceIds, resolvedMediaIds);
    if (firstCitationError !== undefined) {
      throw new CliValidationError(firstCitationError);
    }
  }
}
