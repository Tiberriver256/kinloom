import { computeEntityDiff, type EntityPatch, type EntityPayload, type EntityType } from '@kinloom/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canonicalStringify,
  mergeEntity3Way,
  normalizedEntitiesEqual,
  normalizeSyncEntityForMerge,
} from './merge.js';
import { computeSyncPlan } from './planner.js';
import {
  type RemoteEntityEntry,
  type SanitizedLocalEntry,
  SYNC_DEPENDENCY_ORDER,
  type SyncDeleteTarget,
  type SyncLocalPullUpdate,
  type SyncMergeConflict,
} from './types.js';

const ENTITY_TYPES: readonly EntityType[] = [
  'place',
  'source',
  'person',
  'event',
  'kinship_edge',
  'media',
  'narrative',
];

const entityTypeArb = fc.constantFrom<EntityType>(...ENTITY_TYPES);
const smallStringArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'x', 'y', 'z', '');
const stringArrayArb = fc.array(smallStringArb, { maxLength: 5 });

const optionalExtensionsArb = fc.oneof(
  fc.constant(undefined),
  fc.constant({}),
  fc.constant({ unused: undefined }),
  fc.record({
    note: fc.option(smallStringArb, { nil: undefined }),
    tag: fc.option(smallStringArb, { nil: undefined }),
  })
);

