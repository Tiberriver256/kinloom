import {
  computeEntityDiff,
  deriveKinshipEdgeId,
  type EntityPatch,
  type EntityPayload,
  type EntityType,
  filterMediaForPrivacy,
  findDuplicateEntityIds,
  formatDuplicateEntityIdError,
  getCurrentReferenceYear,
  parseEntityPayload,
  type RawEvent,
  type RawPerson,
  resolveEffectiveLiving,
  sanitizeEventForWrite,
  sanitizePersonForWrite,
} from '@kinloom/core';
import { CliValidationError } from '../../../errors.js';
import { loadLocalArchiveRepo } from '../../dataFiles.js';
import { mergeEntity3Way, normalizedEntitiesEqual, normalizeSyncEntityForMerge } from './merge.js';
import {
  type LocalArchiveFiles,
  type RemoteEntityEntry,
  type RemoteSnapshotResponse,
  type SanitizedLocalEntry,
  SYNC_DEPENDENCY_ORDER,
  type SyncChangedSample,
  type SyncDeleteTarget,
  type SyncLocalPullUpdate,
  type SyncMergeConflict,
  type SyncPlan,
  type SyncTypeCounts,
} from './types.js';

const ENTITY_TYPE_ALIASES: Readonly<Record<string, EntityType>> = {
  place: 'place',
  places: 'place',
  source: 'source',
  sources: 'source',
  person: 'person',
  people: 'person',
  event: 'event',
  events: 'event',
  kinship: 'kinship_edge',
  kinship_edge: 'kinship_edge',
  kinship_edges: 'kinship_edge',
  media: 'media',
  narrative: 'narrative',
  narratives: 'narrative',
};

export function normalizeSyncEntityType(raw: string): EntityType {
  const key = raw.trim().toLowerCase();
  const mapped = ENTITY_TYPE_ALIASES[key];
  if (!mapped) {
    throw new CliValidationError(
      `Unknown entity type '${raw}'. Valid types: ${SYNC_DEPENDENCY_ORDER.join(', ')}.`
    );
  }
  return mapped;
}

export function parseEntityTypeList(csv: string): EntityType[] {
  const requested = new Set(
    csv
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map(normalizeSyncEntityType)
  );
  if (requested.size === 0) {
    throw new CliValidationError('Option `--types` must include at least one entity type.');
  }
  return SYNC_DEPENDENCY_ORDER.filter((t) => requested.has(t));
}

export function parseDeleteTargets(csv: string): SyncDeleteTarget[] {
  const targets: SyncDeleteTarget[] = [];
  for (const token of csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const sep = token.indexOf(':');
    if (sep <= 0 || sep === token.length - 1) {
      throw new CliValidationError(
        `Invalid \`--delete\` entry '${token}'. Expected <entity_type>:<entity_id>.`
      );
    }
    const entityType = normalizeSyncEntityType(token.slice(0, sep));
    const entityId = token.slice(sep + 1).trim();
    targets.push({ entity_type: entityType, entity_id: entityId });
  }
  return targets;
}

export async function loadLocalArchive(repoDir: string): Promise<LocalArchiveFiles> {
  const loaded = await loadLocalArchiveRepo(repoDir, { requireConfig: true });
  if (!loaded.siteConfig) {
    throw new CliValidationError(`Missing kinloom.config.yaml at ${loaded.configPath}.`);
  }
  return {
    siteConfig: loaded.siteConfig,
    places: loaded.places,
    sources: loaded.sources,
    people: loaded.people,
    events: loaded.events,
    kinship: loaded.kinship,
    media: loaded.media,
    narratives: loaded.narratives,
  };
}

function normalizeForDiff(entityType: EntityType, data: EntityPayload): EntityPayload {
  if (entityType === 'kinship_edge') {
    return data;
  }
  return {
    ...data,
    has_primary_source: data['has_primary_source'] ?? true,
  };
}

