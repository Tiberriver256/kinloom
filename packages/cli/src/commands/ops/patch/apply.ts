import {
  extractNarrativeCitations,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  NarrativeSchema,
  type Place,
  type PrivacyConfig,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
  validateNarrativeCitations,
} from '@kinloom/core';
import { ZodError } from 'zod';
import { CliValidationError } from '../../../errors.js';
import type { LoadedLocalArchiveRepo } from '../../dataFiles.js';
import { compileAndAuditMergedArchive } from '../shared/bundlePrivacy.js';
import {
  mergeEventsPatch,
  mergeMediaPatch,
  mergePlacesPatch,
  mergeSourcesPatch,
} from '../shared/integrateEngine/entities.js';
import {
  mergedPrimarySourceFlag,
  mergeRecordExtensions,
  upsertById,
} from '../shared/integrateEngine/entityUpsert.js';
import { validateRetirementIntegrity } from '../shared/integrateEngine/integrity.js';
import { mergeKinshipPatch } from '../shared/integrateEngine/kinship.js';
import { formatZodIssues, upsertPeopleRecords } from '../shared/integrateEngine/personMerge.js';
import { dedupeStrings, isPlainObject } from '../shared/integrateEngine/primitives.js';
import type { UpsertCounts } from '../shared/integrateEngine/types.js';
import { validateArchiveReferentialIntegrity } from './integrity.js';
import {
  assertLivingPersonPrivacyInvariants,
  assertPatchedRelationsLivingPrivacy,
  isEffectiveLivingPerson,
} from './privacy.js';
import type {
  NormalizedMultiEntityPatch,
  PatchAllEntityCounts,
  PatchEntityCounts,
  PatchValidationSummary,
} from './types.js';