function payloadForTypeArb(entityType: EntityType, id: string): fc.Arbitrary<EntityPayload> {
  const hpsArb = fc.oneof(fc.constant(undefined), fc.constant(true), fc.constant(false));
  if (entityType === 'person') {
    return fc
      .record({
        id: fc.constant(id),
        full_name: fc.constantFrom('Arthur Alder', 'Clara Vance', 'Elias Finch', 'Nora Reid'),
        is_living: fc.boolean(),
        birth_edtf: fc.constantFrom('1870', '1880', '1995', ''),
        alt_names: fc.oneof(
          fc.constant(undefined),
          fc.constant(null),
          stringArrayArb,
          fc.constant([1, 'mixed'])
        ),
        extensions: optionalExtensionsArb,
        has_primary_source: hpsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  if (entityType === 'event') {
    const participantArb = fc.record({
      person_id: fc.constantFrom('per_1', 'per_2', 'per_3'),
      role: fc.constantFrom('subject', 'witness', 'head'),
      note: fc.option(smallStringArb, { nil: undefined }),
    });
    const sourceRefArb = fc.record({
      source_id: fc.constantFrom('src_1', 'src_2', 'src_3'),
      page: fc.option(fc.constantFrom('p1', 'p2'), { nil: undefined }),
      locator: fc.option(fc.constantFrom('l1', 'l2'), { nil: undefined }),
      confidence: fc.constantFrom('high', 'medium'),
    });
    return fc
      .record({
        id: fc.constant(id),
        title: fc.constantFrom('Census 1900', 'Census 1910', 'Marriage'),
        place_id: fc.constantFrom('plc_1', 'plc_2', null),
        participants: fc.oneof(fc.constant(undefined), fc.array(participantArb, { maxLength: 4 })),
        sources: fc.oneof(fc.constant(undefined), fc.array(sourceRefArb, { maxLength: 4 })),
        extensions: optionalExtensionsArb,
        has_primary_source: hpsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  if (entityType === 'media') {
    return fc
      .record({
        id: fc.constant(id),
        caption: fc.constantFrom('Scan A', 'Scan B', 'Scan C'),
        person_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        event_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        source_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        extensions: optionalExtensionsArb,
        has_primary_source: hpsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  if (entityType === 'narrative') {
    return fc
      .record({
        id: fc.constant(id),
        title: fc.constantFrom('Bio A', 'Bio B'),
        body_md: fc.constantFrom('# One', '# Two'),
        person_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        source_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        media_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        place_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        event_ids: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        extensions: optionalExtensionsArb,
        has_primary_source: hpsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  if (entityType === 'place') {
    return fc
      .record({
        id: fc.constant(id),
        name: fc.constantFrom('Cedar Falls', 'Oak Ridge'),
        alt_names: fc.oneof(fc.constant(undefined), fc.constant(null), stringArrayArb),
        extensions: optionalExtensionsArb,
        has_primary_source: hpsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  if (entityType === 'kinship_edge') {
    return fc
      .record({
        from: fc.constantFrom('per_1', 'per_2'),
        to: fc.constantFrom('per_2', 'per_3'),
        relation: fc.constantFrom('parent', 'spouse'),
        extensions: optionalExtensionsArb,
      })
      .map((obj): EntityPayload => ({ ...obj }));
  }
  return fc
    .record({
      id: fc.constant(id),
      citation: fc.constantFrom('Vol 1', 'Vol 2', 'Vol 3'),
      notes: fc.option(smallStringArb, { nil: undefined }),
      extensions: optionalExtensionsArb,
      has_primary_source: hpsArb,
    })
    .map((obj) => obj as unknown as EntityPayload);
}

/**
 * Simple, unoptimized canonical reference oracle for 3-way sync planning.
 * Used for differential testing against the optimized fast-path `computeSyncPlan`.
 */
function referenceThreeWaySyncPlan(params: {
  selectedTypes: readonly EntityType[];
  baseByType: Readonly<Record<EntityType, ReadonlyMap<string, EntityPayload>>>;
  localByType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  remoteByType: Readonly<Record<EntityType, ReadonlyMap<string, RemoteEntityEntry>>>;
  includeLiving: boolean;
  allowDeletes: boolean;
  explicitDeletes: readonly SyncDeleteTarget[];
}) {
  const eq = (a: unknown, b: unknown): boolean => canonicalStringify(a) === canonicalStringify(b);
  const upsertPatches: EntityPatch[] = [];
  const deletePatchesByType = new Map<EntityType, EntityPatch[]>(SYNC_DEPENDENCY_ORDER.map((t) => [t, []]));
  const localUpdatesToPull: SyncLocalPullUpdate[] = [];
  const conflicts: SyncMergeConflict[] = [];
  const explicitDeleteKeys = new Set(params.explicitDeletes.map((t) => `${t.entity_type}:${t.entity_id}`));
  const plannedDeleteKeys = new Set<string>();
  let autoMergedEntities = 0;
  let skippedPeerChanges = 0;
  let skippedDeletes = 0;

  const projectedRemote: Record<EntityType, Map<string, EntityPayload>> = {
    place: new Map(),
    source: new Map(),
    person: new Map(),
    event: new Map(),
    kinship_edge: new Map(),
    media: new Map(),
    narrative: new Map(),
  };
  for (const t of SYNC_DEPENDENCY_ORDER) {
    for (const [id, entry] of (params.remoteByType[t] ?? new Map()).entries()) {
      projectedRemote[t].set(id, normalizeSyncEntityForMerge(t, entry.data));
    }
  }

  for (const entityType of params.selectedTypes) {
    const baseMap = params.baseByType[entityType] ?? new Map<string, EntityPayload>();
    const localEntries = params.localByType[entityType] ?? [];
    const localById = new Map(localEntries.map((e) => [e.entity_id, e]));
    const remoteMap = params.remoteByType[entityType] ?? new Map<string, RemoteEntityEntry>();
    const sortedIds = [...new Set([...baseMap.keys(), ...localById.keys(), ...remoteMap.keys()])].toSorted(
      (a, b) => a.localeCompare(b)
    );

    for (const id of sortedIds) {
      const localEntry = localById.get(id);
      const remoteEntry = remoteMap.get(id);
      const baseRaw = baseMap.get(id);

      if (entityType === 'person' && !params.includeLiving) {
        const remoteIsLiving = remoteEntry?.data['is_living'] === true;
        if (localEntry?.isLiving || remoteIsLiving) {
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

      const b = baseRaw ? normalizeSyncEntityForMerge(entityType, baseRaw) : undefined;
      const l = localEntry ? normalizeSyncEntityForMerge(entityType, localEntry.data) : undefined;
      const r = remoteEntry ? normalizeSyncEntityForMerge(entityType, remoteEntry.data) : undefined;
      const key = `${entityType}:${id}`;

      if (l && r && eq(l, r)) continue;
      if (!l && !r) continue;

      if (!b) {
        if (l && !r && localEntry) {
          upsertPatches.push({
            action: 'create',
            entity_type: entityType,
            entity_id: id,
            data: localEntry.data,
            has_primary_source: localEntry.has_primary_source,
          });
          projectedRemote[entityType].set(id, l);
        } else if (!l && r && remoteEntry) {
          if (explicitDeleteKeys.has(key)) {
            plannedDeleteKeys.add(key);
            deletePatchesByType.get(entityType)?.push({
              action: 'delete',
              entity_type: entityType,
              entity_id: id,
              ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
            });
            projectedRemote[entityType].delete(id);
          } else {
            localUpdatesToPull.push({
              entity_type: entityType,
              entity_id: id,
              action: 'upsert',
              data: remoteEntry.data,
            });
            skippedPeerChanges += 1;
          }
        } else if (l && r && localEntry && remoteEntry) {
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
              projectedRemote[entityType].set(id, merged.merged);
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

      if (!l && r && remoteEntry) {
        const wantDelete = params.allowDeletes || explicitDeleteKeys.has(key);
        if (!wantDelete) {
          skippedDeletes += 1;
          localUpdatesToPull.push({
            entity_type: entityType,
            entity_id: id,
            action: 'upsert',
            data: remoteEntry.data,
          });
          skippedPeerChanges += 1;
        } else if (eq(b, r)) {
          plannedDeleteKeys.add(key);
          deletePatchesByType.get(entityType)?.push({
            action: 'delete',
            entity_type: entityType,
            entity_id: id,
            ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
          });
          projectedRemote[entityType].delete(id);
        } else {
          conflicts.push({
            entity_type: entityType,
            entity_id: id,
            reason: 'delete_vs_remote_update',
            fields: [{ path: entityType, base: b, local: null, remote: r }],
          });
        }
        continue;
      }

      if (l && !r && localEntry) {
        if (entityType === 'person' && localEntry.isLiving && params.includeLiving) {
          upsertPatches.push({
            action: 'create',
            entity_type: entityType,
            entity_id: id,
            data: localEntry.data,
            has_primary_source: localEntry.has_primary_source,
          });
          projectedRemote[entityType].set(id, l);
          continue;
        }
        if (eq(b, l)) {
          localUpdatesToPull.push({ entity_type: entityType, entity_id: id, action: 'delete' });
          skippedPeerChanges += 1;
        } else {
          conflicts.push({
            entity_type: entityType,
            entity_id: id,
            reason: 'local_update_vs_remote_delete',
            fields: [{ path: entityType, base: b, local: l, remote: null }],
          });
        }
        continue;
      }

      if (l && r && localEntry && remoteEntry) {
        const localChanged = !eq(b, l);
        const remoteChanged = !eq(b, r);
        if (!localChanged && remoteChanged) {
          localUpdatesToPull.push({
            entity_type: entityType,
            entity_id: id,
            action: 'upsert',
            data: remoteEntry.data,
          });
          skippedPeerChanges += 1;
        } else if (localChanged && !remoteChanged) {
          computeEntityDiff(r, l);
          upsertPatches.push({
            action: 'update',
            entity_type: entityType,
            entity_id: id,
            ...(remoteEntry.revisionId > 0 ? { parent_revision_id: remoteEntry.revisionId } : {}),
            data: localEntry.data,
            merge: false,
            has_primary_source: localEntry.has_primary_source,
          });
          projectedRemote[entityType].set(id, l);
        } else {
          const merged = mergeEntity3Way(entityType, b, localEntry.data, remoteEntry.data);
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
              projectedRemote[entityType].set(id, merged.merged);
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
  }

  for (const patch of upsertPatches) {
    if ((patch.action === 'create' || patch.action === 'update') && patch.entity_type === 'event') {
      const placeId = patch.data['place_id'];
      if (typeof placeId === 'string' && placeId.length > 0 && !projectedRemote.place.has(placeId)) {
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
          if (typeof sid === 'string' && !projectedRemote.source.has(sid)) {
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

  for (const delPlace of deletePatchesByType.get('place') ?? []) {
    for (const [eventId, eventData] of projectedRemote.event.entries()) {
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

  for (const delSource of deletePatchesByType.get('source') ?? []) {
    for (const [eventId, eventData] of projectedRemote.event.entries()) {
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

  const orderedDeletes: EntityPatch[] = [];
  for (const t of [...SYNC_DEPENDENCY_ORDER].toReversed()) {
    orderedDeletes.push(...(deletePatchesByType.get(t) ?? []));
  }

  return {
    patches: [...upsertPatches, ...orderedDeletes],
    localUpdatesToPull,
    conflicts,
    autoMergedEntities,
    skippedPeerChanges,
    skippedDeletes,
  };
}

describe('3-way sync property & differential verification', () => {
  it('differential: normalizedEntitiesEqual matches canonical normalizeSyncEntityForMerge equality across all entity types', async () => {
    await fc.assert(
      fc.property(
        entityTypeArb.chain((entityType) =>
          fc.tuple(
            fc.constant(entityType),
            payloadForTypeArb(entityType, 'ent_1'),
            payloadForTypeArb(entityType, 'ent_1')
          )
        ),
        ([entityType, a, b]) => {
          const expected =
            canonicalStringify(normalizeSyncEntityForMerge(entityType, a)) ===
            canonicalStringify(normalizeSyncEntityForMerge(entityType, b));
          const actual = normalizedEntitiesEqual(entityType, a, b);
          expect(actual).toBe(expected);
          // Symmetry invariant
          expect(normalizedEntitiesEqual(entityType, b, a)).toBe(actual);
        }
      ),
      { numRuns: 400 }
    );
  });

  it('property: mergeEntity3Way satisfies idempotence, identity, conflict-free commutativity, and living privacy monotonicity', async () => {
    await fc.assert(
      fc.property(
        entityTypeArb.chain((entityType) =>
          fc.tuple(
            fc.constant(entityType),
            fc.option(payloadForTypeArb(entityType, 'ent_1'), { nil: null }),
            payloadForTypeArb(entityType, 'ent_1'),
            payloadForTypeArb(entityType, 'ent_1')
          )
        ),
        ([entityType, base, local, remote]) => {
          // Idempotence: merge(b, x, x) === norm(x) with zero conflicts
          const idem = mergeEntity3Way(entityType, base, local, local);
          expect(idem.conflicts).toEqual([]);
          expect(idem.changedVsLocal).toBe(false);
          expect(idem.changedVsRemote).toBe(false);
          expect(canonicalStringify(idem.merged)).toBe(
            canonicalStringify(normalizeSyncEntityForMerge(entityType, local))
          );

          // Identity: if local === base, remote wins cleanly; if remote === base, local wins cleanly
          // (except living privacy monotonicity: if base/local is living, is_living stays true)
          if (base !== null) {
            const idLeft = mergeEntity3Way(entityType, base, base, remote);
            expect(idLeft.conflicts).toEqual([]);
            const expectedLeft = normalizeSyncEntityForMerge(entityType, remote);
            if (entityType === 'person' && base['is_living'] === true) {
              expectedLeft['is_living'] = true;
            }
            expect(canonicalStringify(idLeft.merged)).toBe(canonicalStringify(expectedLeft));

            const idRight = mergeEntity3Way(entityType, base, local, base);
            expect(idRight.conflicts).toEqual([]);
            const expectedRight = normalizeSyncEntityForMerge(entityType, local);
            if (entityType === 'person' && base['is_living'] === true) {
              expectedRight['is_living'] = true;
            }
            expect(canonicalStringify(idRight.merged)).toBe(canonicalStringify(expectedRight));
          }

          // Conflict-free commutativity (symmetry)
          const lr = mergeEntity3Way(entityType, base, local, remote);
          const rl = mergeEntity3Way(entityType, base, remote, local);
          if (lr.conflicts.length === 0) {
            expect(rl.conflicts).toEqual([]);
            expect(canonicalStringify(lr.merged)).toBe(canonicalStringify(rl.merged));
          }

          // Living privacy monotonicity: if either side marks person living, merged is always living
          if (entityType === 'person' && (local['is_living'] === true || remote['is_living'] === true)) {
            expect(lr.merged['is_living']).toBe(true);
            expect(rl.merged['is_living']).toBe(true);
          }
        }
      ),
      { numRuns: 300 }
    );
  });

  it('differential: optimized computeSyncPlan matches unoptimized canonical 3-way oracle bit-for-bit', async () => {
    const scenarioArb = fc.record({
      includeLiving: fc.boolean(),
      allowDeletes: fc.boolean(),
      places: fc.array(
        fc.record({
          id: fc.constantFrom('plc_1', 'plc_2'),
          base: fc.option(payloadForTypeArb('place', 'plc_1'), { nil: null }),
          local: fc.option(payloadForTypeArb('place', 'plc_1'), { nil: null }),
          remote: fc.option(payloadForTypeArb('place', 'plc_1'), { nil: null }),
        }),
        { maxLength: 2 }
      ),
      sources: fc.array(
        fc.record({
          id: fc.constantFrom('src_1', 'src_2'),
          base: fc.option(payloadForTypeArb('source', 'src_1'), { nil: null }),
          local: fc.option(payloadForTypeArb('source', 'src_1'), { nil: null }),
          remote: fc.option(payloadForTypeArb('source', 'src_1'), { nil: null }),
        }),
        { maxLength: 2 }
      ),
      people: fc.array(
        fc.record({
          id: fc.constantFrom('per_1', 'per_2'),
          base: fc.option(payloadForTypeArb('person', 'per_1'), { nil: null }),
          local: fc.option(payloadForTypeArb('person', 'per_1'), { nil: null }),
          remote: fc.option(payloadForTypeArb('person', 'per_1'), { nil: null }),
        }),
        { maxLength: 2 }
      ),
      events: fc.array(
        fc.record({
          id: fc.constantFrom('evt_1', 'evt_2'),
          base: fc.option(payloadForTypeArb('event', 'evt_1'), { nil: null }),
          local: fc.option(payloadForTypeArb('event', 'evt_1'), { nil: null }),
          remote: fc.option(payloadForTypeArb('event', 'evt_1'), { nil: null }),
        }),
        { maxLength: 2 }
      ),
    });

    await fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const baseByType: Record<EntityType, Map<string, EntityPayload>> = {
          place: new Map(),
          source: new Map(),
          person: new Map(),
          event: new Map(),
          kinship_edge: new Map(),
          media: new Map(),
          narrative: new Map(),
        };
        const localByType: Record<EntityType, SanitizedLocalEntry[]> = {
          place: [],
          source: [],
          person: [],
          event: [],
          kinship_edge: [],
          media: [],
          narrative: [],
        };
        const remoteByType: Record<EntityType, Map<string, RemoteEntityEntry>> = {
          place: new Map(),
          source: new Map(),
          person: new Map(),
          event: new Map(),
          kinship_edge: new Map(),
          media: new Map(),
          narrative: new Map(),
        };

        const populate = (
          entityType: EntityType,
          rows: readonly {
            id: string;
            base: EntityPayload | null;
            local: EntityPayload | null;
            remote: EntityPayload | null;
          }[]
        ) => {
          const seen = new Set<string>();
          for (const row of rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            if (row.base) baseByType[entityType].set(row.id, { ...row.base, id: row.id });
            if (row.local) {
              const data: EntityPayload = { ...row.local, id: row.id };
              localByType[entityType].push({
                entity_type: entityType,
                entity_id: row.id,
                data,
                has_primary_source: data['has_primary_source'] !== false,
                isLiving: entityType === 'person' && data['is_living'] === true,
              });
            }
            if (row.remote) {
              const data: EntityPayload = { ...row.remote, id: row.id };
              remoteByType[entityType].set(row.id, {
                revisionId: 10,
                data,
                has_primary_source: data['has_primary_source'] !== false,
              });
            }
          }
        };

        populate('place', scenario.places);
        populate('source', scenario.sources);
        populate('person', scenario.people);
        populate('event', scenario.events);

        const input = {
          selectedTypes: SYNC_DEPENDENCY_ORDER,
          baseByType,
          localByType,
          remoteByType,
          includeLiving: scenario.includeLiving,
          allowDeletes: scenario.allowDeletes,
          explicitDeletes: [] as SyncDeleteTarget[],
        };

        const actual = computeSyncPlan(input);
        const expected = referenceThreeWaySyncPlan(input);

        expect(actual.patches).toEqual(expected.patches);
        expect(actual.localUpdatesToPull).toEqual(expected.localUpdatesToPull);
        expect(actual.conflicts).toEqual(expected.conflicts);
        expect(actual.autoMergedEntities).toBe(expected.autoMergedEntities);
        expect(actual.skippedPeerChanges).toBe(expected.skippedPeerChanges);
        expect(actual.skippedDeletes).toBe(expected.skippedDeletes);
      }),
      { numRuns: 150 }
    );
  });

  it('property: 3 concurrent co-authors applying disjoint edits converge with zero lost updates in any sync order', async () => {
    const orderArb = fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 });
    const aliasSetsArb = fc.tuple(
      fc.uniqueArray(fc.constantFrom('A1', 'A2', 'A3'), { minLength: 1, maxLength: 2 }),
      fc.uniqueArray(fc.constantFrom('B1', 'B2', 'B3'), { minLength: 1, maxLength: 2 }),
      fc.uniqueArray(fc.constantFrom('C1', 'C2', 'C3'), { minLength: 1, maxLength: 2 })
    );

    await fc.assert(
      fc.property(orderArb, aliasSetsArb, (syncOrder, [aliases0, aliases1, aliases2]) => {
        const seedPerson: EntityPayload = {
          id: 'per_shared',
          full_name: 'Shared Ancestor',
          alt_names: ['BaseAlias'],
          is_living: false,
          extensions: { bio_0: 'init', bio_1: 'init', bio_2: 'init' },
          has_primary_source: true,
        };

        const remoteMap = new Map<string, RemoteEntityEntry>([
          ['per_shared', { revisionId: 1, data: structuredClone(seedPerson), has_primary_source: true }],
        ]);
        const remoteSources = new Map<string, RemoteEntityEntry>();

        const workerAliases = [aliases0, aliases1, aliases2];
        const workers = [0, 1, 2].map((idx) => {
          const basePerson = structuredClone(seedPerson);
          const localPerson: EntityPayload = {
            ...structuredClone(seedPerson),
            alt_names: ['BaseAlias', ...(workerAliases[idx] ?? [])],
            extensions: {
              bio_0: idx === 0 ? 'edited_by_0' : 'init',
              bio_1: idx === 1 ? 'edited_by_1' : 'init',
              bio_2: idx === 2 ? 'edited_by_2' : 'init',
            },
          };
          const localSource: EntityPayload = {
            id: `src_worker_${idx}`,
            citation: `Source from worker ${idx}`,
            has_primary_source: true,
          };
          return {
            basePerson,
            localPerson,
            localSource,
            idx,
          };
        });

        let rev = 1;
        for (const wIdx of syncOrder) {
          const worker = workers[wIdx];
          if (!worker) continue;
          const emptyByType = (): Record<EntityType, Map<string, EntityPayload>> => ({
            place: new Map(),
            source: new Map(),
            person: new Map(),
            event: new Map(),
            kinship_edge: new Map(),
            media: new Map(),
            narrative: new Map(),
          });
          const baseByType = emptyByType();
          baseByType.person.set('per_shared', worker.basePerson);

          const localByType: Record<EntityType, SanitizedLocalEntry[]> = {
            place: [],
            source: [
              {
                entity_type: 'source',
                entity_id: `src_worker_${worker.idx}`,
                data: worker.localSource,
                has_primary_source: true,
                isLiving: false,
              },
            ],
            person: [
              {
                entity_type: 'person',
                entity_id: 'per_shared',
                data: worker.localPerson,
                has_primary_source: true,
                isLiving: false,
              },
            ],
            event: [],
            kinship_edge: [],
            media: [],
            narrative: [],
          };

          const remoteByType: Record<EntityType, Map<string, RemoteEntityEntry>> = {
            place: new Map(),
            source: remoteSources,
            person: remoteMap,
            event: new Map(),
            kinship_edge: new Map(),
            media: new Map(),
            narrative: new Map(),
          };

          const plan = computeSyncPlan({
            selectedTypes: SYNC_DEPENDENCY_ORDER,
            baseByType,
            localByType,
            remoteByType,
            includeLiving: false,
            allowDeletes: false,
            explicitDeletes: [],
          });

          expect(plan.conflicts).toEqual([]);
          for (const patch of plan.patches) {
            rev += 1;
            if (patch.entity_type === 'person' && (patch.action === 'create' || patch.action === 'update')) {
              remoteMap.set(patch.entity_id, {
                revisionId: rev,
                data: structuredClone(patch.data),
                has_primary_source: true,
              });
            }
            if (patch.entity_type === 'source' && (patch.action === 'create' || patch.action === 'update')) {
              remoteSources.set(patch.entity_id, {
                revisionId: rev,
                data: structuredClone(patch.data),
                has_primary_source: true,
              });
            }
          }
        }

        const finalPerson = remoteMap.get('per_shared')?.data;
        expect(finalPerson).toBeDefined();
        const expectedAliases = [...new Set(['BaseAlias', ...aliases0, ...aliases1, ...aliases2])].toSorted(
          (a, b) => a.localeCompare(b)
        );
        expect(finalPerson?.['alt_names']).toEqual(expectedAliases);
        expect(finalPerson?.['extensions']).toEqual({
          bio_0: 'edited_by_0',
          bio_1: 'edited_by_1',
          bio_2: 'edited_by_2',
        });
        expect(remoteSources.has('src_worker_0')).toBe(true);
        expect(remoteSources.has('src_worker_1')).toBe(true);
        expect(remoteSources.has('src_worker_2')).toBe(true);
      }),
      { numRuns: 100 }
    );
  });
});