export function buildSanitizedLocalEntries(local: LocalArchiveFiles): {
  byType: Record<EntityType, SanitizedLocalEntry[]>;
  livingIds: Set<string>;
  filteredOutMediaCount: number;
} {
  const duplicateIds = findDuplicateEntityIds(local);
  if (duplicateIds.length > 0) {
    const details = duplicateIds.map(formatDuplicateEntityIdError).join(' ');
    throw new CliValidationError(
      `Duplicate entity IDs found in local archive YAML files: ${details} Deduplicate the conflicting entries and run 'kinloom verify' before syncing.`
    );
  }
  const privacy = local.siteConfig.privacy;
  const referenceYear = privacy.referenceYear ?? getCurrentReferenceYear();
  const livingIds = new Set<string>();

  const sanitizedPeople: SanitizedLocalEntry[] = local.people.map((person) => {
    const isLiving = resolveEffectiveLiving(person, privacy, referenceYear);
    if (isLiving) {
      livingIds.add(person.id);
    }
    const sanitized = sanitizePersonForWrite(person, privacy, referenceYear);
    return {
      entity_type: 'person',
      entity_id: sanitized.id,
      data: parseEntityPayload('person', sanitized),
      has_primary_source: sanitized.has_primary_source ?? true,
      isLiving,
    };
  });

  const sanitizedEvents: SanitizedLocalEntry[] = local.events.map((event) => {
    const sanitized = sanitizeEventForWrite(event, livingIds, privacy);
    return {
      entity_type: 'event',
      entity_id: sanitized.id,
      data: parseEntityPayload('event', sanitized),
      has_primary_source: sanitized.has_primary_source ?? true,
      isLiving: false,
    };
  });

  const peopleById = new Map<string, RawPerson>(
    sanitizedPeople.map((p) => [p.entity_id, parseEntityPayload('person', p.data)])
  );
  const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>(
    sanitizedEvents.map((e) => {
      const parsed = parseEntityPayload('event', e.data);
      return [e.entity_id, { id: e.entity_id, participants: parsed.participants }];
    })
  );

  const allowedMedia = filterMediaForPrivacy(local.media, peopleById, eventsById, {
    stripLivingPortraits: privacy.stripLivingPortraits,
  });

  const byType: Record<EntityType, SanitizedLocalEntry[]> = {
    place: local.places.map((item) => ({
      entity_type: 'place',
      entity_id: item.id,
      data: parseEntityPayload('place', item),
      has_primary_source: item.has_primary_source ?? true,
      isLiving: false,
    })),
    source: local.sources.map((item) => ({
      entity_type: 'source',
      entity_id: item.id,
      data: parseEntityPayload('source', item),
      has_primary_source: item.has_primary_source ?? true,
      isLiving: false,
    })),
    person: sanitizedPeople,
    event: sanitizedEvents,
    kinship_edge: local.kinship.map((edge) => ({
      entity_type: 'kinship_edge',
      entity_id: deriveKinshipEdgeId(edge),
      data: parseEntityPayload('kinship_edge', edge),
      has_primary_source: true,
      isLiving: false,
    })),
    media: allowedMedia.map((item) => ({
      entity_type: 'media',
      entity_id: item.id,
      data: parseEntityPayload('media', item),
      has_primary_source: item.has_primary_source ?? true,
      isLiving: false,
    })),
    narrative: local.narratives.map((item) => ({
      entity_type: 'narrative',
      entity_id: item.id,
      data: parseEntityPayload('narrative', item),
      has_primary_source: item.has_primary_source ?? true,
      isLiving: false,
    })),
  };

  return {
    byType,
    livingIds,
    filteredOutMediaCount: local.media.length - allowedMedia.length,
  };
}