function wrapValidationCall<T>(label: string, fn: () => T): T {
  try {
    return fn();
  } catch (err: unknown) {
    if (err instanceof CliValidationError) {
      throw err;
    }
    if (err instanceof ZodError) {
      throw new CliValidationError(`Invalid ${label}: ${formatZodIssues(err)}`);
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new CliValidationError(detail);
  }
}

function toPatchCounts(counts: UpsertCounts, removed = 0): PatchEntityCounts {
  return {
    added: counts.added,
    updated: counts.updated,
    unchanged: counts.unchanged,
    removed,
  };
}

function mergePeopleForPatch(input: {
  readonly existingPeople: readonly RawPerson[];
  readonly incomingPeople: readonly unknown[];
  readonly privacyConfig: Partial<PrivacyConfig> | undefined;
  readonly allowLiving: boolean;
}): {
  readonly items: RawPerson[];
  readonly counts: PatchEntityCounts;
  readonly peopleById: Map<string, RawPerson>;
  readonly livingIds: Set<string>;
  readonly livingPeopleTouched: number;
} {
  const { existingPeople, incomingPeople, privacyConfig, allowLiving } = input;
  let livingPeopleTouched = 0;

  const upserted = upsertPeopleRecords({
    existingPeople,
    incomingPeople,
    mergeExtensions: mergeRecordExtensions,
    onValidateCandidate: (candidate, existing, label) => {
      const existingIsLiving = existing ? isEffectiveLivingPerson(existing, privacyConfig) : false;
      const candidateIsLiving = isEffectiveLivingPerson(candidate, privacyConfig);

      if (existingIsLiving || candidateIsLiving) {
        if (!allowLiving) {
          throw new CliValidationError(
            `PRIVACY REFUSAL: ${label} ('${candidate.id}') involves a living person. Pass --allow-living to permit privacy-compliant living-person updates.`
          );
        }
        if (candidateIsLiving) {
          assertLivingPersonPrivacyInvariants(candidate, label);
        }
      }
    },
    onMutatedPerson: (candidate) => {
      if (isEffectiveLivingPerson(candidate, privacyConfig)) {
        livingPeopleTouched += 1;
      }
    },
  });

  const peopleById = new Map<string, RawPerson>();
  const livingIds = new Set<string>();
  for (const person of upserted.items) {
    peopleById.set(person.id, person);
    if (isEffectiveLivingPerson(person, privacyConfig)) {
      livingIds.add(person.id);
    }
  }

  return {
    items: upserted.items,
    counts: toPatchCounts(upserted.counts, 0),
    peopleById,
    livingIds,
    livingPeopleTouched,
  };
}

function mergeNarrativesForPatch(input: {
  readonly existingNarratives: readonly Narrative[];
  readonly patchNarratives: readonly unknown[];
  readonly removeNarrativeIds: readonly string[];
  readonly sourceIds: ReadonlySet<string>;
  readonly mediaIds: ReadonlySet<string>;
}): {
  readonly items: Narrative[];
  readonly counts: PatchEntityCounts;
  readonly parsedIncoming: Narrative[];
} {
  const { existingNarratives, patchNarratives, removeNarrativeIds, sourceIds, mediaIds } = input;
  const normalizedRawNarratives = patchNarratives.map((rawNar) => {
    if (!isPlainObject(rawNar)) {
      return rawNar;
    }
    const copy: Record<string, unknown> = { ...rawNar };
    if (typeof copy['body_md'] === 'string') {
      const citationErrors = validateNarrativeCitations(
        [{ id: typeof copy['id'] === 'string' ? copy['id'] : 'unknown', body_md: copy['body_md'] }],
        sourceIds,
        mediaIds
      );
      if (citationErrors.length > 0) {
        throw new CliValidationError(citationErrors[0] ?? 'Invalid narrative citation.');
      }
      const extracted = extractNarrativeCitations(copy['body_md']);
      if (extracted.references.length > 0) {
        const citedSourceIds = extracted.references.map((ref) => ref.sourceId);
        copy['source_ids'] = dedupeStrings(
          Array.isArray(copy['source_ids'])
            ? copy['source_ids'].filter((id): id is string => typeof id === 'string')
            : [],
          citedSourceIds
        );
      }
    }
    return copy;
  });

  const merged = wrapValidationCall('patch.narratives', () =>
    upsertById(
      existingNarratives,
      normalizedRawNarratives,
      (n) => NarrativeSchema.parse(n),
      (prev, incoming) => {
        const next: Record<string, unknown> = { ...incoming };
        const hasPrimary = mergedPrimarySourceFlag(prev.has_primary_source, incoming.has_primary_source);
        if (hasPrimary !== undefined) {
          next['has_primary_source'] = hasPrimary;
        }
        if (incoming.updated_at === undefined && prev.updated_at !== undefined) {
          next['updated_at'] = prev.updated_at;
        }
        if (incoming.summary === undefined && prev.summary !== undefined) {
          next['summary'] = prev.summary;
        }
        const mergedExt = mergeRecordExtensions(prev.extensions, incoming.extensions);
        if (mergedExt !== undefined) {
          next['extensions'] = mergedExt;
        }
        return next;
      }
    )
  );

  const removeSet = new Set(removeNarrativeIds);
  if (removeSet.size === 0) {
    return {
      items: merged.items,
      counts: toPatchCounts(merged.counts, 0),
      parsedIncoming: merged.parsedIncoming,
    };
  }

  const incomingIds = new Set(merged.parsedIncoming.map((n) => n.id));
  for (const removeId of removeSet) {
    if (incomingIds.has(removeId)) {
      throw new CliValidationError(
        `Patch cannot both add/update and remove narrative '${removeId}' in the same patch.`
      );
    }
  }

  let removed = 0;
  const items = merged.items.filter((nar) => {
    if (removeSet.has(nar.id)) {
      removed += 1;
      return false;
    }
    return true;
  });

  return {
    items,
    counts: toPatchCounts(merged.counts, removed),
    parsedIncoming: merged.parsedIncoming,
  };
}

function validateMultiEntityReferentialIntegrity(input: {
  readonly patchEvents: readonly RawEvent[];
  readonly patchKinship: readonly KinshipEdge[];
  readonly patchMedia: readonly MediaItem[];
  readonly patchNarratives: readonly Narrative[];
  readonly peopleById: ReadonlyMap<string, RawPerson>;
  readonly placeIds: ReadonlySet<string>;
  readonly sourceIds: ReadonlySet<string>;
  readonly eventsById: ReadonlyMap<string, RawEvent>;
  readonly allMedia: readonly MediaItem[];
}): void {
  // Intentionally omits `places` parent_id and `validateCitations` checks to preserve
  // existing multi-entity patch scope (citations are validated during narrative merge).
  validateArchiveReferentialIntegrity({
    events: input.patchEvents,
    kinship: input.patchKinship,
    media: input.patchMedia,
    allMedia: input.allMedia,
    narratives: input.patchNarratives,
    peopleById: input.peopleById,
    placeIds: input.placeIds,
    sourceIds: input.sourceIds,
    eventsById: input.eventsById,
  });
}

export interface AppliedMultiEntityPatch {
  readonly people: RawPerson[];
  readonly places: Place[];
  readonly events: RawEvent[];
  readonly kinship: KinshipEdge[];
  readonly sources: SourceRecord[];
  readonly media: MediaItem[];
  readonly narratives: Narrative[];
  readonly counts: PatchAllEntityCounts;
  readonly livingPeopleTouched: number;
  readonly validation: PatchValidationSummary;
}

export function applyAndValidateMultiEntityPatch(input: {
  readonly loaded: LoadedLocalArchiveRepo;
  readonly patch: NormalizedMultiEntityPatch;
  readonly allowLiving: boolean;
}): AppliedMultiEntityPatch {
  const { loaded, patch, allowLiving } = input;
  const siteConfig = loaded.siteConfig;
  if (!siteConfig) {
    throw new CliValidationError(`Missing kinloom.config.yaml under ${loaded.repoDir}.`);
  }

  const peopleMerge = mergePeopleForPatch({
    existingPeople: loaded.people,
    incomingPeople: patch.people,
    privacyConfig: siteConfig.privacy,
    allowLiving,
  });

  const placesMerge = wrapValidationCall('patch.places', () => mergePlacesPatch(loaded.places, patch.places));
  const sourcesMerge = wrapValidationCall('patch.sources', () =>
    mergeSourcesPatch(loaded.sources, patch.sources, patch.remove_source_ids)
  );
  const eventsMerge = wrapValidationCall('patch.events', () =>
    mergeEventsPatch(loaded.events, patch.events, patch.remove_event_ids)
  );
  const mediaMerge = wrapValidationCall('patch.media', () =>
    mergeMediaPatch(loaded.media, patch.media, patch.remove_media_ids)
  );
  const kinshipMerge = wrapValidationCall('patch.kinship', () =>
    mergeKinshipPatch(loaded.kinship, patch.kinship, patch.remove_kinship)
  );

  const placeIds = new Set(placesMerge.items.map((p) => p.id));
  const sourceIds = new Set(sourcesMerge.items.map((s) => s.id));
  const mediaIds = new Set(mediaMerge.items.map((m) => m.id));
  const eventsById = new Map(eventsMerge.items.map((ev) => [ev.id, ev]));

  const narrativesMerge = mergeNarrativesForPatch({
    existingNarratives: loaded.narratives,
    patchNarratives: patch.narratives,
    removeNarrativeIds: patch.remove_narrative_ids,
    sourceIds,
    mediaIds,
  });

  const patchMediaItems = mediaMerge.items.filter((m) =>
    patch.media.some((raw) => isPlainObject(raw) && raw['id'] === m.id)
  );

  validateMultiEntityReferentialIntegrity({
    patchEvents: eventsMerge.cleanedPatchEvents,
    patchKinship: kinshipMerge.parsedPatchKinship,
    patchMedia: patchMediaItems,
    patchNarratives: narrativesMerge.parsedIncoming,
    peopleById: peopleMerge.peopleById,
    placeIds,
    sourceIds,
    eventsById,
    allMedia: mediaMerge.items,
  });

  assertPatchedRelationsLivingPrivacy({
    allowLiving,
    livingIds: peopleMerge.livingIds,
    patchEvents: eventsMerge.cleanedPatchEvents,
    patchMedia: patchMediaItems,
    patchNarratives: narrativesMerge.parsedIncoming,
    allEventsById: eventsById,
  });

  wrapValidationCall('retirement integrity', () => {
    validateRetirementIntegrity({
      topLevelRemoveEventIds: eventsMerge.topLevelRemoveEventIds,
      topLevelRemoveMediaIds: mediaMerge.topLevelRemoveMediaIds,
      topLevelRemoveSourceIds: sourcesMerge.topLevelRemoveSourceIds,
      mergedPeople: peopleMerge.items,
      finalEvents: eventsMerge.items,
      finalMedia: mediaMerge.items,
      finalNarratives: narrativesMerge.items,
      sourceIds,
      mediaIds,
    });
  });

  const { privateResult, publicResult, livingLeaks } = compileAndAuditMergedArchive(
    {
      people: peopleMerge.items,
      events: eventsMerge.items,
      places: placesMerge.items,
      sources: sourcesMerge.items,
      kinship: kinshipMerge.items,
      media: mediaMerge.items,
      narratives: narrativesMerge.items,
      ...(loaded.enrichments.length > 0 ? { enrichments: loaded.enrichments } : {}),
      siteConfig,
    },
    { skipBundleRevalidation: false }
  );

  return {
    people: peopleMerge.items,
    places: placesMerge.items,
    events: eventsMerge.items,
    kinship: kinshipMerge.items,
    sources: sourcesMerge.items,
    media: mediaMerge.items,
    narratives: narrativesMerge.items,
    counts: {
      people: peopleMerge.counts,
      places: toPatchCounts(placesMerge.counts),
      events: toPatchCounts(eventsMerge.counts, eventsMerge.removedEventIds.length),
      kinship: toPatchCounts(kinshipMerge.counts, kinshipMerge.removed.length),
      sources: toPatchCounts(sourcesMerge.counts, sourcesMerge.removedSourceIds.length),
      media: toPatchCounts(mediaMerge.counts, mediaMerge.removedMediaIds.length),
      narratives: narrativesMerge.counts,
    },
    livingPeopleTouched: peopleMerge.livingPeopleTouched,
    validation: {
      privateCounts: privateResult.bundle.meta.counts,
      publicCounts: publicResult.bundle.meta.counts,
      privateReviewFlags: privateResult.reviewFlags.length,
      publicReviewFlags: publicResult.reviewFlags.length,
      livingLeaks,
    },
  };
}
