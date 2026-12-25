import {
  type ActiveEntitiesByTypesResult,
  type ActiveEntityCountsResult,
  type ArchiveRawSnapshot,
  type AtomicMutationOp,
  type AtomicMutationStore,
  asRevisionId,
  type BatchId,
  type Clock,
  type CommitMutationsResult,
  collectLivingEventMediaUrls,
  collectLivingOnlyPlaceIds,
  collectLivingPlaceMediaUrls,
  computeEntityDiff,
  type EntityLookupKey,
  type EntityPayload,
  type EntityReadStore,
  type EntitySlugLookupKey,
  type EntityType,
  entityLookupCompositeKey,
  entitySlugLookupCompositeKey,
  extractRawPlaceMediaUrls,
  fastLocaleCompare,
  getMediaPersonIds,
  isChangeKind,
  type KinshipEdge,
  type LinkedNarrativeMetadataRow,
  type LivingOnlyPlaceEventRef,
  type LivingOnlyPlaceNarrativeRef,
  type LivingOnlyPlacePersonRef,
  type MediaItem,
  type NonKinshipEntityType,
  normalizeMediaReferencePath,
  type OptimisticConflictError,
  type PrivacyConfig,
  parseEntityPayload,
  type RawEvent,
  type RevisionAuthor,
  type RevisionBatchDigestMetadataPatch,
  type RevisionBatchInput,
  type RevisionBatchMeta,
  type RevisionId,
  type RevisionLogStore,
  type RevisionQuery,
  type RevisionRecord,
  type SlugLookupEntityType,
  type StewardReviewStamp,
  type StewardReviewTargetKind,
  type StoredEntityRecord,
  type StoredEntityRow,
  type StoredKinshipRow,
  safeParseEntityPayload,
  storedRecordToEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import {
  assertValidDigestChangeKind,
  buildRevisionPageEnvelope,
  buildStandaloneRevisionDigestOverrideMeta,
  buildStewardReviewStamp,
  isProjectedPersonLiving,
  mergeRevisionBatchDigestMetadata,
  prepareSlugBatchLookup,
  standaloneRevisionOverrideBatchId,
} from '../entityStoreHelpers.js';
import { SystemClock } from '../systemClock.js';

function entityCompositeKey(entityType: EntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function cloneJsonValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneJsonValue(value[i]);
    }
    return out as T;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    out[key] = cloneJsonValue(source[key]);
  }
  return out as T;
}

function getRowPayload(row: StoredEntityRow | StoredKinshipRow): EntityPayload {
  return storedRecordToEntityPayload(row);
}

function personPayloadReferencesUrl(payload: EntityPayload | null, canonicalUrl: string): boolean {
  return (
    payload !== null &&
    (normalizeMediaReferencePath(payload['portrait_url']) === canonicalUrl ||
      normalizeMediaReferencePath(payload['thumb_url']) === canonicalUrl)
  );
}

function mediaPayloadReferencesUrl(payload: EntityPayload | null, canonicalUrl: string): boolean {
  return (
    payload !== null &&
    (normalizeMediaReferencePath(payload['file']) === canonicalUrl ||
      normalizeMediaReferencePath(payload['thumb_file']) === canonicalUrl ||
      normalizeMediaReferencePath(payload['poster_url']) === canonicalUrl ||
      normalizeMediaReferencePath(payload['transcript_url']) === canonicalUrl)
  );
}

/**
 * In-memory entity, kinship, and append-only revision store with atomic clone-and-swap rollback.
 */