export function indexRemoteSnapshot(
  snapshot: RemoteSnapshotResponse
): Record<EntityType, Map<string, RemoteEntityEntry>> {
  const byType: Record<EntityType, Map<string, RemoteEntityEntry>> = {
    place: new Map(),
    source: new Map(),
    person: new Map(),
    event: new Map(),
    kinship_edge: new Map(),
    media: new Map(),
    narrative: new Map(),
  };

  for (const row of snapshot.entities) {
    if (row.deleted_at !== null && row.deleted_at !== undefined) {
      continue;
    }
    const rawData: EntityPayload =
      row.data['has_primary_source'] === undefined && row.has_primary_source === false
        ? { ...row.data, has_primary_source: false }
        : row.data;
    const normalized = parseEntityPayload(row.entity_type, rawData);
    byType[row.entity_type].set(row.entity_id, {
      revisionId: Number(row.current_revision_id),
      data: normalized,
      has_primary_source: row.has_primary_source !== false,
    });
  }

  for (const row of snapshot.kinship) {
    if (row.deleted_at !== null && row.deleted_at !== undefined) {
      continue;
    }
    const normalized = parseEntityPayload('kinship_edge', row.edge);
    byType.kinship_edge.set(row.edge_id, {
      revisionId: Number(row.current_revision_id),
      data: normalized,
      has_primary_source: true,
    });
  }

  return byType;
}

const SYNC_DELETE_ORDER: readonly EntityType[] = [...SYNC_DEPENDENCY_ORDER].toReversed();

