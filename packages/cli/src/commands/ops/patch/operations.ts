import {
  deriveKinshipEdgeId,
  getMediaPersonIds,
  type KinshipEdge,
  KinshipEdgeSchema,
  type MediaItem,
  MediaItemSchema,
  type Narrative,
  NarrativeSchema,
  type Place,
  PlaceSchema,
  type RawEvent,
  RawEventSchema,
  type RawPerson,
  RawPersonSchema,
  type SourceRecord,
  SourceRecordSchema,
  validateNarrativeCitations,
} from '@kinloom/core';
import type { ZodError, ZodType } from 'zod';
import { CliValidationError } from '../../../errors.js';
import type { LoadedLocalArchiveRepo } from '../../dataFiles.js';
import { compileAndAuditMergedArchive } from '../shared/bundlePrivacy.js';
import { canonicalJsonStringify, isPlainObject } from '../shared/integrateEngine/primitives.js';
import { SAFE_SLUG_RE } from '../shared/integrateEngine/types.js';
import { findDuplicateNormalizedMediaFiles } from '../shared/mediaFiles.js';
import type { AppliedMultiEntityPatch } from './apply.js';
import {
  assertLivingPersonPrivacyInvariants,
  assertPatchedRelationsLivingPrivacy,
  isEffectiveLivingPerson,
} from './privacy.js';
import type { PatchEntityCounts, PatchEntityType, PatchOperation, PatchOperationSummary } from './types.js';

const ENTITY_TYPE_ALIASES: Readonly<Record<string, PatchEntityType>> = {
  person: 'people',
  people: 'people',
  event: 'events',
  events: 'events',
  place: 'places',
  places: 'places',
  source: 'sources',
  sources: 'sources',
  media: 'media',
  narrative: 'narratives',
  narratives: 'narratives',
  kinship: 'kinship',
  kinship_edge: 'kinship',
};

interface MutableEntityCounts {
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
}

function createZeroCounts(): MutableEntityCounts {
  return { added: 0, updated: 0, unchanged: 0, removed: 0 };
}