export class InMemoryEntityAndMutationStore
  implements EntityReadStore, AtomicMutationStore, RevisionLogStore
{
  private readonly entities = new Map<string, StoredEntityRow>();
  private readonly personKeys = new Set<string>();
  private readonly kinship = new Map<string, StoredKinshipRow>();
  private readonly revisions: RevisionRecord[] = [];
  private readonly revisionBatches = new Map<string, RevisionBatchMeta>();
  private readonly stewardReviews = new Map<string, StewardReviewStamp>();
  private readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  private readonly clock: Clock;

  constructor(options?: { privacyConfig?: Partial<PrivacyConfig>; clock?: Clock }) {
    this.privacyConfig = options?.privacyConfig;
    this.clock = options?.clock ?? new SystemClock();
  }

  async getHeadRevisionId(): Promise<RevisionId> {
    const last = this.revisions[this.revisions.length - 1];
    return asRevisionId(last ? last.revision_id : 0);
  }

  async getEntity(entityType: EntityType, entityId: string): Promise<StoredEntityRecord | null> {
    if (entityType === 'kinship_edge') {
      const row = this.kinship.get(entityId);
      return row ? cloneJsonValue(row) : null;
    }
    const row = this.entities.get(entityCompositeKey(entityType, entityId));
    return row ? cloneJsonValue(row) : null;
  }

  async listPortraitMediaForPerson(personId: string): Promise<readonly MediaItem[]> {
    const matches: MediaItem[] = [];
    for (const row of this.entities.values()) {
      if (row.entity_type !== 'media' || row.deleted_at !== null) {
        continue;
      }
      const parsed = safeParseEntityPayload('media', row.data);
      if (!parsed.success || parsed.data.kind !== 'portrait') {
        continue;
      }
      if (getMediaPersonIds(parsed.data).includes(personId)) {
        matches.push(cloneJsonValue(parsed.data));
      }
    }
    matches.sort((a, b) => fastLocaleCompare(a.id, b.id));
    return matches;
  }

  async listLinkedNarrativesForPerson(personId: string): Promise<readonly LinkedNarrativeMetadataRow[]> {
    const matches: LinkedNarrativeMetadataRow[] = [];
    for (const row of this.entities.values()) {
      if (row.entity_type !== 'narrative' || row.deleted_at !== null) {
        continue;
      }
      const data = row.data;
      const subjectPersonId =
        typeof data['subject_person_id'] === 'string' ? data['subject_person_id'] : null;
      const personIds = Array.isArray(data['person_ids'])
        ? data['person_ids'].filter((value): value is string => typeof value === 'string')
        : [];
      const matchesSubject = subjectPersonId !== null && subjectPersonId.trim() === personId;
      const matchesPersonIds = personIds.some((pid) => pid.trim() === personId);
      if (!matchesSubject && !matchesPersonIds) {
        continue;
      }
      const eventIds = Array.isArray(data['event_ids'])
        ? data['event_ids'].filter((value): value is string => typeof value === 'string')
        : [];
      matches.push({
        entity_id: row.entity_id,
        slug: row.slug,
        current_revision_id: row.current_revision_id,
        has_primary_source: row.has_primary_source,
        deleted_at: row.deleted_at,
        updated_at: row.updated_at,
        subject_person_id: subjectPersonId,
        person_ids: personIds,
        event_ids: eventIds,
        living_redacted: data['living_redacted'] === true,
      });
    }
    matches.sort((a, b) => fastLocaleCompare(a.entity_id, b.entity_id));
    return matches;
  }

  async getEntityBySlug(
    entityType: 'person' | 'place' | 'narrative',
    slugOrId: string
  ): Promise<StoredEntityRow | null> {
    // Match D1 precedence: active slug match takes precedence over entity_id match.
    for (const row of this.entities.values()) {
      if (row.entity_type !== entityType || row.deleted_at !== null) {
        continue;
      }
      if (row.slug === slugOrId) {
        return cloneJsonValue(row);
      }
      if (row.slug === null) {
        const rawDataSlug = (row.data as Record<string, unknown>)['slug'];
        if (typeof rawDataSlug === 'string' && rawDataSlug === slugOrId) {
          return cloneJsonValue(row);
        }
      }
    }
    const byId = this.entities.get(entityCompositeKey(entityType, slugOrId));
    if (byId && byId.deleted_at === null) {
      return cloneJsonValue(byId);
    }
    return null;
  }

  async getEntitiesBySlugsBatch(
    keys: readonly EntitySlugLookupKey[]
  ): Promise<Map<string, StoredEntityRow | null>> {
    const { result, uniqueKeys } = prepareSlugBatchLookup(keys);
    if (uniqueKeys.length === 0) {
      return result;
    }

    const unresolvedByType = new Map<SlugLookupEntityType, Set<string>>();
    for (const key of uniqueKeys) {
      let unresolved = unresolvedByType.get(key.entityType);
      if (!unresolved) {
        unresolved = new Set<string>();
        unresolvedByType.set(key.entityType, unresolved);
      }
      unresolved.add(key.slugOrId);
    }

    // Pass 1: resolve active slug matches first (matches D1 slug-before-id precedence).
    for (const row of this.entities.values()) {
      if (row.deleted_at !== null) {
        continue;
      }
      if (row.entity_type !== 'person' && row.entity_type !== 'place' && row.entity_type !== 'narrative') {
        continue;
      }
      const unresolved = unresolvedByType.get(row.entity_type);
      if (!unresolved || unresolved.size === 0) {
        continue;
      }
      const effectiveSlug =
        row.slug !== null
          ? row.slug
          : typeof (row.data as Record<string, unknown>)['slug'] === 'string'
            ? ((row.data as Record<string, unknown>)['slug'] as string)
            : null;
      if (effectiveSlug !== null && unresolved.has(effectiveSlug)) {
        result.set(entitySlugLookupCompositeKey(row.entity_type, effectiveSlug), cloneJsonValue(row));
        unresolved.delete(effectiveSlug);
        if (unresolved.size === 0) {
          unresolvedByType.delete(row.entity_type);
          if (unresolvedByType.size === 0) {
            return result;
          }
        }
      }
    }

    // Pass 2: fall back to active entity_id matches for remaining keys.
    for (const [entityType, unresolved] of unresolvedByType) {
      for (const slugOrId of unresolved) {
        const byId = this.entities.get(entityCompositeKey(entityType, slugOrId));
        if (byId && byId.deleted_at === null) {
          result.set(entitySlugLookupCompositeKey(entityType, slugOrId), cloneJsonValue(byId));
        }
      }
    }

    return result;
  }

  async getEntitiesBatch(keys: readonly EntityLookupKey[]): Promise<Map<string, StoredEntityRecord | null>> {
    const result = new Map<string, StoredEntityRecord | null>();
    for (const key of keys) {
      const composite = entityLookupCompositeKey(key.entityType, key.entityId);
      if (result.has(composite)) {
        continue;
      }
      if (key.entityType === 'kinship_edge') {
        const row = this.kinship.get(key.entityId);
        result.set(composite, row ? cloneJsonValue(row) : null);
      } else {
        const row = this.entities.get(composite);
        result.set(composite, row ? cloneJsonValue(row) : null);
      }
    }
    return result;
  }

  async getLivingPersonIds(): Promise<ReadonlySet<string>> {
    const living = new Set<string>();
    const referenceYear = this.clock.currentYear();
    for (const key of this.personKeys) {
      const row = this.entities.get(key);
      if (!row || row.deleted_at !== null) {
        continue;
      }
      if (isProjectedPersonLiving(row.data, this.privacyConfig, referenceYear)) {
        living.add(row.entity_id);
      }
    }
    return living;
  }

  private isMediaPayloadLinkedToLiving(
    payload: EntityPayload,
    livingPersonIds: ReadonlySet<string>
  ): boolean {
    const parsedMedia = safeParseEntityPayload('media', payload);
    if (!parsedMedia.success) {
      return true;
    }
    const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
    if (parsedMedia.data.event_id) {
      const evRow = this.entities.get(entityCompositeKey('event', parsedMedia.data.event_id));
      if (evRow) {
        const parsedEv = safeParseEntityPayload('event', evRow.data);
        if (parsedEv.success) {
          eventsById.set(parsedEv.data.id, {
            id: parsedEv.data.id,
            participants: parsedEv.data.participants,
          });
        }
      }
    }
    return !validateMediaForPrivacy(parsedMedia.data, livingPersonIds, eventsById).ok;
  }

  private computeLivingOnlyPlaceIds(livingPersonIds: ReadonlySet<string>): Set<string> {
    const places: Array<{ readonly id: string; readonly parent_id: string | null }> = [];
    const people: LivingOnlyPlacePersonRef[] = [];
    const events: LivingOnlyPlaceEventRef[] = [];
    const narratives: LivingOnlyPlaceNarrativeRef[] = [];

    for (const row of this.entities.values()) {
      const isDeleted = row.deleted_at !== null;
      if (row.entity_type === 'place') {
        const parentRaw = row.data['parent_id'];
        places.push({
          id: row.entity_id,
          parent_id: typeof parentRaw === 'string' && parentRaw.length > 0 ? parentRaw : null,
        });
      } else if (row.entity_type === 'person') {
        const primaryPlaceRaw = row.data['primary_place_id'];
        if (typeof primaryPlaceRaw === 'string' && primaryPlaceRaw.length > 0) {
          people.push({
            id: row.entity_id,
            primary_place_id: primaryPlaceRaw,
            isDeleted,
          });
        }
      } else if (row.entity_type === 'event') {
        const parsedEv = safeParseEntityPayload('event', row.data);
        if (parsedEv.success) {
          events.push({
            place_id: parsedEv.data.place_id,
            alternate_places: parsedEv.data.alternate_places,
            participants: parsedEv.data.participants,
            isDeleted,
          });
        }
      } else if (row.entity_type === 'narrative') {
        const parsedNar = safeParseEntityPayload('narrative', row.data);
        if (parsedNar.success) {
          narratives.push({
            subject_person_id: parsedNar.data.subject_person_id,
            person_ids: parsedNar.data.person_ids,
            place_ids: parsedNar.data.place_ids,
            living_redacted: parsedNar.data.living_redacted,
            isDeleted,
          });
        }
      }
    }

    return collectLivingOnlyPlaceIds({
      livingPersonIds,
      places,
      people,
      events,
      narratives,
    });
  }

  async isMediaUrlLinkedToLivingPerson(
    mediaUrl: string,
    livingPersonIds: ReadonlySet<string>
  ): Promise<boolean> {
    if (livingPersonIds.size === 0) {
      return false;
    }
    const canonicalUrl = normalizeMediaReferencePath(mediaUrl);
    if (!canonicalUrl) {
      return false;
    }

    let livingOnlyPlaceIds: Set<string> | null = null;
    const isPlacePayloadLinkedToLiving = (payload: EntityPayload | null, placeId: string): boolean => {
      if (payload === null || !extractRawPlaceMediaUrls(payload).includes(canonicalUrl)) {
        return false;
      }
      livingOnlyPlaceIds ??= this.computeLivingOnlyPlaceIds(livingPersonIds);
      return collectLivingPlaceMediaUrls(payload, livingOnlyPlaceIds, placeId).includes(canonicalUrl);
    };

    for (const row of this.entities.values()) {
      if (row.entity_type === 'person') {
        if (livingPersonIds.has(row.entity_id) && personPayloadReferencesUrl(row.data, canonicalUrl)) {
          return true;
        }
      } else if (row.entity_type === 'media' && mediaPayloadReferencesUrl(row.data, canonicalUrl)) {
        if (this.isMediaPayloadLinkedToLiving(row.data, livingPersonIds)) {
          return true;
        }
      } else if (row.entity_type === 'event') {
        if (collectLivingEventMediaUrls(row.data, livingPersonIds).includes(canonicalUrl)) {
          return true;
        }
      } else if (row.entity_type === 'place') {
        if (isPlacePayloadLinkedToLiving(row.data, row.entity_id)) {
          return true;
        }
      }
    }

    for (const rev of this.revisions) {
      if (rev.entity_type === 'person' && livingPersonIds.has(rev.entity_id)) {
        if (
          personPayloadReferencesUrl(rev.before_json, canonicalUrl) ||
          personPayloadReferencesUrl(rev.after_json, canonicalUrl)
        ) {
          return true;
        }
      } else if (rev.entity_type === 'media') {
        if (
          mediaPayloadReferencesUrl(rev.before_json, canonicalUrl) &&
          rev.before_json !== null &&
          this.isMediaPayloadLinkedToLiving(rev.before_json, livingPersonIds)
        ) {
          return true;
        }
        if (
          mediaPayloadReferencesUrl(rev.after_json, canonicalUrl) &&
          rev.after_json !== null &&
          this.isMediaPayloadLinkedToLiving(rev.after_json, livingPersonIds)
        ) {
          return true;
        }
      } else if (rev.entity_type === 'event') {
        if (
          (rev.before_json !== null &&
            collectLivingEventMediaUrls(rev.before_json, livingPersonIds).includes(canonicalUrl)) ||
          (rev.after_json !== null &&
            collectLivingEventMediaUrls(rev.after_json, livingPersonIds).includes(canonicalUrl))
        ) {
          return true;
        }
      } else if (rev.entity_type === 'place') {
        if (
          isPlacePayloadLinkedToLiving(rev.before_json, rev.entity_id) ||
          isPlacePayloadLinkedToLiving(rev.after_json, rev.entity_id)
        ) {
          return true;
        }
      }
    }

    return false;
  }

  async loadActiveEntitiesByTypes(
    entityTypes: readonly NonKinshipEntityType[]
  ): Promise<ActiveEntitiesByTypesResult> {
    const allowedTypes = new Set<NonKinshipEntityType>(entityTypes);
    const activeEntities: StoredEntityRow[] = [];
    if (allowedTypes.size > 0) {
      for (const row of this.entities.values()) {
        if (row.deleted_at === null && allowedTypes.has(row.entity_type)) {
          activeEntities.push(cloneJsonValue(row));
        }
      }
      activeEntities.sort((a, b) =>
        a.entity_type === b.entity_type
          ? fastLocaleCompare(a.entity_id, b.entity_id)
          : fastLocaleCompare(a.entity_type, b.entity_type)
      );
    }

    return {
      head_revision_id: await this.getHeadRevisionId(),
      entities: activeEntities,
    };
  }

  async getActiveEntityCounts(): Promise<ActiveEntityCountsResult> {
    let person = 0;
    let event = 0;
    let place = 0;
    let source = 0;
    let media = 0;
    let narrative = 0;

    for (const row of this.entities.values()) {
      if (row.deleted_at !== null) {
        continue;
      }
      switch (row.entity_type) {
        case 'person':
          person += 1;
          break;
        case 'event':
          event += 1;
          break;
        case 'place':
          place += 1;
          break;
        case 'source':
          source += 1;
          break;
        case 'media':
          media += 1;
          break;
        case 'narrative':
          narrative += 1;
          break;
      }
    }

    return {
      head_revision_id: await this.getHeadRevisionId(),
      person,
      event,
      place,
      source,
      media,
      narrative,
    };
  }

  async loadActiveSnapshot(): Promise<ArchiveRawSnapshot> {
    const activeEntities: StoredEntityRow[] = [];
    for (const row of this.entities.values()) {
      if (row.deleted_at === null) {
        activeEntities.push(cloneJsonValue(row));
      }
    }
    activeEntities.sort((a, b) =>
      a.entity_type === b.entity_type
        ? fastLocaleCompare(a.entity_id, b.entity_id)
        : fastLocaleCompare(a.entity_type, b.entity_type)
    );

    const activeKinship: StoredKinshipRow[] = [];
    for (const row of this.kinship.values()) {
      if (row.deleted_at === null) {
        activeKinship.push(cloneJsonValue(row));
      }
    }
    activeKinship.sort((a, b) => fastLocaleCompare(a.edge_id, b.edge_id));

    return {
      head_revision_id: await this.getHeadRevisionId(),
      entities: activeEntities,
      kinship: activeKinship,
    };
  }

  private findLastRevisionForEntity(
    entityType: EntityType,
    entityId: string,
    stagedRevisions: readonly RevisionRecord[]
  ): RevisionRecord | null {
    for (let i = stagedRevisions.length - 1; i >= 0; i -= 1) {
      const rev = stagedRevisions[i];
      if (rev && rev.entity_type === entityType && rev.entity_id === entityId) {
        return rev;
      }
    }
    for (let i = this.revisions.length - 1; i >= 0; i -= 1) {
      const rev = this.revisions[i];
      if (rev && rev.entity_type === entityType && rev.entity_id === entityId) {
        return rev;
      }
    }
    return null;
  }

  private buildConflict(
    op: AtomicMutationOp,
    existing: StoredEntityRow | StoredKinshipRow,
    stagedRevisions: readonly RevisionRecord[]
  ): OptimisticConflictError {
    const lastRev = this.findLastRevisionForEntity(op.entity_type, op.entity_id, stagedRevisions);
    const serverEntity = existing.deleted_at === null ? getRowPayload(existing) : null;
    return {
      kind: 'conflict',
      entity_type: op.entity_type,
      entity_id: op.entity_id,
      expected_parent_revision_id: op.expected_parent_revision_id,
      server_revision_id: existing.current_revision_id,
      server_entity: serverEntity,
      server_deleted_at: existing.deleted_at,
      last_author_name: lastRev?.author_name ?? 'Unknown editor',
      last_updated_at: existing.updated_at,
      diff: computeEntityDiff(serverEntity, op.after_json),
    };
  }

  async commitAtomicMutations(params: {
    batch_id: BatchId | null;
    author: RevisionAuthor;
    nowIso: string;
    operations: readonly AtomicMutationOp[];
    batchMetadata?: RevisionBatchInput;
  }): Promise<CommitMutationsResult> {
    if (params.operations.length === 0) {
      return {
        kind: 'committed',
        head_revision_id: await this.getHeadRevisionId(),
        revisions: [],
      };
    }

    if (params.batchMetadata !== undefined && !isChangeKind(params.batchMetadata.change_kind)) {
      throw new KinloomHttpError(
        400,
        'VALIDATION_ERROR',
        'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
      );
    }
    for (const op of params.operations) {
      if (op.change_kind !== undefined && op.change_kind !== null && !isChangeKind(op.change_kind)) {
        throw new KinloomHttpError(
          400,
          'VALIDATION_ERROR',
          'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
        );
      }
    }
    if (
      params.batch_id !== null &&
      params.batchMetadata !== undefined &&
      this.revisionBatches.has(params.batch_id)
    ) {
      throw new KinloomHttpError(
        409,
        'DUPLICATE_BATCH_ID',
        `Batch '${params.batch_id}' has already been submitted.`
      );
    }

    // Stage writes in copy-on-write overlays so optimistic-lock conflicts roll back in O(1)
    // without cloning untouched entities across the entire archive.
    const stagedEntities = new Map<string, StoredEntityRow>();
    const stagedKinship = new Map<string, StoredKinshipRow>();
    const stagedRevisions: RevisionRecord[] = [];
    const mutatedInBatch = new Set<string>();
    const defaultChangeKind = params.batchMetadata?.change_kind ?? null;
    const defaultIncludeInDigest = params.batchMetadata?.include_in_digest ?? null;

    let nextRevNum = (this.revisions[this.revisions.length - 1]?.revision_id ?? 0) + 1;

    for (const op of params.operations) {
      const key = entityCompositeKey(op.entity_type, op.entity_id);
      const existing: StoredEntityRow | StoredKinshipRow | null =
        op.entity_type === 'kinship_edge'
          ? (stagedKinship.get(op.entity_id) ?? this.kinship.get(op.entity_id) ?? null)
          : (stagedEntities.get(key) ?? this.entities.get(key) ?? null);

      const alreadyMutatedInBatch = mutatedInBatch.has(key);

      if (op.action === 'create') {
        if (existing !== null) {
          return this.buildConflict(op, existing, stagedRevisions);
        }
      } else {
        if (existing === null) {
          return {
            kind: 'conflict',
            entity_type: op.entity_type,
            entity_id: op.entity_id,
            expected_parent_revision_id: op.expected_parent_revision_id,
            server_revision_id: asRevisionId(0),
            server_entity: null,
            server_deleted_at: null,
            last_author_name: 'None',
            last_updated_at: params.nowIso,
            diff: computeEntityDiff(null, op.after_json),
          };
        }

        if (op.expected_parent_revision_id !== null) {
          if (existing.current_revision_id !== op.expected_parent_revision_id) {
            return this.buildConflict(op, existing, stagedRevisions);
          }
        } else if (!alreadyMutatedInBatch) {
          return this.buildConflict(op, existing, stagedRevisions);
        }

        if (op.action === 'update' || op.action === 'delete') {
          if (existing.deleted_at !== null) {
            return this.buildConflict(op, existing, stagedRevisions);
          }
        } else if (op.action === 'restore') {
          if (existing.deleted_at === null) {
            return this.buildConflict(op, existing, stagedRevisions);
          }
        }
      }

      const assignedRevId = asRevisionId(nextRevNum);
      nextRevNum += 1;

      const parentRevId = existing ? existing.current_revision_id : null;
      const changeKind = op.change_kind ?? defaultChangeKind ?? null;
      const includeInDigest = op.include_in_digest ?? defaultIncludeInDigest ?? null;
      const revRecord: RevisionRecord = {
        revision_id: assignedRevId,
        batch_id: params.batch_id,
        entity_type: op.entity_type,
        entity_id: op.entity_id,
        parent_revision_id: parentRevId,
        action: op.action,
        reverted_revision_id: op.reverted_revision_id ?? null,
        author_id: params.author.author_id,
        author_name: params.author.author_name,
        author_type: params.author.author_type,
        summary: op.summary,
        has_primary_source: op.has_primary_source,
        ...(changeKind !== null ? { change_kind: changeKind } : {}),
        ...(includeInDigest !== null ? { include_in_digest: includeInDigest } : {}),
        before_json: op.before_json ? cloneJsonValue(op.before_json) : null,
        after_json: op.after_json ? cloneJsonValue(op.after_json) : null,
        created_at: params.nowIso,
      };

      const isSoftDelete = op.soft_delete === true || op.action === 'delete' || op.after_json === null;

      if (op.entity_type === 'kinship_edge') {
        const nextEdge: KinshipEdge = op.after_json
          ? parseEntityPayload('kinship_edge', op.after_json)
          : (existing as StoredKinshipRow).edge;
        const nextRow: StoredKinshipRow = {
          edge_id: op.entity_id,
          edge: cloneJsonValue(nextEdge),
          current_revision_id: assignedRevId,
          deleted_at: isSoftDelete ? params.nowIso : null,
          updated_at: params.nowIso,
        };
        stagedKinship.set(op.entity_id, nextRow);
      } else {
        const prevRow = existing as StoredEntityRow | null;
        if (!op.after_json && !prevRow) {
          throw new Error(`Missing prior entity payload for ${op.entity_type}:${op.entity_id}`);
        }
        const nextData: EntityPayload = op.after_json
          ? cloneJsonValue(op.after_json)
          : cloneJsonValue((prevRow as StoredEntityRow).data);
        const nextSlug =
          op.slug !== undefined
            ? op.slug
            : typeof nextData['slug'] === 'string'
              ? nextData['slug']
              : (prevRow?.slug ?? null);
        const nextRow: StoredEntityRow = {
          entity_type: op.entity_type,
          entity_id: op.entity_id,
          slug: nextSlug,
          data: nextData,
          current_revision_id: assignedRevId,
          has_primary_source: op.has_primary_source,
          deleted_at: isSoftDelete ? params.nowIso : null,
          updated_at: params.nowIso,
        };
        stagedEntities.set(key, nextRow);
      }

      stagedRevisions.push(revRecord);
      mutatedInBatch.add(key);
    }

    for (const [key, row] of stagedEntities.entries()) {
      this.entities.set(key, row);
      if (row.entity_type === 'person') {
        this.personKeys.add(key);
      }
    }
    for (const [key, row] of stagedKinship.entries()) {
      this.kinship.set(key, row);
    }
    this.revisions.push(...stagedRevisions);

    if (params.batch_id !== null && params.batchMetadata !== undefined) {
      this.revisionBatches.set(params.batch_id, {
        batch_id: params.batch_id,
        batch_group_id: params.batchMetadata.batch_group_id ?? null,
        change_kind: params.batchMetadata.change_kind,
        title: params.batchMetadata.title,
        notes: params.batchMetadata.notes ?? null,
        include_in_digest: params.batchMetadata.include_in_digest,
        revision_count: params.operations.length,
        author_id: params.author.author_id,
        author_name: params.author.author_name,
        author_type: params.author.author_type,
        reverted_at: null,
        updated_at: null,
        updated_by: null,
        created_at: params.nowIso,
      });
    }

    return {
      kind: 'committed',
      head_revision_id: await this.getHeadRevisionId(),
      revisions: stagedRevisions.map((r) => cloneJsonValue(r)),
    };
  }

  private attachStewardReview(rev: RevisionRecord): RevisionRecord {
    const cloned = structuredClone(rev);
    const direct = this.stewardReviews.get(`revision:${rev.revision_id}`);
    const inherited = !direct && rev.batch_id ? this.stewardReviews.get(`batch:${rev.batch_id}`) : undefined;
    const resolved = direct ?? inherited;
    if (resolved) {
      cloned.review = structuredClone(resolved);
    }
    return cloned;
  }

  async listRevisions(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
  }> {
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    const filtered: RevisionRecord[] = [];
    for (let i = this.revisions.length - 1; i >= 0; i -= 1) {
      const rev = this.revisions[i];
      if (!rev) {
        continue;
      }
      if (query.cursor !== undefined && rev.revision_id >= query.cursor) {
        continue;
      }
      if (query.entity_type && rev.entity_type !== query.entity_type) {
        continue;
      }
      if (query.entity_id && rev.entity_id !== query.entity_id) {
        continue;
      }
      if (query.batch_id && rev.batch_id !== query.batch_id) {
        continue;
      }
      if (query.author_type && rev.author_type !== query.author_type) {
        continue;
      }
      if (query.change_kind && rev.change_kind !== query.change_kind) {
        continue;
      }
      if (query.from && rev.created_at < query.from) {
        continue;
      }
      if (query.to && rev.created_at > query.to) {
        continue;
      }
      filtered.push(this.attachStewardReview(rev));
      if (filtered.length > limit) {
        break;
      }
    }

    return buildRevisionPageEnvelope(filtered, limit);
  }

  async getRevisionById(revisionId: RevisionId): Promise<RevisionRecord | null> {
    const found = this.revisions.find((r) => r.revision_id === revisionId);
    return found ? this.attachStewardReview(found) : null;
  }

  async getRevisionsByBatch(batchId: BatchId): Promise<readonly RevisionRecord[]> {
    return this.revisions
      .filter((r) => r.batch_id === batchId)
      .toSorted((a, b) => a.revision_id - b.revision_id)
      .map((r) => this.attachStewardReview(r));
  }

  async listRevisionBatchesByIds(
    batchIds: readonly string[]
  ): Promise<ReadonlyMap<string, RevisionBatchMeta>> {
    const result = new Map<string, RevisionBatchMeta>();
    for (const batchId of batchIds) {
      if (!batchId || result.has(batchId)) {
        continue;
      }
      const meta = this.revisionBatches.get(batchId);
      if (meta) {
        result.set(batchId, structuredClone(meta));
      }
    }
    return result;
  }

  async updateRevisionBatchDigestMetadata(
    batchId: BatchId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null> {
    assertValidDigestChangeKind(patch.change_kind);

    const existing = this.revisionBatches.get(batchId);
    if (!existing) {
      return null;
    }

    const merged = mergeRevisionBatchDigestMetadata(existing, patch, actorId, updatedAt);

    if (existing.batch_group_id !== null) {
      for (const [id, row] of this.revisionBatches.entries()) {
        if (row.batch_group_id === existing.batch_group_id) {
          this.revisionBatches.set(id, {
            ...row,
            change_kind: merged.change_kind,
            title: merged.title,
            include_in_digest: merged.include_in_digest,
            updated_at: merged.updated_at,
            updated_by: merged.updated_by,
          });
        }
      }
    } else {
      this.revisionBatches.set(batchId, merged);
    }

    const updated = this.revisionBatches.get(batchId);
    return updated ? structuredClone(updated) : null;
  }

  async upsertStandaloneRevisionDigestOverride(
    revisionId: RevisionId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null> {
    assertValidDigestChangeKind(patch.change_kind);

    const rev = this.revisions.find((r) => r.revision_id === revisionId);
    if (!rev) {
      return null;
    }

    const overrideBatchId = standaloneRevisionOverrideBatchId(revisionId);
    const existingOverride = this.revisionBatches.get(overrideBatchId);
    const meta = buildStandaloneRevisionDigestOverrideMeta({
      revisionId,
      revision: rev,
      existingOverride,
      patch,
      actorId,
      updatedAt,
    });

    this.revisionBatches.set(meta.batch_id, meta);
    return structuredClone(meta);
  }

  async markBatchReverted(batchId: BatchId, revertedAt: string): Promise<void> {
    const existing = this.revisionBatches.get(batchId);
    if (existing) {
      this.revisionBatches.set(batchId, {
        ...existing,
        reverted_at: revertedAt,
      });
    }
  }

  async upsertStewardReview(input: {
    target_kind: StewardReviewTargetKind;
    target_id: string;
    reviewer_id: string;
    reviewer_name: string;
    note: string | null;
    reviewed_at: string;
  }): Promise<StewardReviewStamp> {
    const stamp = buildStewardReviewStamp(input);
    this.stewardReviews.set(`${stamp.target_kind}:${stamp.target_id}`, structuredClone(stamp));
    return structuredClone(stamp);
  }

  async deleteStewardReview(targetKind: StewardReviewTargetKind, targetId: string): Promise<boolean> {
    return this.stewardReviews.delete(`${targetKind}:${targetId}`);
  }
}