function computeThreeWaySyncPlan(params: {
  selectedTypes: readonly EntityType[];
  baseByType: Readonly<Record<EntityType, ReadonlyMap<string, EntityPayload>>>;
  localByType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  remoteByType: Readonly<Record<EntityType, ReadonlyMap<string, RemoteEntityEntry>>>;
  includeLiving: boolean;
  allowDeletes: boolean;
  explicitDeletes: readonly SyncDeleteTarget[];
}): SyncPlan {
  const upsertPatches: EntityPatch[] = [];
  const deletePatchesByType = new Map<EntityType, EntityPatch[]>(SYNC_DEPENDENCY_ORDER.map((t) => [t, []]));
  const countsByType: Partial<Record<EntityType, SyncTypeCounts>> = {};
  const changedSamples: SyncChangedSample[] = [];
  const localUpdatesToPull: SyncLocalPullUpdate[] = [];
  const conflicts: SyncMergeConflict[] = [];
  const plannedDeleteKeys = new Set<string>();
  const explicitDeleteKeys = new Set<string>(
    params.explicitDeletes.map((target) => `${target.entity_type}:${target.entity_id}`)
  );
  let skippedDeletes = 0;
  const skippedDeletesByType: Partial<Record<EntityType, number>> = {};
  let autoMergedEntities = 0;
  let skippedPeerChanges = 0;

  // Track projected remote place/source IDs and only mutated event payloads so cross-worker
  // dangling references are caught pre-submit without cloning untouched entities.
  const projectedPlaceIds = new Set<string>(params.remoteByType.place.keys());
  const projectedSourceIds = new Set<string>(params.remoteByType.source.keys());
  const projectedEventOverrides = new Map<string, EntityPayload | null>();

  const recordProjectedUpsert = (entityType: EntityType, id: string, data: EntityPayload): void => {
    if (entityType === 'place') {
      projectedPlaceIds.add(id);
    } else if (entityType === 'source') {
      projectedSourceIds.add(id);
    } else if (entityType === 'event') {
      projectedEventOverrides.set(id, data);
    }
  };

  const recordProjectedDelete = (entityType: EntityType, id: string): void => {
    if (entityType === 'place') {
      projectedPlaceIds.delete(id);
    } else if (entityType === 'source') {
      projectedSourceIds.delete(id);
    } else if (entityType === 'event') {
      projectedEventOverrides.set(id, null);
    }
  };

  for (const entityType of params.selectedTypes) {
    const baseMap = params.baseByType[entityType] ?? new Map<string, EntityPayload>();
    const localEntries = params.localByType[entityType] ?? [];
    const localById = new Map<string, SanitizedLocalEntry>(
      localEntries.map((entry) => [entry.entity_id, entry])
    );
    const remoteMap = params.remoteByType[entityType] ?? new Map<string, RemoteEntityEntry>();

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let deleted = 0;
    let skippedLiving = 0;
    let skippedDeleteCount = 0;

    const allIds = new Set<string>([...baseMap.keys(), ...localById.keys(), ...remoteMap.keys()]);
    const sortedIds = [...allIds].toSorted((a, b) => a.localeCompare(b));

    for (const id of sortedIds) {
      const localEntry = localById.get(id);
      const remoteEntry = remoteMap.get(id);
      const baseRaw = baseMap.get(id);

      // Privacy gate: living people are never pushed when includeLiving is false
      if (entityType === 'person' && !params.includeLiving) {
        const remoteIsLiving = remoteEntry?.data['is_living'] === true;
        if (localEntry?.isLiving || remoteIsLiving) {
          skippedLiving += 1;
          if (remoteIsLiving && localEntry && !localEntry.isLiving) {
            localUpdatesToPull.push({
              entity_type: 'person',
              entity_id: id,
              action: 'upsert',
              data: { ...localEntry.data, is_living: true },
            });
          }
          continue;
        }
      }

      if (
        localEntry &&
        remoteEntry &&
        normalizedEntitiesEqual(entityType, localEntry.data, remoteEntry.data)
      ) {
        unchanged += 1;
        continue;
      }
      if (!localEntry && !remoteEntry) {
        continue;
      }

      const key = `${entityType}:${id}`;

      // Absent in base: pure local create, pure peer create, or concurrent same-ID create
      if (!baseRaw) {
        if (localEntry && !remoteEntry) {
          upsertPatches.push({
            action: 'create',
            entity_type: entityType,
            entity_id: id,
            data: localEntry.data,
            has_primary_source: localEntry.has_primary_source,
          });
          recordProjectedUpsert(entityType, id, localEntry.data);
          created += 1;
          if (changedSamples.length < 25) {
            changedSamples.push({ action: 'create', entity_type: entityType, entity_id: id });
          }
        } else if (!localEntry && remoteEntry) {
          if (explicitDeleteKeys.has(key)) {
            plannedDeleteKeys.add(key);
            deletePatchesByType.get(entityType)?.push({
              action: 'delete',
              entity_type: entityType,
              entity_id: id,
              ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
            });
            recordProjectedDelete(entityType, id);
            deleted += 1;
            if (changedSamples.length < 25) {
              changedSamples.push({ action: 'delete', entity_type: entityType, entity_id: id });
            }
          } else {
            // Peer created this entity remotely -> NEVER delete even if allowDeletes is true!
            localUpdatesToPull.push({
              entity_type: entityType,
              entity_id: id,
              action: 'upsert',
              data: remoteEntry.data,
            });
            skippedPeerChanges += 1;
          }
        } else if (localEntry && remoteEntry) {
          const merged = mergeEntity3Way(entityType, null, localEntry.data, remoteEntry.data);
          if (merged.conflicts.length > 0) {
            conflicts.push({
              entity_type: entityType,
              entity_id: id,
              reason: 'concurrent_create_same_id',
              fields: merged.conflicts,
            });
          } else {
            autoMergedEntities += 1;
            if (merged.changedVsRemote) {
              upsertPatches.push({
                action: 'update',
                entity_type: entityType,
                entity_id: id,
                ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
                data: merged.merged,
                merge: false,
                has_primary_source: localEntry.has_primary_source,
              });
              recordProjectedUpsert(entityType, id, merged.merged);
              updated += 1;
              if (changedSamples.length < 25) {
                const rNorm = normalizeSyncEntityForMerge(entityType, remoteEntry.data);
                const diff = computeEntityDiff(rNorm, merged.merged);
                changedSamples.push({
                  action: 'update',
                  entity_type: entityType,
                  entity_id: id,
                  changedFields: diff.fields.slice(0, 6).map((f) => f.path),
                });
              }
            } else {
              unchanged += 1;
            }
            if (merged.changedVsLocal) {
              localUpdatesToPull.push({
                entity_type: entityType,
                entity_id: id,
                action: 'upsert',
                data: merged.merged,
              });
            }
          }
        }
        continue;
      }

      // Existed in base, deleted locally
      if (!localEntry && remoteEntry) {
        const remoteUnchanged = normalizedEntitiesEqual(entityType, baseRaw, remoteEntry.data);
        const wantDelete = params.allowDeletes || explicitDeleteKeys.has(key);
        if (!wantDelete) {
          skippedDeleteCount += 1;
          localUpdatesToPull.push({
            entity_type: entityType,
            entity_id: id,
            action: 'upsert',
            data: remoteEntry.data,
          });
          skippedPeerChanges += 1;
        } else if (remoteUnchanged) {
          plannedDeleteKeys.add(key);
          deletePatchesByType.get(entityType)?.push({
            action: 'delete',
            entity_type: entityType,
            entity_id: id,
            ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
          });
          recordProjectedDelete(entityType, id);
          deleted += 1;
          if (changedSamples.length < 25) {
            changedSamples.push({ action: 'delete', entity_type: entityType, entity_id: id });
          }
        } else {
          conflicts.push({
            entity_type: entityType,
            entity_id: id,
            reason: 'delete_vs_remote_update',
            fields: [
              {
                path: entityType,
                base: normalizeSyncEntityForMerge(entityType, baseRaw),
                local: null,
                remote: normalizeSyncEntityForMerge(entityType, remoteEntry.data),
              },
            ],
          });
        }
        continue;
      }

      // Existed in base, deleted remotely
      if (localEntry && !remoteEntry) {
        if (entityType === 'person' && localEntry.isLiving && params.includeLiving) {
          // Living people may have been skipped on earlier syncs; push as create instead of deleting locally.
          upsertPatches.push({
            action: 'create',
            entity_type: entityType,
            entity_id: id,
            data: localEntry.data,
            has_primary_source: localEntry.has_primary_source,
          });
          recordProjectedUpsert(entityType, id, localEntry.data);
          created += 1;
          if (changedSamples.length < 25) {
            changedSamples.push({ action: 'create', entity_type: entityType, entity_id: id });
          }
          continue;
        }
        if (normalizedEntitiesEqual(entityType, baseRaw, localEntry.data)) {
          localUpdatesToPull.push({
            entity_type: entityType,
            entity_id: id,
            action: 'delete',
          });
          skippedPeerChanges += 1;
        } else {
          conflicts.push({
            entity_type: entityType,
            entity_id: id,
            reason: 'local_update_vs_remote_delete',
            fields: [
              {
                path: entityType,
                base: normalizeSyncEntityForMerge(entityType, baseRaw),
                local: normalizeSyncEntityForMerge(entityType, localEntry.data),
                remote: null,
              },
            ],
          });
        }
        continue;
      }

      // Exists in base, local, and remote (and local !== remote)
      if (localEntry && remoteEntry) {
        const localChanged = !normalizedEntitiesEqual(entityType, baseRaw, localEntry.data);
        const remoteChanged = !normalizedEntitiesEqual(entityType, baseRaw, remoteEntry.data);
        if (!localChanged && remoteChanged) {
          // Peer-only remote update -> NEVER revert! Pull into local.
          localUpdatesToPull.push({
            entity_type: entityType,
            entity_id: id,
            action: 'upsert',
            data: remoteEntry.data,
          });
          skippedPeerChanges += 1;
          unchanged += 1;
        } else if (localChanged && !remoteChanged) {
          upsertPatches.push({
            action: 'update',
            entity_type: entityType,
            entity_id: id,
            ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
            data: localEntry.data,
            merge: false,
            has_primary_source: localEntry.has_primary_source,
          });
          recordProjectedUpsert(entityType, id, localEntry.data);
          updated += 1;
          if (changedSamples.length < 25) {
            const diff = computeEntityDiff(
              normalizeSyncEntityForMerge(entityType, remoteEntry.data),
              normalizeSyncEntityForMerge(entityType, localEntry.data)
            );
            changedSamples.push({
              action: 'update',
              entity_type: entityType,
              entity_id: id,
              changedFields: diff.fields.slice(0, 6).map((f) => f.path),
            });
          }
        } else {
          // Both changed -> 3-way field & set-union merge
          const merged = mergeEntity3Way(entityType, baseRaw, localEntry.data, remoteEntry.data);
          if (merged.conflicts.length > 0) {
            conflicts.push({
              entity_type: entityType,
              entity_id: id,
              reason: 'concurrent_field_conflict',
              fields: merged.conflicts,
            });
          } else {
            autoMergedEntities += 1;
            if (merged.changedVsRemote) {
              upsertPatches.push({
                action: 'update',
                entity_type: entityType,
                entity_id: id,
                ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
                data: merged.merged,
                merge: false,
                has_primary_source: localEntry.has_primary_source,
              });
              recordProjectedUpsert(entityType, id, merged.merged);
              updated += 1;
              if (changedSamples.length < 25) {
                const diff = computeEntityDiff(
                  normalizeSyncEntityForMerge(entityType, remoteEntry.data),
                  merged.merged
                );
                changedSamples.push({
                  action: 'update',
                  entity_type: entityType,
                  entity_id: id,
                  changedFields: diff.fields.slice(0, 6).map((f) => f.path),
                });
              }
            } else {
              unchanged += 1;
            }
            if (merged.changedVsLocal) {
              localUpdatesToPull.push({
                entity_type: entityType,
                entity_id: id,
                action: 'upsert',
                data: merged.merged,
              });
            }
          }
        }
      }
    }

    if (skippedDeleteCount > 0) {
      skippedDeletes += skippedDeleteCount;
      skippedDeletesByType[entityType] = skippedDeleteCount;
    }

    countsByType[entityType] = {
      local: localEntries.length,
      remote: remoteMap.size,
      create: created,
      update: updated,
      delete: deleted,
      unchanged,
      skippedLiving,
    };
  }

  // Handle explicitDeletes targeting types outside selectedTypes if any remain
  for (const target of params.explicitDeletes) {
    const key = `${target.entity_type}:${target.entity_id}`;
    if (plannedDeleteKeys.has(key)) continue;
    const remoteMap = params.remoteByType[target.entity_type];
    const remote = remoteMap.get(target.entity_id);
    if (!remote) continue;
    plannedDeleteKeys.add(key);
    deletePatchesByType.get(target.entity_type)?.push({
      action: 'delete',
      entity_type: target.entity_type,
      entity_id: target.entity_id,
      ...(remote.revisionId > 0 ? { parent_revision_id: remote.revisionId } : {}),
    });
    recordProjectedDelete(target.entity_type, target.entity_id);
    const existingCounts = countsByType[target.entity_type];
    if (existingCounts) {
      existingCounts.delete += 1;
    } else {
      countsByType[target.entity_type] = {
        local: params.localByType[target.entity_type].length,
        remote: remoteMap.size,
        create: 0,
        update: 0,
        delete: 1,
        unchanged: 0,
        skippedLiving: 0,
      };
    }
    if (changedSamples.length < 25) {
      changedSamples.push({ action: 'delete', entity_type: target.entity_type, entity_id: target.entity_id });
    }
  }

  // Referential integrity preflight: catch cross-worker dangling references before submitting!
  for (const patch of upsertPatches) {
    if (patch.action !== 'create' && patch.action !== 'update') continue;
    if (patch.entity_type === 'event') {
      const placeId = patch.data['place_id'];
      if (typeof placeId === 'string' && placeId.length > 0 && !projectedPlaceIds.has(placeId)) {
        conflicts.push({
          entity_type: 'event',
          entity_id: patch.entity_id,
          reason: 'dangling_reference_after_merge',
          fields: [{ path: 'event.place_id', base: null, local: placeId, remote: null }],
        });
      }
      const sources = patch.data['sources'];
      if (Array.isArray(sources)) {
        for (const ref of sources) {
          const sid =
            typeof ref === 'object' && ref !== null && 'source_id' in ref
              ? (ref as { source_id?: unknown }).source_id
              : undefined;
          if (typeof sid === 'string' && !projectedSourceIds.has(sid)) {
            conflicts.push({
              entity_type: 'event',
              entity_id: patch.entity_id,
              reason: 'dangling_reference_after_merge',
              fields: [{ path: 'event.sources', base: null, local: sid, remote: null }],
            });
          }
        }
      }
    }
  }

  const deletedPlaces = deletePatchesByType.get('place') ?? [];
  const deletedSources = deletePatchesByType.get('source') ?? [];
  if (deletedPlaces.length > 0 || deletedSources.length > 0) {
    const projectedEvents = new Map<string, EntityPayload>();
    for (const [eventId, entry] of params.remoteByType.event.entries()) {
      projectedEvents.set(eventId, entry.data);
    }
    for (const [eventId, override] of projectedEventOverrides.entries()) {
      if (override === null) {
        projectedEvents.delete(eventId);
      } else {
        projectedEvents.set(eventId, override);
      }
    }

    for (const delPlace of deletedPlaces) {
      for (const [eventId, eventData] of projectedEvents.entries()) {
        if (eventData['place_id'] === delPlace.entity_id) {
          conflicts.push({
            entity_type: 'place',
            entity_id: delPlace.entity_id,
            reason: 'delete_referenced_by_remote',
            fields: [
              { path: `event/${eventId}.place_id`, base: null, local: null, remote: delPlace.entity_id },
            ],
          });
        }
      }
    }

    for (const delSource of deletedSources) {
      for (const [eventId, eventData] of projectedEvents.entries()) {
        const sources = eventData['sources'];
        if (
          Array.isArray(sources) &&
          sources.some(
            (ref) =>
              typeof ref === 'object' &&
              ref !== null &&
              'source_id' in ref &&
              (ref as { source_id?: unknown }).source_id === delSource.entity_id
          )
        ) {
          conflicts.push({
            entity_type: 'source',
            entity_id: delSource.entity_id,
            reason: 'delete_referenced_by_remote',
            fields: [
              { path: `event/${eventId}.sources`, base: null, local: null, remote: delSource.entity_id },
            ],
          });
        }
      }
    }
  }

  const orderedDeletes: EntityPatch[] = [];
  for (const entityType of SYNC_DELETE_ORDER) {
    orderedDeletes.push(...(deletePatchesByType.get(entityType) ?? []));
  }

  return {
    patches: [...upsertPatches, ...orderedDeletes],
    countsByType,
    changedSamples,
    skippedDeletes,
    skippedDeletesByType,
    localUpdatesToPull,
    conflicts,
    autoMergedEntities,
    skippedPeerChanges,
  };
}