function formatZodError(err: ZodError): string {
  return err.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`).join('; ');
}

function parseEntityWithSchema<T>(schema: ZodType<T>, raw: unknown, label: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new CliValidationError(`Invalid ${label}: ${formatZodError(result.error)}`);
  }
  return result.data;
}

function assertNonZeroPlaceCoordinates(place: Place, label: string): void {
  if (Math.abs(place.lat) < 1e-9 && Math.abs(place.lng) < 1e-9) {
    throw new CliValidationError(`${label} (${place.id}) has forbidden (0, 0) coordinates.`);
  }
}

export function isOperationsPatchDocument(rawPatch: unknown): boolean {
  return (
    (Array.isArray(rawPatch) && rawPatch.length > 0) ||
    (isPlainObject(rawPatch) && Object.hasOwn(rawPatch, 'operations'))
  );
}

export function parsePatchOperations(rawPatch: unknown): readonly PatchOperation[] {
  let rawList: unknown;
  if (Array.isArray(rawPatch)) {
    rawList = rawPatch;
  } else if (isPlainObject(rawPatch)) {
    const extraKeys = Object.keys(rawPatch).filter((key) => key !== 'operations');
    if (extraKeys.length > 0) {
      throw new CliValidationError(
        `Cannot mix 'operations' with other top-level keys (${extraKeys.join(', ')}) in the same patch document.`
      );
    }
    rawList = rawPatch['operations'];
  } else {
    throw new CliValidationError('Patch operations document must be a JSON/YAML object or array.');
  }

  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new CliValidationError("Patch 'operations' must be a non-empty array.");
  }

  const parsed: PatchOperation[] = [];
  for (const [i, entry] of rawList.entries()) {
    const label = `operations[${i}]`;
    if (!isPlainObject(entry)) {
      throw new CliValidationError(`${label} must be an object.`);
    }

    const rawOp = entry['op'];
    if (rawOp !== 'replace' && rawOp !== 'delete') {
      throw new CliValidationError(
        `Invalid op '${String(rawOp)}' in ${label}. Expected 'replace' or 'delete'.`
      );
    }

    const rawEntityType = entry['entity_type'];
    const entityType =
      typeof rawEntityType === 'string' ? ENTITY_TYPE_ALIASES[rawEntityType.trim().toLowerCase()] : undefined;
    if (!entityType) {
      throw new CliValidationError(
        `Invalid entity_type '${String(rawEntityType)}' in ${label}. Expected one of: people, events, places, sources, media, narratives, kinship.`
      );
    }

    const rawId = entry['id'];
    if (typeof rawId !== 'string' || rawId.trim().length === 0) {
      throw new CliValidationError(`${label} requires a non-empty string 'id'.`);
    }
    const id = rawId.trim();

    if (rawOp === 'delete') {
      parsed.push({ op: 'delete', entity_type: entityType, id });
      continue;
    }

    const rawFields = entry['fields'];
    if (!isPlainObject(rawFields) || Object.keys(rawFields).length === 0) {
      throw new CliValidationError(`${label} with op 'replace' requires a non-empty 'fields' object.`);
    }
    if (Object.hasOwn(rawFields, 'id') && rawFields['id'] !== id) {
      throw new CliValidationError(
        `${label} cannot change entity id '${id}' to '${String(rawFields['id'])}'.`
      );
    }

    parsed.push({
      op: 'replace',
      entity_type: entityType,
      id,
      fields: rawFields,
    });
  }

  return parsed;
}

function diffChangedFields(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  fieldKeys: readonly string[]
): string[] {
  const changed: string[] = [];
  for (const key of fieldKeys) {
    if (canonicalJsonStringify(prev[key]) !== canonicalJsonStringify(next[key])) {
      changed.push(key);
    }
  }
  return changed.toSorted((a, b) => a.localeCompare(b));
}

function applyCollectionOperation<T extends object>(input: {
  readonly items: T[];
  readonly getKey: (item: T) => string;
  readonly notFoundHint?: string;
  readonly operation: PatchOperation;
  readonly opLabel: string;
  readonly counts: MutableEntityCounts;
  readonly parseAndValidate: (merged: Record<string, unknown>, existing: T) => T;
  readonly onBeforeDelete?: (existing: T) => void;
}): PatchOperationSummary {
  const { items, getKey, notFoundHint, operation, opLabel, counts, parseAndValidate, onBeforeDelete } = input;
  const idx = items.findIndex((item) => getKey(item) === operation.id);
  const existing = idx === -1 ? undefined : items[idx];
  if (existing === undefined) {
    const suffix = notFoundHint ? ` ${notFoundHint}` : '';
    throw new CliValidationError(
      `Unknown ${operation.entity_type} id '${operation.id}' in ${opLabel}.${suffix}`
    );
  }

  if (operation.op === 'delete') {
    onBeforeDelete?.(existing);
    items.splice(idx, 1);
    counts.removed += 1;
    return {
      op: 'delete',
      entity_type: operation.entity_type,
      id: operation.id,
      status: 'deleted',
    };
  }

  const prevRecord: Record<string, unknown> = Object.fromEntries(Object.entries(existing));
  const merged: Record<string, unknown> = {
    ...structuredClone(prevRecord),
    ...structuredClone(operation.fields),
  };
  const next = parseAndValidate(merged, existing);
  if (canonicalJsonStringify(existing) === canonicalJsonStringify(next)) {
    counts.unchanged += 1;
    return {
      op: 'replace',
      entity_type: operation.entity_type,
      id: operation.id,
      status: 'unchanged',
      changedFields: [],
    };
  }

  items[idx] = next;
  counts.updated += 1;
  return {
    op: 'replace',
    entity_type: operation.entity_type,
    id: operation.id,
    status: 'updated',
    changedFields: diffChangedFields(
      prevRecord,
      Object.fromEntries(Object.entries(next)),
      Object.keys(operation.fields)
    ),
  };
}

function validatePostOperationIntegrity(input: {
  readonly people: readonly RawPerson[];
  readonly places: readonly Place[];
  readonly events: readonly RawEvent[];
  readonly kinship: readonly KinshipEdge[];
  readonly sources: readonly SourceRecord[];
  readonly media: readonly MediaItem[];
  readonly narratives: readonly Narrative[];
}): void {
  const peopleById = new Map(input.people.map((p) => [p.id, p]));
  const placeIds = new Set(input.places.map((p) => p.id));
  const sourceIds = new Set(input.sources.map((s) => s.id));
  const eventsById = new Map(input.events.map((e) => [e.id, e]));
  const mediaIds = new Set(input.media.map((m) => m.id));

  for (const place of input.places) {
    if (place.parent_id && !placeIds.has(place.parent_id)) {
      throw new CliValidationError(`Place '${place.id}' references missing parent_id '${place.parent_id}'.`);
    }
  }

  for (const ev of input.events) {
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

  for (const edge of input.kinship) {
    if (!peopleById.has(edge.from)) {
      throw new CliValidationError(`Kinship edge references missing 'from' person '${edge.from}'.`);
    }
    if (!peopleById.has(edge.to)) {
      throw new CliValidationError(`Kinship edge references missing 'to' person '${edge.to}'.`);
    }
  }

  for (const item of input.media) {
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

  const [firstDuplicateMedia] = findDuplicateNormalizedMediaFiles(input.media);
  if (firstDuplicateMedia !== undefined) {
    throw new CliValidationError(
      `Duplicate media file path '${firstDuplicateMedia.file}' shared by media IDs: ${firstDuplicateMedia.mediaIds.join(', ')}.`
    );
  }

  for (const nar of input.narratives) {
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

  const [firstCitationError] = validateNarrativeCitations(input.narratives, sourceIds, mediaIds);
  if (firstCitationError !== undefined) {
    throw new CliValidationError(firstCitationError);
  }
}

export interface AppliedOperationsPatch extends AppliedMultiEntityPatch {
  readonly operations: readonly PatchOperationSummary[];
}

export function applyAndValidatePatchOperations(input: {
  readonly loaded: LoadedLocalArchiveRepo;
  readonly operations: readonly PatchOperation[];
  readonly allowLiving: boolean;
}): AppliedOperationsPatch {
  const { loaded, operations, allowLiving } = input;
  const siteConfig = loaded.siteConfig;
  if (!siteConfig) {
    throw new CliValidationError(`Missing kinloom.config.yaml under ${loaded.repoDir}.`);
  }

  const people = structuredClone(loaded.people);
  const places = structuredClone(loaded.places);
  const events = structuredClone(loaded.events);
  const kinship = structuredClone(loaded.kinship);
  const sources = structuredClone(loaded.sources);
  const media = structuredClone(loaded.media);
  const narratives = structuredClone(loaded.narratives);

  const counts: Record<PatchEntityType, MutableEntityCounts> = {
    people: createZeroCounts(),
    places: createZeroCounts(),
    events: createZeroCounts(),
    kinship: createZeroCounts(),
    sources: createZeroCounts(),
    media: createZeroCounts(),
    narratives: createZeroCounts(),
  };

  let livingPeopleTouched = 0;
  const touchedEvents: RawEvent[] = [];
  const touchedMedia: MediaItem[] = [];
  const touchedNarratives: Narrative[] = [];

  const applyOne = (operation: PatchOperation, opLabel: string): PatchOperationSummary => {
    switch (operation.entity_type) {
      case 'people':
        return applyCollectionOperation({
          items: people,
          getKey: (p) => p.id,
          operation,
          opLabel,
          counts: counts.people,
          onBeforeDelete: (existing) => {
            if (isEffectiveLivingPerson(existing, siteConfig.privacy)) {
              if (!allowLiving) {
                throw new CliValidationError(
                  `PRIVACY REFUSAL: ${opLabel} ('${existing.id}') involves a living person. Pass --allow-living to permit privacy-compliant living-person updates.`
                );
              }
              livingPeopleTouched += 1;
            }
          },
          parseAndValidate: (merged, existing) => {
            const candidate = parseEntityWithSchema(
              RawPersonSchema,
              merged,
              `${opLabel} (person '${existing.id}')`
            );
            if (candidate.full_name.trim().length === 0) {
              throw new CliValidationError(`${opLabel} ('${candidate.id}') must have a non-empty full_name.`);
            }
            if (!SAFE_SLUG_RE.test(candidate.slug)) {
              throw new CliValidationError(
                `${opLabel} ('${candidate.id}') has invalid slug '${candidate.slug}'. Use lowercase ASCII letters, digits, hyphens, or underscores.`
              );
            }
            const slugOwner = people.find((p) => p.slug === candidate.slug && p.id !== candidate.id);
            if (slugOwner) {
              throw new CliValidationError(
                `Slug collision: ${opLabel} ('${candidate.id}') reuses slug '${candidate.slug}' already owned by '${slugOwner.id}'.`
              );
            }
            const existingIsLiving = isEffectiveLivingPerson(existing, siteConfig.privacy);
            const candidateIsLiving = isEffectiveLivingPerson(candidate, siteConfig.privacy);
            if (existingIsLiving || candidateIsLiving) {
              if (!allowLiving) {
                throw new CliValidationError(
                  `PRIVACY REFUSAL: ${opLabel} ('${candidate.id}') involves a living person. Pass --allow-living to permit privacy-compliant living-person updates.`
                );
              }
              if (candidateIsLiving) {
                assertLivingPersonPrivacyInvariants(candidate, opLabel);
                livingPeopleTouched += 1;
              }
            }
            return candidate;
          },
        });

      case 'places':
        return applyCollectionOperation({
          items: places,
          getKey: (p) => p.id,
          operation,
          opLabel,
          counts: counts.places,
          parseAndValidate: (merged, existing) => {
            const candidate = parseEntityWithSchema(
              PlaceSchema,
              merged,
              `${opLabel} (place '${existing.id}')`
            );
            assertNonZeroPlaceCoordinates(candidate, opLabel);
            return candidate;
          },
        });

      case 'events':
        return applyCollectionOperation({
          items: events,
          getKey: (e) => e.id,
          operation,
          opLabel,
          counts: counts.events,
          parseAndValidate: (merged, existing) => {
            const candidate = parseEntityWithSchema(
              RawEventSchema,
              merged,
              `${opLabel} (event '${existing.id}')`
            );
            touchedEvents.push(candidate);
            return candidate;
          },
        });

      case 'sources':
        return applyCollectionOperation({
          items: sources,
          getKey: (s) => s.id,
          operation,
          opLabel,
          counts: counts.sources,
          parseAndValidate: (merged, existing) =>
            parseEntityWithSchema(SourceRecordSchema, merged, `${opLabel} (source '${existing.id}')`),
        });

      case 'media':
        return applyCollectionOperation({
          items: media,
          getKey: (m) => m.id,
          operation,
          opLabel,
          counts: counts.media,
          parseAndValidate: (merged, existing) => {
            const candidate = parseEntityWithSchema(
              MediaItemSchema,
              merged,
              `${opLabel} (media '${existing.id}')`
            );
            touchedMedia.push(candidate);
            return candidate;
          },
        });

      case 'narratives':
        return applyCollectionOperation({
          items: narratives,
          getKey: (n) => n.id,
          operation,
          opLabel,
          counts: counts.narratives,
          parseAndValidate: (merged, existing) => {
            const candidate = parseEntityWithSchema(
              NarrativeSchema,
              merged,
              `${opLabel} (narrative '${existing.id}')`
            );
            touchedNarratives.push(candidate);
            return candidate;
          },
        });

      case 'kinship':
        return applyCollectionOperation({
          items: kinship,
          getKey: deriveKinshipEdgeId,
          notFoundHint: "Use '<from>:<relation>:<to>'.",
          operation,
          opLabel,
          counts: counts.kinship,
          parseAndValidate: (merged) =>
            parseEntityWithSchema(KinshipEdgeSchema, merged, `${opLabel} (kinship '${operation.id}')`),
        });
    }
  };

  const operationSummaries = operations.map((operation, i) => applyOne(operation, `operations[${i}]`));

  validatePostOperationIntegrity({
    people,
    places,
    events,
    kinship,
    sources,
    media,
    narratives,
  });

  const livingIds = new Set<string>();
  for (const person of people) {
    if (isEffectiveLivingPerson(person, siteConfig.privacy)) {
      livingIds.add(person.id);
    }
  }
  const eventsById = new Map(events.map((ev) => [ev.id, ev]));
  assertPatchedRelationsLivingPrivacy({
    allowLiving,
    livingIds,
    patchEvents: touchedEvents,
    patchMedia: touchedMedia,
    patchNarratives: touchedNarratives,
    allEventsById: eventsById,
  });

  const { privateResult, publicResult, livingLeaks } = compileAndAuditMergedArchive(
    {
      people,
      events,
      places,
      sources,
      kinship,
      media,
      narratives,
      ...(loaded.enrichments.length > 0 ? { enrichments: loaded.enrichments } : {}),
      siteConfig,
    },
    { skipBundleRevalidation: false }
  );

  const freezeCounts = (c: MutableEntityCounts): PatchEntityCounts => ({
    added: c.added,
    updated: c.updated,
    unchanged: c.unchanged,
    removed: c.removed,
  });

  return {
    people,
    places,
    events,
    kinship,
    sources,
    media,
    narratives,
    counts: {
      people: freezeCounts(counts.people),
      places: freezeCounts(counts.places),
      events: freezeCounts(counts.events),
      kinship: freezeCounts(counts.kinship),
      sources: freezeCounts(counts.sources),
      media: freezeCounts(counts.media),
      narratives: freezeCounts(counts.narratives),
    },
    livingPeopleTouched,
    validation: {
      privateCounts: privateResult.bundle.meta.counts,
      publicCounts: publicResult.bundle.meta.counts,
      privateReviewFlags: privateResult.reviewFlags.length,
      publicReviewFlags: publicResult.reviewFlags.length,
      livingLeaks,
    },
    operations: operationSummaries,
  };
}