export function computeSyncPlan(params: {
  selectedTypes: readonly EntityType[];
  localByType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  remoteByType: Readonly<Record<EntityType, ReadonlyMap<string, RemoteEntityEntry>>>;
  baseByType?: Readonly<Record<EntityType, ReadonlyMap<string, EntityPayload>>> | null | undefined;
  includeLiving: boolean;
  allowDeletes: boolean;
  explicitDeletes: readonly SyncDeleteTarget[];
}): SyncPlan {
  if (params.baseByType) {
    return computeThreeWaySyncPlan({
      selectedTypes: params.selectedTypes,
      baseByType: params.baseByType,
      localByType: params.localByType,
      remoteByType: params.remoteByType,
      includeLiving: params.includeLiving,
      allowDeletes: params.allowDeletes,
      explicitDeletes: params.explicitDeletes,
    });
  }

  const patches: EntityPatch[] = [];
  const countsByType: Partial<Record<EntityType, SyncTypeCounts>> = {};
  const changedSamples: SyncChangedSample[] = [];
  const plannedDeleteKeys = new Set<string>();
  const explicitDeleteKeys = new Set<string>(
    params.explicitDeletes.map((target) => `${target.entity_type}:${target.entity_id}`)
  );
  let skippedDeletes = 0;
  const skippedDeletesByType: Partial<Record<EntityType, number>> = {};

  for (const entityType of params.selectedTypes) {
    const localEntries = params.localByType[entityType] ?? [];
    const remoteMap = params.remoteByType[entityType] ?? new Map<string, RemoteEntityEntry>();
    const localIds = new Set<string>();

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let deleted = 0;
    let skippedLiving = 0;

    for (const entry of localEntries) {
      localIds.add(entry.entity_id);
      if (entityType === 'person' && entry.isLiving && !params.includeLiving) {
        skippedLiving += 1;
        continue;
      }

      const remote = remoteMap.get(entry.entity_id);
      if (!remote) {
        patches.push({
          action: 'create',
          entity_type: entityType,
          entity_id: entry.entity_id,
          data: entry.data,
          has_primary_source: entry.has_primary_source,
        });
        created += 1;
        if (changedSamples.length < 25) {
          changedSamples.push({
            action: 'create',
            entity_type: entityType,
            entity_id: entry.entity_id,
          });
        }
        continue;
      }

      const diff = computeEntityDiff(
        normalizeForDiff(entityType, remote.data),
        normalizeForDiff(entityType, entry.data)
      );
      if (!diff.hasChanges) {
        unchanged += 1;
        continue;
      }

      patches.push({
        action: 'update',
        entity_type: entityType,
        entity_id: entry.entity_id,
        ...(remote.revisionId > 0 ? { parent_revision_id: remote.revisionId } : {}),
        data: entry.data,
        merge: false,
        has_primary_source: entry.has_primary_source,
      });
      updated += 1;
      if (changedSamples.length < 25) {
        changedSamples.push({
          action: 'update',
          entity_type: entityType,
          entity_id: entry.entity_id,
          changedFields: diff.fields.slice(0, 6).map((f) => f.path),
        });
      }
    }

    if (params.allowDeletes) {
      for (const [remoteId, remote] of remoteMap.entries()) {
        if (localIds.has(remoteId)) {
          continue;
        }
        const key = `${entityType}:${remoteId}`;
        plannedDeleteKeys.add(key);
        patches.push({
          action: 'delete',
          entity_type: entityType,
          entity_id: remoteId,
          ...(remote.revisionId > 0 ? { parent_revision_id: remote.revisionId } : {}),
        });
        deleted += 1;
        if (changedSamples.length < 25) {
          changedSamples.push({
            action: 'delete',
            entity_type: entityType,
            entity_id: remoteId,
          });
        }
      }
    } else {
      let skippedDeleteCount = 0;
      for (const remoteId of remoteMap.keys()) {
        if (localIds.has(remoteId)) {
          continue;
        }
        if (explicitDeleteKeys.has(`${entityType}:${remoteId}`)) {
          continue;
        }
        skippedDeleteCount += 1;
      }
      if (skippedDeleteCount > 0) {
        skippedDeletes += skippedDeleteCount;
        skippedDeletesByType[entityType] = skippedDeleteCount;
      }
    }

    countsByType[entityType] = {
      local: localEntries.length,
      remote: remoteMap.size,
      create: created,
      update: updated,
      delete: deleted,
      unchanged,
      skippedLiving,
    };
  }

  for (const target of params.explicitDeletes) {
    const key = `${target.entity_type}:${target.entity_id}`;
    if (plannedDeleteKeys.has(key)) {
      continue;
    }
    const remoteMap = params.remoteByType[target.entity_type];
    const remote = remoteMap.get(target.entity_id);
    if (!remote) {
      continue;
    }
    plannedDeleteKeys.add(key);
    patches.push({
      action: 'delete',
      entity_type: target.entity_type,
      entity_id: target.entity_id,
      ...(remote.revisionId > 0 ? { parent_revision_id: remote.revisionId } : {}),
    });
    const existingCounts = countsByType[target.entity_type];
    if (existingCounts) {
      existingCounts.delete += 1;
    } else {
      countsByType[target.entity_type] = {
        local: params.localByType[target.entity_type].length,
        remote: remoteMap.size,
        create: 0,
        update: 0,
        delete: 1,
        unchanged: 0,
        skippedLiving: 0,
      };
    }
    if (changedSamples.length < 25) {
      changedSamples.push({
        action: 'delete',
        entity_type: target.entity_type,
        entity_id: target.entity_id,
      });
    }
  }

  return {
    patches,
    countsByType,
    changedSamples,
    skippedDeletes,
    skippedDeletesByType,
    localUpdatesToPull: [],
    conflicts: [],
    autoMergedEntities: 0,
    skippedPeerChanges: 0,
  };
}
