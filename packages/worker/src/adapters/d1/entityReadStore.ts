import {
  type ActiveEntitiesByTypesResult,
  type ActiveEntityCountsResult,
  type ActiveKinshipEdgesResult,
  type ArchiveRawSnapshot,
  type AtomicMutationOp,
  asRevisionId,
  type BatchId,
  type Clock,
  collectLivingEventMediaUrls,
  type EntityLookupKey,
  type EntityReadStore,
  type EntitySlugLookupKey,
  type EntityType,
  entityLookupCompositeKey,
  entitySlugLookupCompositeKey,
  fastLocaleCompare,
  getMediaPersonIds,
  type KinshipEdge,
  type LinkedNarrativeMetadataRow,
  MAX_KINSHIP_OG_EDGES,
  type MediaItem,
  normalizeMediaReferencePath,
  type PrefetchedWriteContext,
  type PrivacyConfig,
  type RawEvent,
  type ReadingSourceLinkedEntitiesResult,
  type RevisionBatchDigestMetadataPatch,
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
  safeParseEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import {
  assertValidDigestChangeKind,
  buildRevisionPageEnvelope,
  buildStandaloneRevisionDigestOverrideMeta,
  buildStewardReviewStamp,
  isProjectedPersonLiving,
  mergeRevisionBatchDigestMetadata,
  prepareSlugBatchLookup,
  SystemClock,
  standaloneRevisionOverrideBatchId,
} from '@kinloom/server';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  collectReferencedPersonIdsFromMediaRows,
  evaluateMediaUrlReferenceRows,
  evaluateMediaUrlReferenceRowsByUrl,
  MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL,
  MEDIA_URL_REFERENCES_LOOKUP_SQL,
  MEDIA_URL_REFERENCES_META_SQL,
  parseMediaUrlReferenceMetaRow,
} from './mediaUrlReferences.js';
import {
  PERSON_NARRATIVE_LINKS_LOOKUP_SQL,
  PERSON_NARRATIVE_LINKS_META_SQL,
  parsePersonNarrativeLinksMetaRow,
  trimNarrativePersonId,
} from './personNarrativeLinks.js';
import {
  PERSON_PRIVACY_INDEX_META_SQL,
  PERSON_PRIVACY_LIVING_QUERY_SQL,
  parsePersonPrivacyIndexMetaRow,
} from './personPrivacyIndex.js';
import {
  PORTRAIT_MEDIA_LINKS_LOOKUP_SQL,
  PORTRAIT_MEDIA_LINKS_META_SQL,
  parsePortraitMediaLinksMetaRow,
} from './portraitMediaLinks.js';
import {
  parseReadingSourceLinksMetaRow,
  READING_SOURCE_LINKS_LOOKUP_SQL,
  READING_SOURCE_LINKS_MALFORMED_EVENT_SQL,
  READING_SOURCE_LINKS_MAPPED_EVENTS_SQL,
  READING_SOURCE_LINKS_META_SQL,
} from './readingSourceLinks.js';
import {
  mapActiveKinshipEdgeRow,
  mapEntityRow,
  mapKinshipRow,
  mapLinkedNarrativeRow,
  mapRevisionBatchRow,
  mapRevisionRow,
  type NonKinshipEntityType,
  parseDbActiveKinshipEdgeRow,
  parseDbEntityRow,
  parseDbEntityTypeCountRow,
  parseDbHeadRevisionRow,
  parseDbKinshipRow,
  parseDbLinkedNarrativeRow,
  parseDbLivingPersonDeltaRow,
  parseDbLivingPersonProjectionRow,
  parseDbRevisionBatchRow,
  parseDbRevisionRow,
} from './rowMappers.js';
import { getD1SchemaCapability, setD1SchemaCapability } from './schemaCapabilities.js';
import {
  chunkJsonArray,
  extractErrorMessages,
  isMissingChangesetSchemaError,
  isMissingMediaUrlReferencesSchemaError,
  isMissingPersonNarrativeLinksSchemaError,
  isMissingPersonPrivacyIndexSchemaError,
  isMissingPortraitMediaLinksSchemaError,
  isMissingReadingSourceLinksSchemaError,
  prepareD1Statement,
} from './sqlHelpers.js';

interface CachedLivingPeopleState {
  headRevisionId: number;
  referenceYear: number;
  privacyKey: string;
  livingIds: Set<string>;
}

interface CachedLivingMediaUrlState {
  headRevisionId: number;
  livingIdsKey: string;
  livingMediaUrls: Set<string>;
}

interface CachedActiveKinshipEdgesState {
  headRevisionId: number;
  edges: readonly KinshipEdge[];
}

const MAX_INCREMENTAL_LIVING_REVISIONS = 500;
const MEDIA_REFS_NEGATIVE_RECHECK_MS = 15_000;
const livingPeopleCaches = new WeakMap<D1Database, CachedLivingPeopleState>();
const livingMediaUrlCaches = new WeakMap<D1Database, CachedLivingMediaUrlState>();
const activeKinshipEdgesCaches = new WeakMap<D1Database, CachedActiveKinshipEdgesState>();
const mediaRefsUnavailableUntilMs = new WeakMap<D1Database, number>();
const portraitLinksUnavailableUntilMs = new WeakMap<D1Database, number>();
const readingSourceLinksUnavailableUntilMs = new WeakMap<D1Database, number>();
const personNarrativeLinksUnavailableUntilMs = new WeakMap<D1Database, number>();

function buildLivingIdsCacheKey(livingPersonIds: ReadonlySet<string>): string {
  return [...livingPersonIds].toSorted().join('\0');
}

function addNormalizedMediaUrl(target: Set<string>, raw: unknown): void {
  const normalized = normalizeMediaReferencePath(raw);
  if (normalized !== null) {
    target.add(normalized);
  }
}

function addMediaPayloadUrls(target: Set<string>, payload: Record<string, unknown>): void {
  addNormalizedMediaUrl(target, payload['file']);
  addNormalizedMediaUrl(target, payload['thumb_file']);
  addNormalizedMediaUrl(target, payload['poster_url']);
  addNormalizedMediaUrl(target, payload['transcript_url']);
}

function parseJsonRecord(rawJson: unknown): Record<string, unknown> | null {
  if (typeof rawJson !== 'string') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // Malformed JSON string cannot be parsed to extract a URL; ignore.
    return null;
  }
}

const HEAD_REV_SQL = 'SELECT COALESCE(MAX(revision_id), 0) AS head_revision_id FROM revisions';
const LIVING_DELTA_SQL = `WITH delta_revs AS MATERIALIZED (
  SELECT entity_id
    FROM revisions
   WHERE entity_type = 'person' AND revision_id > ?
)
SELECT r.entity_id AS entity_id,
       e.entity_id AS active_entity_id,
       e.deleted_at AS deleted_at,
       json_extract(e.data_json, '$.is_living') AS is_living,
       json_extract(e.data_json, '$.birth_edtf') AS birth_edtf,
       json_extract(e.data_json, '$.death_edtf') AS death_edtf
  FROM (
    SELECT DISTINCT entity_id
      FROM delta_revs
  ) AS r
  LEFT JOIN entities AS e
    ON e.entity_type = 'person' AND e.entity_id = r.entity_id`;
const LIVING_FULL_SQL = `SELECT entity_id,
        json_extract(data_json, '$.is_living') AS is_living,
        json_extract(data_json, '$.birth_edtf') AS birth_edtf,
        json_extract(data_json, '$.death_edtf') AS death_edtf
   FROM entities
   WHERE entity_type = 'person' AND deleted_at IS NULL`;
const LIVING_BY_IDS_SQL = `SELECT e.entity_id,
        json_extract(e.data_json, '$.is_living') AS is_living,
        json_extract(e.data_json, '$.birth_edtf') AS birth_edtf,
        json_extract(e.data_json, '$.death_edtf') AS death_edtf
   FROM json_each(?) AS ids
   JOIN entities AS e
     ON e.entity_type = 'person'
    AND e.entity_id = ids.value
    AND e.deleted_at IS NULL`;

const REVISION_BASE_SELECT = `SELECT revision_id, batch_id, entity_type, entity_id, parent_revision_id, action,
                reverted_revision_id, author_id, author_name, author_type,
                summary, has_primary_source, change_kind, include_in_digest,
                before_json, after_json, created_at
         FROM revisions`;

const REVISION_BASE_LEGACY_SELECT = `SELECT revision_id, batch_id, entity_type, entity_id, parent_revision_id, action,
                reverted_revision_id, author_id, author_name, author_type,
                summary, has_primary_source, before_json, after_json, created_at
         FROM revisions`;

const REVISION_WITH_REVIEW_SELECT = `SELECT r.revision_id, r.batch_id, r.entity_type, r.entity_id, r.parent_revision_id, r.action,
                r.reverted_revision_id, r.author_id, r.author_name, r.author_type,
                r.summary, r.has_primary_source, r.change_kind, r.include_in_digest,
                r.before_json, r.after_json, r.created_at,
                COALESCE(sr_rev.target_kind, sr_batch.target_kind) AS review_target_kind,
                COALESCE(sr_rev.target_id, sr_batch.target_id) AS review_target_id,
                COALESCE(sr_rev.reviewer_id, sr_batch.reviewer_id) AS review_reviewer_id,
                COALESCE(sr_rev.reviewer_name, sr_batch.reviewer_name) AS review_reviewer_name,
                CASE WHEN sr_rev.target_id IS NOT NULL THEN sr_rev.note ELSE sr_batch.note END AS review_note,
                COALESCE(sr_rev.reviewed_at, sr_batch.reviewed_at) AS review_reviewed_at
         FROM revisions AS r
         LEFT JOIN steward_reviews AS sr_rev
           ON sr_rev.target_kind = 'revision' AND sr_rev.target_id = CAST(r.revision_id AS TEXT)
         LEFT JOIN steward_reviews AS sr_batch
           ON sr_batch.target_kind = 'batch' AND sr_batch.target_id = r.batch_id`;

const REVISION_WITH_REVIEW_LEGACY_SELECT = `SELECT r.revision_id, r.batch_id, r.entity_type, r.entity_id, r.parent_revision_id, r.action,
                r.reverted_revision_id, r.author_id, r.author_name, r.author_type,
                r.summary, r.has_primary_source, r.before_json, r.after_json, r.created_at,
                COALESCE(sr_rev.target_kind, sr_batch.target_kind) AS review_target_kind,
                COALESCE(sr_rev.target_id, sr_batch.target_id) AS review_target_id,
                COALESCE(sr_rev.reviewer_id, sr_batch.reviewer_id) AS review_reviewer_id,
                COALESCE(sr_rev.reviewer_name, sr_batch.reviewer_name) AS review_reviewer_name,
                CASE WHEN sr_rev.target_id IS NOT NULL THEN sr_rev.note ELSE sr_batch.note END AS review_note,
                COALESCE(sr_rev.reviewed_at, sr_batch.reviewed_at) AS review_reviewed_at
         FROM revisions AS r
         LEFT JOIN steward_reviews AS sr_rev
           ON sr_rev.target_kind = 'revision' AND sr_rev.target_id = CAST(r.revision_id AS TEXT)
         LEFT JOIN steward_reviews AS sr_batch
           ON sr_batch.target_kind = 'batch' AND sr_batch.target_id = r.batch_id`;

const REVISION_BATCH_SELECT = `SELECT batch_id, batch_group_id, change_kind, title, notes,
                include_in_digest, revision_count, author_id, author_name, author_type,
                reverted_at, updated_at, updated_by, created_at
         FROM revision_batches`;

const BATCH_ID_EXISTS_SQL = 'SELECT 1 AS found FROM revision_batches WHERE batch_id = ? LIMIT 1';

const ENTITIES_BY_ACTIVE_SLUG_BATCH_SQL = `SELECT e.entity_type, e.entity_id, e.slug, e.data_json, e.current_revision_id,
          e.has_primary_source, e.deleted_at, e.updated_at
     FROM json_each(?) AS k
     JOIN entities AS e
       ON e.entity_type = json_extract(k.value, '$[0]')
      AND e.slug = json_extract(k.value, '$[1]')
    WHERE e.slug IS NOT NULL AND e.deleted_at IS NULL`;

const ENTITIES_BY_ACTIVE_ID_BATCH_SQL = `SELECT e.entity_type, e.entity_id, e.slug, e.data_json, e.current_revision_id,
          e.has_primary_source, e.deleted_at, e.updated_at
     FROM json_each(?) AS k
     JOIN entities AS e
       ON e.entity_type = json_extract(k.value, '$[0]')
      AND e.entity_id = json_extract(k.value, '$[1]')
    WHERE e.deleted_at IS NULL`;

function isSlugLookupEntityType(value: EntityType): value is SlugLookupEntityType {
  return value === 'person' || value === 'place' || value === 'narrative';
}

function isMissingStewardReviewsTableError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return lower.includes('no such table') && lower.includes('steward_reviews');
  });
}

export class D1EntityReadStore implements EntityReadStore, RevisionLogStore {
  private readonly clock: Clock;
  private readonly privacyKey: string;

  constructor(
    private readonly db: D1Database,
    private readonly privacyConfig?: Partial<PrivacyConfig>,
    clock?: Clock
  ) {
    this.clock = clock ?? new SystemClock();
    this.privacyKey = JSON.stringify(privacyConfig ?? null);
  }

  private async executeRevisionQueryWithFallback<T>(
    run: (selectSql: string) => Promise<T>,
    onMissingRequiredChangeset?: () => T
  ): Promise<T> {
    let stewardReviews = getD1SchemaCapability(this.db, 'stewardReviews');
    let changesetSchema = getD1SchemaCapability(this.db, 'changesetSchema');

    if (onMissingRequiredChangeset !== undefined && changesetSchema === false) {
      return onMissingRequiredChangeset();
    }

    for (;;) {
      const useReviews = stewardReviews !== false;
      const useChangeset = changesetSchema !== false;
      const selectSql = useReviews
        ? useChangeset
          ? REVISION_WITH_REVIEW_SELECT
          : REVISION_WITH_REVIEW_LEGACY_SELECT
        : useChangeset
          ? REVISION_BASE_SELECT
          : REVISION_BASE_LEGACY_SELECT;

      try {
        const result = await run(selectSql);
        if (useReviews && stewardReviews === undefined) {
          setD1SchemaCapability(this.db, 'stewardReviews', true);
        }
        if (useChangeset && changesetSchema === undefined) {
          setD1SchemaCapability(this.db, 'changesetSchema', true);
        }
        return result;
      } catch (error) {
        if (useChangeset && isMissingChangesetSchemaError(error)) {
          changesetSchema = false;
          setD1SchemaCapability(this.db, 'changesetSchema', false);
          if (onMissingRequiredChangeset !== undefined) {
            return onMissingRequiredChangeset();
          }
          continue;
        }
        if (useReviews && isMissingStewardReviewsTableError(error)) {
          stewardReviews = false;
          setD1SchemaCapability(this.db, 'stewardReviews', false);
          continue;
        }
        throw error;
      }
    }
  }

  private async queryRevisionRowsWithFallback(
    suffixSql: string,
    bindings: readonly unknown[],
    options?: { readonly requiresChangesetColumn?: boolean }
  ): Promise<unknown[]> {
    return this.executeRevisionQueryWithFallback(
      async (selectSql) =>
        (
          await prepareD1Statement(this.db, `${selectSql}\n${suffixSql}`)
            .bind(...bindings)
            .all<unknown>()
        ).results,
      options?.requiresChangesetColumn ? () => [] : undefined
    );
  }

  private async querySingleRevisionRowWithFallback(
    suffixSql: string,
    bindings: readonly unknown[]
  ): Promise<unknown> {
    return this.executeRevisionQueryWithFallback((selectSql) =>
      prepareD1Statement(this.db, `${selectSql}\n${suffixSql}`)
        .bind(...bindings)
        .first<unknown>()
    );
  }

  private buildEntityLookupBatchStatements(
    keys: readonly EntityLookupKey[],
    result: Map<string, StoredEntityRecord | null>,
    statements: D1PreparedStatement[],
    statementKinds: Array<'kinship_edge' | 'entity'>
  ): void {
    const entityPairs: Array<[NonKinshipEntityType, string]> = [];
    const kinshipIds: string[] = [];
    for (const key of keys) {
      const composite = entityLookupCompositeKey(key.entityType, key.entityId);
      if (result.has(composite)) {
        continue;
      }
      result.set(composite, null);
      if (key.entityType === 'kinship_edge') {
        kinshipIds.push(key.entityId);
      } else {
        entityPairs.push([key.entityType, key.entityId]);
      }
    }

    for (const pairsJson of chunkJsonArray(entityPairs)) {
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT e.entity_type, e.entity_id, e.slug, e.data_json, e.current_revision_id,
                    e.has_primary_source, e.deleted_at, e.updated_at
             FROM json_each(?) AS k
             JOIN entities AS e
               ON e.entity_type = json_extract(k.value, '$[0]')
              AND e.entity_id = json_extract(k.value, '$[1]')`
        ).bind(pairsJson)
      );
      statementKinds.push('entity');
    }

    for (const idsJson of chunkJsonArray(kinshipIds)) {
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT edge_id, from_person_id, to_person_id, relation, family_xref,
                    current_revision_id, deleted_at, updated_at
             FROM kinship_edges
             WHERE edge_id IN (SELECT value FROM json_each(?))`
        ).bind(idsJson)
      );
      statementKinds.push('kinship_edge');
    }
  }

  private applyLivingDeltaRows(
    cached: CachedLivingPeopleState,
    rawRows: readonly unknown[],
    referenceYear: number
  ): void {
    for (let i = 0; i < rawRows.length; i += 1) {
      const row = parseDbLivingPersonDeltaRow(rawRows[i]);
      if (row.active_entity_id === null || row.deleted_at !== null) {
        cached.livingIds.delete(row.entity_id);
        continue;
      }
      const isLiving = isProjectedPersonLiving(row, this.privacyConfig, referenceYear);
      if (isLiving) {
        cached.livingIds.add(row.entity_id);
      } else {
        cached.livingIds.delete(row.entity_id);
      }
    }
  }

  private collectLivingPersonIdsFromRows(rawRows: readonly unknown[], referenceYear: number): Set<string> {
    const living = new Set<string>();
    for (let i = 0; i < rawRows.length; i += 1) {
      const row = parseDbLivingPersonProjectionRow(rawRows[i]);
      if (isProjectedPersonLiving(row, this.privacyConfig, referenceYear)) {
        living.add(row.entity_id);
      }
    }
    return living;
  }

  notifyCommittedMutations(operations: readonly AtomicMutationOp[], headRevisionId: RevisionId): void {
    const cachedEdges = activeKinshipEdgesCaches.get(this.db);
    if (cachedEdges) {
      const hasKinshipOp = operations.some((op) => op.entity_type === 'kinship_edge');
      if (hasKinshipOp || headRevisionId !== cachedEdges.headRevisionId + operations.length) {
        activeKinshipEdgesCaches.delete(this.db);
      } else {
        cachedEdges.headRevisionId = headRevisionId;
      }
    }

    const referenceYear = this.clock.currentYear();
    const cached = livingPeopleCaches.get(this.db);
    if (
      !cached ||
      cached.referenceYear !== referenceYear ||
      cached.privacyKey !== this.privacyKey ||
      headRevisionId !== cached.headRevisionId + operations.length
    ) {
      return;
    }
    for (const op of operations) {
      if (op.entity_type !== 'person') {
        continue;
      }
      if (op.soft_delete === true || op.action === 'delete' || op.after_json === null) {
        cached.livingIds.delete(op.entity_id);
        continue;
      }
      const isLiving = isProjectedPersonLiving(op.after_json, this.privacyConfig, referenceYear);
      if (isLiving) {
        cached.livingIds.add(op.entity_id);
      } else {
        cached.livingIds.delete(op.entity_id);
      }
    }
    cached.headRevisionId = headRevisionId;
  }

  getCacheIdentity(): object {
    return this.db;
  }

  async getHeadRevisionId(): Promise<RevisionId> {
    const rawRow = await prepareD1Statement(this.db, HEAD_REV_SQL).first<unknown>();
    const row = rawRow !== null ? parseDbHeadRevisionRow(rawRow) : null;
    return asRevisionId(row?.head_revision_id ?? 0);
  }

  async getEntity(entityType: EntityType, entityId: string): Promise<StoredEntityRecord | null> {
    if (entityType === 'kinship_edge') {
      const rawRow = await prepareD1Statement(
        this.db,
        `SELECT edge_id, from_person_id, to_person_id, relation, family_xref,
                  current_revision_id, deleted_at, updated_at
           FROM kinship_edges
           WHERE edge_id = ?`
      )
        .bind(entityId)
        .first<unknown>();
      return rawRow !== null ? mapKinshipRow(parseDbKinshipRow(rawRow)) : null;
    }

    const rawRow = await prepareD1Statement(
      this.db,
      `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                has_primary_source, deleted_at, updated_at
         FROM entities
         WHERE entity_type = ? AND entity_id = ?`
    )
      .bind(entityType, entityId)
      .first<unknown>();
    return rawRow !== null ? mapEntityRow(parseDbEntityRow(rawRow)) : null;
  }

  async getEntityBySlug(
    entityType: 'person' | 'place' | 'narrative',
    slugOrId: string
  ): Promise<StoredEntityRow | null> {
    const rawRow = await prepareD1Statement(
      this.db,
      `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
              has_primary_source, deleted_at, updated_at
         FROM (
           SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                  has_primary_source, deleted_at, updated_at, 0 AS match_rank
             FROM entities
            WHERE entity_type = ? AND slug = ? AND deleted_at IS NULL
           UNION ALL
           SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                  has_primary_source, deleted_at, updated_at, 1 AS match_rank
             FROM entities
            WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL
         )
        ORDER BY match_rank ASC
        LIMIT 1`
    )
      .bind(entityType, slugOrId, entityType, slugOrId)
      .first<unknown>();
    return rawRow !== null ? mapEntityRow(parseDbEntityRow(rawRow)) : null;
  }

  async getEntitiesBySlugsBatch(
    keys: readonly EntitySlugLookupKey[]
  ): Promise<Map<string, StoredEntityRow | null>> {
    const { result, uniqueKeys } = prepareSlugBatchLookup(keys);
    if (uniqueKeys.length === 0) {
      return result;
    }

    const pairs: Array<[SlugLookupEntityType, string]> = uniqueKeys.map((key) => [
      key.entityType,
      key.slugOrId,
    ]);

    const statements: D1PreparedStatement[] = [];
    const statementKinds: Array<'slug' | 'id'> = [];
    for (const pairsJson of chunkJsonArray(pairs)) {
      statements.push(prepareD1Statement(this.db, ENTITIES_BY_ACTIVE_SLUG_BATCH_SQL).bind(pairsJson));
      statementKinds.push('slug');
      statements.push(prepareD1Statement(this.db, ENTITIES_BY_ACTIVE_ID_BATCH_SQL).bind(pairsJson));
      statementKinds.push('id');
    }

    const batchResults = await this.db.batch(statements);
    // Apply all active slug matches before active entity_id fallbacks for deterministic parity with getEntityBySlug.
    for (const targetKind of ['slug', 'id'] as const) {
      for (let i = 0; i < batchResults.length; i += 1) {
        if (statementKinds[i] !== targetKind) {
          continue;
        }
        const rawRows = batchResults[i]?.results ?? [];
        for (let j = 0; j < rawRows.length; j += 1) {
          const mapped = mapEntityRow(parseDbEntityRow(rawRows[j]));
          if (!isSlugLookupEntityType(mapped.entity_type)) {
            continue;
          }
          const lookupToken = targetKind === 'slug' ? mapped.slug : mapped.entity_id;
          if (lookupToken === null) {
            continue;
          }
          const composite = entitySlugLookupCompositeKey(mapped.entity_type, lookupToken);
          if (result.has(composite) && result.get(composite) === null) {
            result.set(composite, mapped);
          }
        }
      }
    }

    return result;
  }

  async getEntitiesBatch(keys: readonly EntityLookupKey[]): Promise<Map<string, StoredEntityRecord | null>> {
    const result = new Map<string, StoredEntityRecord | null>();
    if (keys.length === 0) {
      return result;
    }

    const statements: D1PreparedStatement[] = [];
    const statementKinds: Array<'kinship_edge' | 'entity'> = [];
    this.buildEntityLookupBatchStatements(keys, result, statements, statementKinds);

    const batchResults = await this.db.batch(statements);
    for (let i = 0; i < batchResults.length; i += 1) {
      const kind = statementKinds[i];
      const rawRows = batchResults[i]?.results ?? [];
      if (kind === 'kinship_edge') {
        for (let j = 0; j < rawRows.length; j += 1) {
          const mapped = mapKinshipRow(parseDbKinshipRow(rawRows[j]));
          result.set(entityLookupCompositeKey('kinship_edge', mapped.edge_id), mapped);
        }
      } else {
        for (let j = 0; j < rawRows.length; j += 1) {
          const mapped = mapEntityRow(parseDbEntityRow(rawRows[j]));
          result.set(entityLookupCompositeKey(mapped.entity_type, mapped.entity_id), mapped);
        }
      }
    }

    return result;
  }

  async prefetchWriteContext(
    keys: readonly EntityLookupKey[],
    options?: { readonly checkBatchId?: BatchId; readonly includeLivingIds?: boolean }
  ): Promise<PrefetchedWriteContext> {
    const includeLivingIds = options?.includeLivingIds !== false;
    const referenceYear = this.clock.currentYear();
    const cached = livingPeopleCaches.get(this.db);
    const hasWarmLivingCache =
      cached !== undefined &&
      cached.referenceYear === referenceYear &&
      cached.privacyKey === this.privacyKey &&
      cached.headRevisionId > 0;

    const entities = new Map<string, StoredEntityRecord | null>();
    const statements: D1PreparedStatement[] = [prepareD1Statement(this.db, HEAD_REV_SQL)];
    const statementKinds: Array<'kinship_edge' | 'entity'> = [];

    if (includeLivingIds) {
      if (hasWarmLivingCache) {
        statements.push(prepareD1Statement(this.db, LIVING_DELTA_SQL).bind(cached.headRevisionId));
      } else {
        statements.push(prepareD1Statement(this.db, LIVING_FULL_SQL));
      }
    }
    const entityResultsOffset = includeLivingIds ? 2 : 1;

    this.buildEntityLookupBatchStatements(keys, entities, statements, statementKinds);

    const checkBatchId = options?.checkBatchId;
    let batchCheckIndex: number | null = null;
    let batchIdExists: boolean | undefined;

    if (checkBatchId !== undefined) {
      if (getD1SchemaCapability(this.db, 'changesetSchema') === false) {
        batchIdExists = false;
      } else {
        batchCheckIndex = statements.length;
        statements.push(prepareD1Statement(this.db, BATCH_ID_EXISTS_SQL).bind(checkBatchId));
      }
    }

    let batchResults: Awaited<ReturnType<D1Database['batch']>>;
    try {
      batchResults = await this.db.batch(statements);
      if (batchCheckIndex !== null) {
        batchIdExists = (batchResults[batchCheckIndex]?.results?.length ?? 0) > 0;
      }
    } catch (error) {
      if (batchCheckIndex !== null && isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        batchResults = await this.db.batch(statements.slice(0, batchCheckIndex));
        batchIdExists = false;
      } else {
        throw error;
      }
    }

    const headRaw = batchResults[0]?.results[0];
    const headRevNum = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;
    const headRevisionId = asRevisionId(headRevNum);

    for (let i = 0; i < statementKinds.length; i += 1) {
      const kind = statementKinds[i];
      const rawRows = batchResults[i + entityResultsOffset]?.results ?? [];
      if (kind === 'kinship_edge') {
        for (let j = 0; j < rawRows.length; j += 1) {
          const mapped = mapKinshipRow(parseDbKinshipRow(rawRows[j]));
          entities.set(entityLookupCompositeKey('kinship_edge', mapped.edge_id), mapped);
        }
      } else {
        for (let j = 0; j < rawRows.length; j += 1) {
          const mapped = mapEntityRow(parseDbEntityRow(rawRows[j]));
          entities.set(entityLookupCompositeKey(mapped.entity_type, mapped.entity_id), mapped);
        }
      }
    }

    let livingPersonIds: ReadonlySet<string>;
    if (!includeLivingIds) {
      livingPersonIds = new Set<string>();
    } else if (hasWarmLivingCache && headRevNum >= cached.headRevisionId) {
      const deltaRows = batchResults[1]?.results ?? [];
      if (deltaRows.length > 0) {
        this.applyLivingDeltaRows(cached, deltaRows, referenceYear);
      }
      cached.headRevisionId = headRevNum;
      livingPersonIds = new Set(cached.livingIds);
    } else if (!hasWarmLivingCache) {
      const living = this.collectLivingPersonIdsFromRows(batchResults[1]?.results ?? [], referenceYear);
      if (headRevNum > 0) {
        livingPeopleCaches.set(this.db, {
          headRevisionId: headRevNum,
          referenceYear,
          privacyKey: this.privacyKey,
          livingIds: new Set(living),
        });
      }
      livingPersonIds = living;
    } else {
      livingPeopleCaches.delete(this.db);
      livingPersonIds = await this.getLivingPersonIds();
    }

    return {
      headRevisionId,
      livingPersonIds,
      entities,
      ...(batchIdExists !== undefined ? { batchIdExists } : {}),
    };
  }

  async loadPersonPrivacySlices(): Promise<{
    readonly head_revision_id: RevisionId;
    readonly people: ReadonlyArray<{
      readonly id: string;
      readonly is_living: boolean;
      readonly birth_edtf: string;
      readonly death_edtf: string;
      readonly full_name: string;
      readonly given_name: string;
      readonly surname: string;
      readonly alt_names: string[];
    }>;
  }> {
    const referenceYear = this.clock.currentYear();
    const [headRes, rowsRes] = await this.db.batch([
      prepareD1Statement(this.db, HEAD_REV_SQL),
      prepareD1Statement(
        this.db,
        `SELECT entity_id,
                json_extract(data_json, '$.is_living') AS is_living,
                json_extract(data_json, '$.birth_edtf') AS birth_edtf,
                json_extract(data_json, '$.death_edtf') AS death_edtf,
                json_extract(data_json, '$.full_name') AS full_name,
                json_extract(data_json, '$.given_name') AS given_name,
                json_extract(data_json, '$.surname') AS surname,
                json_extract(data_json, '$.alt_names') AS alt_names
           FROM entities
          WHERE entity_type = 'person' AND deleted_at IS NULL`
      ),
    ]);
    const headRaw = headRes?.results[0];
    const headRevNum = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;
    const headRevisionId = asRevisionId(headRevNum);
    const rawRows = rowsRes?.results ?? [];
    const people: Array<{
      readonly id: string;
      readonly is_living: boolean;
      readonly birth_edtf: string;
      readonly death_edtf: string;
      readonly full_name: string;
      readonly given_name: string;
      readonly surname: string;
      readonly alt_names: string[];
    }> = [];
    const living = new Set<string>();

    for (let i = 0; i < rawRows.length; i += 1) {
      const row = rawRows[i];
      if (!row || typeof row !== 'object') {
        continue;
      }
      const rec = row as Record<string, unknown>;
      const id = typeof rec['entity_id'] === 'string' ? rec['entity_id'] : '';
      if (!id) {
        continue;
      }
      const isLivingVal = rec['is_living'];
      const isLivingFlag = isLivingVal === true || isLivingVal === 1 || isLivingVal === 'true';
      const birthEdtf =
        typeof rec['birth_edtf'] === 'string'
          ? rec['birth_edtf']
          : typeof rec['birth_edtf'] === 'number'
            ? String(rec['birth_edtf'])
            : '';
      const deathEdtf =
        typeof rec['death_edtf'] === 'string'
          ? rec['death_edtf']
          : typeof rec['death_edtf'] === 'number'
            ? String(rec['death_edtf'])
            : '';
      const fullName = typeof rec['full_name'] === 'string' ? rec['full_name'] : '';
      const givenName = typeof rec['given_name'] === 'string' ? rec['given_name'] : '';
      const surname = typeof rec['surname'] === 'string' ? rec['surname'] : '';
      let altNames: string[] = [];
      const rawAlt = rec['alt_names'];
      if (typeof rawAlt === 'string' && rawAlt.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(rawAlt);
          if (Array.isArray(parsed)) {
            altNames = parsed.filter((v): v is string => typeof v === 'string');
          }
        } catch {
          altNames = [];
        }
      } else if (Array.isArray(rawAlt)) {
        altNames = rawAlt.filter((v): v is string => typeof v === 'string');
      }

      if (
        isProjectedPersonLiving(
          {
            is_living: isLivingFlag,
            birth_edtf: birthEdtf,
            death_edtf: deathEdtf,
          },
          this.privacyConfig,
          referenceYear
        )
      ) {
        living.add(id);
      }

      people.push({
        id,
        is_living: isLivingFlag,
        birth_edtf: birthEdtf,
        death_edtf: deathEdtf,
        full_name: fullName,
        given_name: givenName,
        surname,
        alt_names: altNames,
      });
    }

    if (headRevNum > 0) {
      livingPeopleCaches.set(this.db, {
        headRevisionId: headRevNum,
        referenceYear,
        privacyKey: this.privacyKey,
        livingIds: living,
      });
    }

    return {
      head_revision_id: headRevisionId,
      people,
    };
  }

  async getLivingPersonIds(): Promise<ReadonlySet<string>> {
    const referenceYear = this.clock.currentYear();
    const cached = livingPeopleCaches.get(this.db);

    if (cached && cached.referenceYear === referenceYear && cached.privacyKey === this.privacyKey) {
      const headRev = await this.getHeadRevisionId();
      if (headRev > 0) {
        if (headRev === cached.headRevisionId) {
          return new Set(cached.livingIds);
        }
        if (
          headRev > cached.headRevisionId &&
          headRev - cached.headRevisionId <= MAX_INCREMENTAL_LIVING_REVISIONS
        ) {
          const delta = await prepareD1Statement(this.db, LIVING_DELTA_SQL)
            .bind(cached.headRevisionId)
            .all<unknown>();
          this.applyLivingDeltaRows(cached, delta.results, referenceYear);
          cached.headRevisionId = headRev;
          return new Set(cached.livingIds);
        }
      }
    }

    // Execute cold loads independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
    const privacyIndexCap = getD1SchemaCapability(this.db, 'personPrivacyIndex');
    if (privacyIndexCap !== false) {
      const cutoffYear = referenceYear - (this.privacyConfig?.livingCutoffYears ?? 100);
      const checkMeta = privacyIndexCap !== true;
      const stmts: D1PreparedStatement[] = [
        prepareD1Statement(this.db, PERSON_PRIVACY_LIVING_QUERY_SQL).bind(cutoffYear),
        prepareD1Statement(this.db, HEAD_REV_SQL),
      ];
      if (checkMeta) {
        stmts.push(prepareD1Statement(this.db, PERSON_PRIVACY_INDEX_META_SQL));
      }
      try {
        const batchRes = await this.db.batch(stmts);
        let indexReady = !checkMeta;
        if (checkMeta) {
          const meta = parsePersonPrivacyIndexMetaRow(batchRes[2]?.results?.[0] ?? null);
          if (meta?.backfillComplete) {
            setD1SchemaCapability(this.db, 'personPrivacyIndex', true);
            setD1SchemaCapability(this.db, 'personPrivacyIndexTable', true);
            indexReady = true;
          } else {
            setD1SchemaCapability(this.db, 'personPrivacyIndex', false);
            if (meta !== null) {
              setD1SchemaCapability(this.db, 'personPrivacyIndexTable', true);
            }
          }
        }
        if (indexReady) {
          const living = new Set<string>();
          const rows = batchRes[0]?.results ?? [];
          for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i] as { entity_id?: unknown } | undefined;
            if (typeof row?.entity_id === 'string' && row.entity_id.length > 0) {
              living.add(row.entity_id);
            }
          }
          const headRaw = batchRes[1]?.results?.[0];
          const headRev = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;
          if (headRev > 0) {
            livingPeopleCaches.set(this.db, {
              headRevisionId: headRev,
              referenceYear,
              privacyKey: this.privacyKey,
              livingIds: new Set(living),
            });
          }
          return living;
        }
      } catch (error) {
        if (isMissingPersonPrivacyIndexSchemaError(error)) {
          setD1SchemaCapability(this.db, 'personPrivacyIndex', false);
          setD1SchemaCapability(this.db, 'personPrivacyIndexTable', false);
        } else {
          throw error;
        }
      }
    }

    const [peopleRes, headRes] = await this.db.batch([
      prepareD1Statement(this.db, LIVING_FULL_SQL),
      prepareD1Statement(this.db, HEAD_REV_SQL),
    ]);

    const living = this.collectLivingPersonIdsFromRows(peopleRes?.results ?? [], referenceYear);

    const headRaw = headRes?.results[0];
    const headRev = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;
    if (headRev > 0) {
      livingPeopleCaches.set(this.db, {
        headRevisionId: headRev,
        referenceYear,
        privacyKey: this.privacyKey,
        livingIds: new Set(living),
      });
    }

    return living;
  }

  async isMediaUrlLinkedToLiving(mediaUrl: string): Promise<boolean> {
    const canonicalUrl = normalizeMediaReferencePath(mediaUrl);
    if (!canonicalUrl) {
      return false;
    }

    const mediaRefsCap = getD1SchemaCapability(this.db, 'mediaUrlReferences');
    if (mediaRefsCap !== true && (mediaRefsUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      const livingPersonIds = await this.getLivingPersonIds();
      if (livingPersonIds.size === 0) {
        return false;
      }
      return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
    }

    const referenceYear = this.clock.currentYear();
    const cached = livingPeopleCaches.get(this.db);
    const hasWarmLivingCache =
      cached !== undefined &&
      cached.referenceYear === referenceYear &&
      cached.privacyKey === this.privacyKey &&
      cached.headRevisionId > 0;
    const checkMeta = mediaRefsCap !== true;

    // Cold-isolate fast path: look up ONLY the indexed media_url_references rows for this URL
    // before touching the `entities` table, preventing a 25x full-table LIVING_FULL_SQL thundering
    // herd when a gallery/directory page loads portraits concurrently on a fresh isolate.
    if (!hasWarmLivingCache) {
      const coldStatements: D1PreparedStatement[] = [
        prepareD1Statement(this.db, MEDIA_URL_REFERENCES_LOOKUP_SQL).bind(canonicalUrl),
      ];
      if (checkMeta) {
        coldStatements.push(prepareD1Statement(this.db, MEDIA_URL_REFERENCES_META_SQL));
      }

      let coldResults: Awaited<ReturnType<D1Database['batch']>>;
      try {
        coldResults = await this.db.batch(coldStatements);
      } catch (error) {
        if (isMissingMediaUrlReferencesSchemaError(error)) {
          mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
          const livingPersonIds = await this.getLivingPersonIds();
          if (livingPersonIds.size === 0) {
            return false;
          }
          return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
        }
        throw error;
      }

      if (checkMeta) {
        const meta = parseMediaUrlReferenceMetaRow(coldResults[1]?.results[0] ?? null);
        if (meta?.backfillComplete) {
          mediaRefsUnavailableUntilMs.delete(this.db);
          setD1SchemaCapability(this.db, 'mediaUrlReferences', true);
          setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        } else {
          mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
          setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
          const livingPersonIds = await this.getLivingPersonIds();
          if (livingPersonIds.size === 0) {
            return false;
          }
          return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
        }
      }

      const refRows = coldResults[0]?.results ?? [];
      if (refRows.length === 0) {
        return false;
      }

      const collected = collectReferencedPersonIdsFromMediaRows(refRows);
      if (collected.hasMalformed) {
        const livingPersonIds = await this.getLivingPersonIds();
        return evaluateMediaUrlReferenceRows(refRows, livingPersonIds);
      }
      if (collected.personIds.length === 0) {
        return false;
      }

      // Check only the referenced person IDs via primary key (typically 1-5 rows instead of the whole archive).
      const peopleRes = await prepareD1Statement(this.db, LIVING_BY_IDS_SQL)
        .bind(JSON.stringify(collected.personIds))
        .all<unknown>();
      const matchedLivingIds = this.collectLivingPersonIdsFromRows(peopleRes.results ?? [], referenceYear);
      if (matchedLivingIds.size === 0) {
        return false;
      }
      return evaluateMediaUrlReferenceRows(refRows, matchedLivingIds);
    }

    const statements: D1PreparedStatement[] = [
      prepareD1Statement(this.db, HEAD_REV_SQL),
      prepareD1Statement(this.db, LIVING_DELTA_SQL).bind(cached.headRevisionId),
      prepareD1Statement(this.db, MEDIA_URL_REFERENCES_LOOKUP_SQL).bind(canonicalUrl),
    ];

    if (checkMeta) {
      statements.push(prepareD1Statement(this.db, MEDIA_URL_REFERENCES_META_SQL));
    }

    let batchResults: Awaited<ReturnType<D1Database['batch']>>;
    try {
      batchResults = await this.db.batch(statements);
    } catch (error) {
      if (isMissingMediaUrlReferencesSchemaError(error)) {
        // Use a short cooldown instead of permanent `false` caching so applying migration 0015 activates the index without an isolate restart.
        mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
        const livingPersonIds = await this.getLivingPersonIds();
        if (livingPersonIds.size === 0) {
          return false;
        }
        return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
      }
      throw error;
    }

    const headRaw = batchResults[0]?.results[0];
    const headRevNum = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;

    let livingPersonIds: ReadonlySet<string>;
    if (
      headRevNum >= cached.headRevisionId &&
      headRevNum - cached.headRevisionId <= MAX_INCREMENTAL_LIVING_REVISIONS
    ) {
      const deltaRows = batchResults[1]?.results ?? [];
      if (deltaRows.length > 0) {
        this.applyLivingDeltaRows(cached, deltaRows, referenceYear);
      }
      cached.headRevisionId = headRevNum;
      livingPersonIds = cached.livingIds;
    } else {
      livingPeopleCaches.delete(this.db);
      livingPersonIds = await this.getLivingPersonIds();
    }

    let useLegacyFallback = false;
    if (checkMeta) {
      const meta = parseMediaUrlReferenceMetaRow(batchResults[3]?.results[0] ?? null);
      if (meta?.backfillComplete) {
        mediaRefsUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'mediaUrlReferences', true);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
      } else {
        mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        useLegacyFallback = true;
      }
    }

    if (livingPersonIds.size === 0) {
      return false;
    }
    if (useLegacyFallback) {
      return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
    }

    const refRows = batchResults[2]?.results ?? [];
    return evaluateMediaUrlReferenceRows(refRows, livingPersonIds);
  }

  async findMediaUrlsLinkedToLiving(
    mediaUrls: readonly string[],
    providedLivingPersonIds?: ReadonlySet<string>
  ): Promise<ReadonlySet<string>> {
    const canonicalUrls: string[] = [];
    const seen = new Set<string>();
    for (const rawUrl of mediaUrls) {
      const canonical = normalizeMediaReferencePath(rawUrl);
      if (canonical && !seen.has(canonical)) {
        seen.add(canonical);
        canonicalUrls.push(canonical);
      }
    }
    if (canonicalUrls.length === 0) {
      return new Set<string>();
    }

    if (providedLivingPersonIds !== undefined) {
      return this.findMediaUrlsLinkedToLivingWithIds(canonicalUrls, providedLivingPersonIds);
    }

    const mediaRefsCap = getD1SchemaCapability(this.db, 'mediaUrlReferences');
    if (mediaRefsCap !== true && (mediaRefsUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      const livingPersonIds = await this.getLivingPersonIds();
      if (livingPersonIds.size === 0) {
        return new Set<string>();
      }
      return this.findMediaUrlsLinkedToLivingPersonLegacy(canonicalUrls, livingPersonIds);
    }

    const referenceYear = this.clock.currentYear();
    const cached = livingPeopleCaches.get(this.db);
    const hasWarmLivingCache =
      cached !== undefined &&
      cached.referenceYear === referenceYear &&
      cached.privacyKey === this.privacyKey &&
      cached.headRevisionId > 0;

    const urlChunks = chunkJsonArray(canonicalUrls);
    const statements: D1PreparedStatement[] = [
      prepareD1Statement(this.db, HEAD_REV_SQL),
      hasWarmLivingCache
        ? prepareD1Statement(this.db, LIVING_DELTA_SQL).bind(cached.headRevisionId)
        : prepareD1Statement(this.db, LIVING_FULL_SQL),
      ...urlChunks.map((chunkJson) =>
        prepareD1Statement(this.db, MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL).bind(chunkJson)
      ),
    ];

    const checkMeta = mediaRefsCap !== true;
    const metaIndex = statements.length;
    if (checkMeta) {
      statements.push(prepareD1Statement(this.db, MEDIA_URL_REFERENCES_META_SQL));
    }

    let batchResults: Awaited<ReturnType<D1Database['batch']>>;
    try {
      batchResults = await this.db.batch(statements);
    } catch (error) {
      if (isMissingMediaUrlReferencesSchemaError(error)) {
        mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
        const livingPersonIds = await this.getLivingPersonIds();
        if (livingPersonIds.size === 0) {
          return new Set<string>();
        }
        return this.findMediaUrlsLinkedToLivingPersonLegacy(canonicalUrls, livingPersonIds);
      }
      throw error;
    }

    const headRaw = batchResults[0]?.results[0];
    const headRevNum = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw).head_revision_id : 0;

    let livingPersonIds: ReadonlySet<string>;
    if (
      hasWarmLivingCache &&
      headRevNum >= cached.headRevisionId &&
      headRevNum - cached.headRevisionId <= MAX_INCREMENTAL_LIVING_REVISIONS
    ) {
      const deltaRows = batchResults[1]?.results ?? [];
      if (deltaRows.length > 0) {
        this.applyLivingDeltaRows(cached, deltaRows, referenceYear);
      }
      cached.headRevisionId = headRevNum;
      livingPersonIds = new Set(cached.livingIds);
    } else if (!hasWarmLivingCache) {
      const living = this.collectLivingPersonIdsFromRows(batchResults[1]?.results ?? [], referenceYear);
      if (headRevNum > 0) {
        livingPeopleCaches.set(this.db, {
          headRevisionId: headRevNum,
          referenceYear,
          privacyKey: this.privacyKey,
          livingIds: new Set(living),
        });
      }
      livingPersonIds = living;
    } else {
      livingPeopleCaches.delete(this.db);
      livingPersonIds = await this.getLivingPersonIds();
    }

    let useLegacyFallback = false;
    if (checkMeta) {
      const meta = parseMediaUrlReferenceMetaRow(batchResults[metaIndex]?.results[0] ?? null);
      if (meta?.backfillComplete) {
        mediaRefsUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'mediaUrlReferences', true);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
      } else {
        mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        useLegacyFallback = true;
      }
    }

    if (livingPersonIds.size === 0) {
      return new Set<string>();
    }
    if (useLegacyFallback) {
      return this.findMediaUrlsLinkedToLivingPersonLegacy(canonicalUrls, livingPersonIds);
    }

    const refRows: unknown[] = [];
    for (let i = 0; i < urlChunks.length; i += 1) {
      const rows = batchResults[2 + i]?.results;
      if (rows) {
        refRows.push(...rows);
      }
    }
    return evaluateMediaUrlReferenceRowsByUrl(refRows, livingPersonIds);
  }

  private async findMediaUrlsLinkedToLivingWithIds(
    canonicalUrls: readonly string[],
    livingPersonIds: ReadonlySet<string>
  ): Promise<ReadonlySet<string>> {
    if (livingPersonIds.size === 0 || canonicalUrls.length === 0) {
      return new Set<string>();
    }

    const mediaRefsCap = getD1SchemaCapability(this.db, 'mediaUrlReferences');
    const urlChunks = chunkJsonArray(canonicalUrls);

    if (mediaRefsCap === true) {
      mediaRefsUnavailableUntilMs.delete(this.db);
      if (urlChunks.length === 1) {
        const chunkJson = urlChunks[0];
        if (chunkJson === undefined) {
          return new Set<string>();
        }
        const lookupRes = await prepareD1Statement(this.db, MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL)
          .bind(chunkJson)
          .all<unknown>();
        return evaluateMediaUrlReferenceRowsByUrl(lookupRes.results, livingPersonIds);
      }
      const batchResults = await this.db.batch(
        urlChunks.map((chunkJson) =>
          prepareD1Statement(this.db, MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL).bind(chunkJson)
        )
      );
      const refRows: unknown[] = [];
      for (const res of batchResults) {
        if (res.results) {
          refRows.push(...res.results);
        }
      }
      return evaluateMediaUrlReferenceRowsByUrl(refRows, livingPersonIds);
    }

    if ((mediaRefsUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      return this.findMediaUrlsLinkedToLivingPersonLegacy(canonicalUrls, livingPersonIds);
    }

    try {
      const statements: D1PreparedStatement[] = [
        ...urlChunks.map((chunkJson) =>
          prepareD1Statement(this.db, MEDIA_URL_REFERENCES_BATCH_LOOKUP_SQL).bind(chunkJson)
        ),
        prepareD1Statement(this.db, MEDIA_URL_REFERENCES_META_SQL),
      ];
      const batchResults = await this.db.batch(statements);
      const meta = parseMediaUrlReferenceMetaRow(batchResults[urlChunks.length]?.results[0] ?? null);
      if (meta?.backfillComplete) {
        mediaRefsUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'mediaUrlReferences', true);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        const refRows: unknown[] = [];
        for (let i = 0; i < urlChunks.length; i += 1) {
          const rows = batchResults[i]?.results;
          if (rows) {
            refRows.push(...rows);
          }
        }
        return evaluateMediaUrlReferenceRowsByUrl(refRows, livingPersonIds);
      }
      mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
      setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
    } catch (error) {
      if (!isMissingMediaUrlReferencesSchemaError(error)) {
        throw error;
      }
      mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
    }

    return this.findMediaUrlsLinkedToLivingPersonLegacy(canonicalUrls, livingPersonIds);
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

    const mediaRefsCap = getD1SchemaCapability(this.db, 'mediaUrlReferences');
    if (mediaRefsCap === true) {
      mediaRefsUnavailableUntilMs.delete(this.db);
      const lookupRes = await prepareD1Statement(this.db, MEDIA_URL_REFERENCES_LOOKUP_SQL)
        .bind(canonicalUrl)
        .all<unknown>();
      return evaluateMediaUrlReferenceRows(lookupRes.results, livingPersonIds);
    }

    if ((mediaRefsUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
    }

    try {
      const [lookupRes, metaRes] = await this.db.batch([
        prepareD1Statement(this.db, MEDIA_URL_REFERENCES_LOOKUP_SQL).bind(canonicalUrl),
        prepareD1Statement(this.db, MEDIA_URL_REFERENCES_META_SQL),
      ]);
      const meta = parseMediaUrlReferenceMetaRow(metaRes?.results[0] ?? null);
      if (meta?.backfillComplete) {
        mediaRefsUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'mediaUrlReferences', true);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        return evaluateMediaUrlReferenceRows(lookupRes?.results ?? [], livingPersonIds);
      }
      mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
      setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
    } catch (error) {
      if (!isMissingMediaUrlReferencesSchemaError(error)) {
        throw error;
      }
      mediaRefsUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
    }

    return this.isMediaUrlLinkedToLivingPersonLegacy(canonicalUrl, livingPersonIds);
  }

  private async isMediaUrlLinkedToLivingPersonLegacy(
    canonicalUrl: string,
    livingPersonIds: ReadonlySet<string>
  ): Promise<boolean> {
    const livingMediaUrls = await this.loadLivingMediaUrlSetLegacy(livingPersonIds);
    return livingMediaUrls.has(canonicalUrl);
  }

  private async findMediaUrlsLinkedToLivingPersonLegacy(
    canonicalUrls: readonly string[],
    livingPersonIds: ReadonlySet<string>
  ): Promise<ReadonlySet<string>> {
    const livingMediaUrls = await this.loadLivingMediaUrlSetLegacy(livingPersonIds);
    const matched = new Set<string>();
    for (const url of canonicalUrls) {
      if (livingMediaUrls.has(url)) {
        matched.add(url);
      }
    }
    return matched;
  }

  private async loadLivingMediaUrlSetLegacy(
    livingPersonIds: ReadonlySet<string>
  ): Promise<ReadonlySet<string>> {
    const livingIdsKey = buildLivingIdsCacheKey(livingPersonIds);
    const headRev = await this.getHeadRevisionId();
    const cached = livingMediaUrlCaches.get(this.db);
    if (cached && headRev > 0 && cached.headRevisionId === headRev && cached.livingIdsKey === livingIdsKey) {
      return cached.livingMediaUrls;
    }

    const livingChunks = chunkJsonArray([...livingPersonIds]);
    const statements: D1PreparedStatement[] = [
      prepareD1Statement(
        this.db,
        `SELECT data_json
           FROM entities
          WHERE entity_type = 'media'`
      ),
      prepareD1Statement(
        this.db,
        `SELECT before_json, after_json
           FROM revisions
          WHERE entity_type = 'media'`
      ),
      prepareD1Statement(
        this.db,
        `SELECT data_json
           FROM entities
          WHERE entity_type = 'event'`
      ),
      prepareD1Statement(
        this.db,
        `SELECT before_json, after_json
           FROM revisions
          WHERE entity_type = 'event'`
      ),
    ];

    for (const chunkJson of livingChunks) {
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT json_extract(data_json, '$.portrait_url') AS portrait_url,
                  json_extract(data_json, '$.thumb_url') AS thumb_url
             FROM entities
            WHERE entity_type = 'person'
              AND entity_id IN (SELECT value FROM json_each(?))`
        ).bind(chunkJson)
      );
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT json_extract(before_json, '$.portrait_url') AS before_portrait,
                  json_extract(before_json, '$.thumb_url') AS before_thumb,
                  json_extract(after_json, '$.portrait_url') AS after_portrait,
                  json_extract(after_json, '$.thumb_url') AS after_thumb
             FROM revisions
            WHERE entity_type = 'person'
              AND entity_id IN (SELECT value FROM json_each(?))`
        ).bind(chunkJson)
      );
    }

    const batchResults = await this.db.batch(statements);
    const livingMediaUrls = new Set<string>();
    const mediaPayloads: Record<string, unknown>[] = [];

    for (const rawRow of batchResults[0]?.results ?? []) {
      const dataJson =
        typeof rawRow === 'object' && rawRow !== null
          ? (rawRow as { data_json?: unknown }).data_json
          : undefined;
      const parsed = parseJsonRecord(dataJson);
      if (parsed !== null) {
        mediaPayloads.push(parsed);
      }
    }

    for (const rawRow of batchResults[1]?.results ?? []) {
      if (typeof rawRow !== 'object' || rawRow === null) {
        continue;
      }
      const rec = rawRow as { before_json?: unknown; after_json?: unknown };
      for (const rawJson of [rec.before_json, rec.after_json]) {
        const parsed = parseJsonRecord(rawJson);
        if (parsed !== null) {
          mediaPayloads.push(parsed);
        }
      }
    }

    for (const rawRow of batchResults[2]?.results ?? []) {
      const dataJson =
        typeof rawRow === 'object' && rawRow !== null
          ? (rawRow as { data_json?: unknown }).data_json
          : undefined;
      const parsed = parseJsonRecord(dataJson);
      if (parsed !== null) {
        for (const url of collectLivingEventMediaUrls(parsed, livingPersonIds)) {
          livingMediaUrls.add(url);
        }
      }
    }

    for (const rawRow of batchResults[3]?.results ?? []) {
      if (typeof rawRow !== 'object' || rawRow === null) {
        continue;
      }
      const rec = rawRow as { before_json?: unknown; after_json?: unknown };
      for (const rawJson of [rec.before_json, rec.after_json]) {
        const parsed = parseJsonRecord(rawJson);
        if (parsed !== null) {
          for (const url of collectLivingEventMediaUrls(parsed, livingPersonIds)) {
            livingMediaUrls.add(url);
          }
        }
      }
    }

    for (let idx = 4; idx < batchResults.length; idx += 2) {
      for (const rawRow of batchResults[idx]?.results ?? []) {
        if (typeof rawRow === 'object' && rawRow !== null) {
          const rec = rawRow as { portrait_url?: unknown; thumb_url?: unknown };
          addNormalizedMediaUrl(livingMediaUrls, rec.portrait_url);
          addNormalizedMediaUrl(livingMediaUrls, rec.thumb_url);
        }
      }
      for (const rawRow of batchResults[idx + 1]?.results ?? []) {
        if (typeof rawRow === 'object' && rawRow !== null) {
          const rec = rawRow as {
            before_portrait?: unknown;
            before_thumb?: unknown;
            after_portrait?: unknown;
            after_thumb?: unknown;
          };
          addNormalizedMediaUrl(livingMediaUrls, rec.before_portrait);
          addNormalizedMediaUrl(livingMediaUrls, rec.before_thumb);
          addNormalizedMediaUrl(livingMediaUrls, rec.after_portrait);
          addNormalizedMediaUrl(livingMediaUrls, rec.after_thumb);
        }
      }
    }

    const candidateEventIds = new Set<string>();
    const eventLinkedMedia: Array<{ media: MediaItem; raw: Record<string, unknown> }> = [];
    for (const rawPayload of mediaPayloads) {
      const parsed = safeParseEntityPayload('media', rawPayload);
      if (!parsed.success) {
        // Fail closed for malformed media payloads by blocking any URLs they reference.
        addMediaPayloadUrls(livingMediaUrls, rawPayload);
        continue;
      }
      if (!validateMediaForPrivacy(parsed.data, livingPersonIds).ok) {
        addMediaPayloadUrls(livingMediaUrls, rawPayload);
        continue;
      }
      if (parsed.data.event_id) {
        candidateEventIds.add(parsed.data.event_id);
        eventLinkedMedia.push({ media: parsed.data, raw: rawPayload });
      }
    }

    if (candidateEventIds.size > 0) {
      const eventKeys: EntityLookupKey[] = [...candidateEventIds].map((entityId) => ({
        entityType: 'event',
        entityId,
      }));
      const eventRows = await this.getEntitiesBatch(eventKeys);
      const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
      for (const eventId of candidateEventIds) {
        const row = eventRows.get(entityLookupCompositeKey('event', eventId));
        if (row && !('edge' in row)) {
          const parsedEv = safeParseEntityPayload('event', row.data);
          if (parsedEv.success) {
            eventsById.set(parsedEv.data.id, {
              id: parsedEv.data.id,
              participants: parsedEv.data.participants,
            });
          }
        }
      }

      for (const entry of eventLinkedMedia) {
        if (!validateMediaForPrivacy(entry.media, livingPersonIds, eventsById).ok) {
          addMediaPayloadUrls(livingMediaUrls, entry.raw);
        }
      }
    }

    if (headRev > 0) {
      livingMediaUrlCaches.set(this.db, {
        headRevisionId: headRev,
        livingIdsKey,
        livingMediaUrls,
      });
    }

    return livingMediaUrls;
  }

  private parsePortraitMediaRows(rawRows: readonly unknown[], personId: string): readonly MediaItem[] {
    const items: MediaItem[] = [];
    for (const rawRow of rawRows) {
      const dataJson =
        typeof rawRow === 'object' && rawRow !== null
          ? (rawRow as { data_json?: unknown }).data_json
          : undefined;
      const parsedRecord = parseJsonRecord(dataJson);
      if (!parsedRecord) {
        continue;
      }
      const parsed = safeParseEntityPayload('media', parsedRecord);
      if (
        parsed.success &&
        parsed.data.kind === 'portrait' &&
        getMediaPersonIds(parsed.data).includes(personId)
      ) {
        items.push(parsed.data);
      }
    }
    return items;
  }

  async listPortraitMediaForPerson(personId: string): Promise<readonly MediaItem[]> {
    const portraitLinksCap = getD1SchemaCapability(this.db, 'portraitMediaLinks');
    if (portraitLinksCap === true) {
      portraitLinksUnavailableUntilMs.delete(this.db);
      const res = await prepareD1Statement(this.db, PORTRAIT_MEDIA_LINKS_LOOKUP_SQL)
        .bind(personId)
        .all<unknown>();
      return this.parsePortraitMediaRows(res.results, personId);
    }

    if ((portraitLinksUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      return this.listPortraitMediaForPersonLegacy(personId);
    }

    try {
      const [lookupRes, metaRes] = await this.db.batch([
        prepareD1Statement(this.db, PORTRAIT_MEDIA_LINKS_LOOKUP_SQL).bind(personId),
        prepareD1Statement(this.db, PORTRAIT_MEDIA_LINKS_META_SQL),
      ]);
      const meta = parsePortraitMediaLinksMetaRow(metaRes?.results[0] ?? null);
      if (meta?.backfillComplete) {
        portraitLinksUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'portraitMediaLinks', true);
        setD1SchemaCapability(this.db, 'portraitMediaLinksTable', true);
        setD1SchemaCapability(this.db, 'portraitMediaLinksMetaSeeded', true);
        return this.parsePortraitMediaRows(lookupRes?.results ?? [], personId);
      }
      portraitLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
      setD1SchemaCapability(this.db, 'portraitMediaLinksTable', true);
    } catch (error) {
      if (!isMissingPortraitMediaLinksSchemaError(error)) {
        throw error;
      }
      portraitLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
    }

    return this.listPortraitMediaForPersonLegacy(personId);
  }

  private async listPortraitMediaForPersonLegacy(personId: string): Promise<readonly MediaItem[]> {
    const res = await prepareD1Statement(
      this.db,
      `SELECT data_json
         FROM entities
        WHERE entity_type = 'media'
          AND deleted_at IS NULL
          AND json_extract(data_json, '$.kind') = 'portrait'
          AND (
            json_extract(data_json, '$.person_id') = ?
            OR (
              json_type(data_json, '$.person_ids') = 'array'
              AND EXISTS (
                SELECT 1
                  FROM json_each(data_json, '$.person_ids')
                 WHERE value = ?
              )
            )
          )
        ORDER BY entity_id`
    )
      .bind(personId, personId)
      .all<unknown>();

    return this.parsePortraitMediaRows(res.results, personId);
  }

  private parseLinkedNarrativeRows(
    rawRows: readonly unknown[],
    personId: string
  ): readonly LinkedNarrativeMetadataRow[] {
    const items: LinkedNarrativeMetadataRow[] = [];
    for (const rawRow of rawRows) {
      const mapped = mapLinkedNarrativeRow(parseDbLinkedNarrativeRow(rawRow));
      // Defense-in-depth against stale index rows: confirm authoritative metadata still links personId.
      const matchesSubject =
        mapped.subject_person_id !== null && trimNarrativePersonId(mapped.subject_person_id) === personId;
      const matchesPersonIds = mapped.person_ids.some((pid) => trimNarrativePersonId(pid) === personId);
      if (matchesSubject || matchesPersonIds) {
        items.push(mapped);
      }
    }
    return items;
  }

  /**
   * Lists lightweight metadata for active `narrative` entities linked to `personId` (raw store output;
   * callers must apply living-person privacy redaction). Uses the indexed `person_narrative_links`
   * projection when backfilled and falls back to the legacy active-narrative scan otherwise.
   */
  async listLinkedNarrativesForPerson(personId: string): Promise<readonly LinkedNarrativeMetadataRow[]> {
    const linksCap = getD1SchemaCapability(this.db, 'personNarrativeLinks');
    if (linksCap === true) {
      personNarrativeLinksUnavailableUntilMs.delete(this.db);
      const res = await prepareD1Statement(this.db, PERSON_NARRATIVE_LINKS_LOOKUP_SQL)
        .bind(personId)
        .all<unknown>();
      return this.parseLinkedNarrativeRows(res.results, personId);
    }

    if ((personNarrativeLinksUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      return this.listLinkedNarrativesForPersonLegacy(personId);
    }

    try {
      const [lookupRes, metaRes] = await this.db.batch([
        prepareD1Statement(this.db, PERSON_NARRATIVE_LINKS_LOOKUP_SQL).bind(personId),
        prepareD1Statement(this.db, PERSON_NARRATIVE_LINKS_META_SQL),
      ]);
      const meta = parsePersonNarrativeLinksMetaRow(metaRes?.results[0] ?? null);
      if (meta?.backfillComplete) {
        personNarrativeLinksUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'personNarrativeLinks', true);
        setD1SchemaCapability(this.db, 'personNarrativeLinksTable', true);
        setD1SchemaCapability(this.db, 'personNarrativeLinksMetaSeeded', true);
        return this.parseLinkedNarrativeRows(lookupRes?.results ?? [], personId);
      }
      personNarrativeLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
      setD1SchemaCapability(this.db, 'personNarrativeLinksTable', true);
    } catch (error) {
      if (!isMissingPersonNarrativeLinksSchemaError(error)) {
        throw error;
      }
      personNarrativeLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
    }

    return this.listLinkedNarrativesForPersonLegacy(personId);
  }

  private async listLinkedNarrativesForPersonLegacy(
    personId: string
  ): Promise<readonly LinkedNarrativeMetadataRow[]> {
    const res = await prepareD1Statement(
      this.db,
      `SELECT entity_id,
              slug,
              current_revision_id,
              has_primary_source,
              deleted_at,
              updated_at,
              CASE
                WHEN json_type(data_json, '$.subject_person_id') = 'text'
                THEN json_extract(data_json, '$.subject_person_id')
                ELSE NULL
              END AS subject_person_id,
              CASE
                WHEN json_type(data_json, '$.person_ids') = 'array'
                THEN json_extract(data_json, '$.person_ids')
                ELSE NULL
              END AS person_ids_json,
              CASE
                WHEN json_type(data_json, '$.event_ids') = 'array'
                THEN json_extract(data_json, '$.event_ids')
                ELSE NULL
              END AS event_ids_json,
              CASE
                WHEN json_type(data_json, '$.living_redacted') = 'true'
                THEN 1
                ELSE 0
              END AS living_redacted
         FROM entities
        WHERE entity_type = 'narrative'
          AND deleted_at IS NULL
          AND (
            (
              json_type(data_json, '$.subject_person_id') = 'text'
              AND trim(json_extract(data_json, '$.subject_person_id'), ' ' || char(9, 10, 11, 12, 13)) = ?
            )
            OR (
              json_type(data_json, '$.person_ids') = 'array'
              AND EXISTS (
                SELECT 1
                  FROM json_each(data_json, '$.person_ids')
                 WHERE type = 'text'
                   AND trim(value, ' ' || char(9, 10, 11, 12, 13)) = ?
              )
            )
          )
        ORDER BY entity_id`
    )
      .bind(personId, personId)
      .all<unknown>();

    return res.results.map((rawRow) => mapLinkedNarrativeRow(parseDbLinkedNarrativeRow(rawRow)));
  }

  async loadReadingSourceLinkedEntities(
    sourceId: string,
    mappedEventIds?: readonly string[]
  ): Promise<ReadingSourceLinkedEntitiesResult> {
    const uniqueMappedEventIds = mappedEventIds
      ? [...new Set(mappedEventIds.filter((id) => id.length > 0))]
      : [];
    const readingLinksCap = getD1SchemaCapability(this.db, 'readingSourceLinks');

    const mapBatchToResult = (
      linkedRows: readonly unknown[],
      malformedRows: readonly unknown[],
      mappedRows: readonly unknown[],
      headRaw: unknown
    ): ReadingSourceLinkedEntitiesResult => {
      const byKey = new Map<string, StoredEntityRow>();
      for (const rawRow of linkedRows) {
        const row = mapEntityRow(parseDbEntityRow(rawRow));
        byKey.set(`${row.entity_type}:${row.entity_id}`, row);
      }
      for (const rawRow of mappedRows) {
        const row = mapEntityRow(parseDbEntityRow(rawRow));
        byKey.set(`${row.entity_type}:${row.entity_id}`, row);
      }
      const entities = [...byKey.values()].toSorted(
        (a, b) =>
          fastLocaleCompare(a.entity_type, b.entity_type) || fastLocaleCompare(a.entity_id, b.entity_id)
      );
      const headRow = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw) : undefined;
      return {
        head_revision_id: asRevisionId(headRow?.head_revision_id ?? 0),
        entities,
        has_malformed_active_event: malformedRows.length > 0,
      };
    };

    const mappedEventIdChunks = uniqueMappedEventIds.length > 0 ? chunkJsonArray(uniqueMappedEventIds) : [];

    const buildIndexedStatements = (includeMeta: boolean): D1PreparedStatement[] => {
      const stmts: D1PreparedStatement[] = [
        prepareD1Statement(this.db, READING_SOURCE_LINKS_LOOKUP_SQL).bind(sourceId),
        prepareD1Statement(this.db, READING_SOURCE_LINKS_MALFORMED_EVENT_SQL),
        prepareD1Statement(this.db, HEAD_REV_SQL),
      ];
      for (const chunkJson of mappedEventIdChunks) {
        stmts.push(prepareD1Statement(this.db, READING_SOURCE_LINKS_MAPPED_EVENTS_SQL).bind(chunkJson));
      }
      if (includeMeta) {
        stmts.push(prepareD1Statement(this.db, READING_SOURCE_LINKS_META_SQL));
      }
      return stmts;
    };

    const collectMappedRows = (results: readonly { readonly results: unknown[] }[]): unknown[] =>
      results.slice(3, 3 + mappedEventIdChunks.length).flatMap((res) => res.results);

    if (readingLinksCap === true) {
      readingSourceLinksUnavailableUntilMs.delete(this.db);
      const results = await this.db.batch(buildIndexedStatements(false));
      return mapBatchToResult(
        results[0]?.results ?? [],
        results[1]?.results ?? [],
        collectMappedRows(results),
        results[2]?.results[0]
      );
    }

    if ((readingSourceLinksUnavailableUntilMs.get(this.db) ?? 0) > Date.now()) {
      return this.loadReadingSourceLinkedEntitiesLegacy(sourceId, uniqueMappedEventIds);
    }

    try {
      const results = await this.db.batch(buildIndexedStatements(true));
      const metaRes = results[3 + mappedEventIdChunks.length];
      const meta = parseReadingSourceLinksMetaRow(metaRes?.results[0] ?? null);
      if (meta?.backfillComplete) {
        readingSourceLinksUnavailableUntilMs.delete(this.db);
        setD1SchemaCapability(this.db, 'readingSourceLinks', true);
        setD1SchemaCapability(this.db, 'readingSourceLinksTable', true);
        setD1SchemaCapability(this.db, 'readingSourceLinksMetaSeeded', true);
        return mapBatchToResult(
          results[0]?.results ?? [],
          results[1]?.results ?? [],
          collectMappedRows(results),
          results[2]?.results[0]
        );
      }
      readingSourceLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
      setD1SchemaCapability(this.db, 'readingSourceLinksTable', true);
    } catch (error) {
      if (!isMissingReadingSourceLinksSchemaError(error)) {
        throw error;
      }
      readingSourceLinksUnavailableUntilMs.set(this.db, Date.now() + MEDIA_REFS_NEGATIVE_RECHECK_MS);
    }

    return this.loadReadingSourceLinkedEntitiesLegacy(sourceId, uniqueMappedEventIds);
  }

  private async loadReadingSourceLinkedEntitiesLegacy(
    sourceId: string,
    mappedEventIds: readonly string[]
  ): Promise<ReadingSourceLinkedEntitiesResult> {
    const loaded = await this.loadActiveEntitiesByTypes(['event', 'media', 'narrative']);
    const mappedSet = new Set(mappedEventIds);
    const entities: StoredEntityRow[] = [];
    let hasMalformedActiveEvent = false;

    for (const row of loaded.entities) {
      if (row.deleted_at !== null) {
        continue;
      }
      if (row.entity_type === 'event') {
        const parsed = safeParseEntityPayload('event', row.data);
        if (!parsed.success) {
          hasMalformedActiveEvent = true;
          continue;
        }
        if (
          mappedSet.has(parsed.data.id) ||
          parsed.data.sources.some((citation) => citation.source_id === sourceId)
        ) {
          entities.push(row);
        }
        continue;
      }
      if (row.entity_type === 'media') {
        const parsed = safeParseEntityPayload('media', row.data);
        if (parsed.success && parsed.data.source_id === sourceId) {
          entities.push(row);
        }
        continue;
      }
      if (row.entity_type === 'narrative') {
        const parsed = safeParseEntityPayload('narrative', row.data);
        if (parsed.success && parsed.data.source_ids.includes(sourceId)) {
          entities.push(row);
        }
      }
    }

    return {
      head_revision_id: loaded.head_revision_id,
      entities,
      has_malformed_active_event: hasMalformedActiveEvent,
    };
  }

  async loadActiveEntitiesByTypes(
    entityTypes: readonly NonKinshipEntityType[]
  ): Promise<ActiveEntitiesByTypesResult> {
    const uniqueTypes = [...new Set(entityTypes)];
    if (uniqueTypes.length === 0) {
      return {
        head_revision_id: await this.getHeadRevisionId(),
        entities: [],
      };
    }

    const placeholders = uniqueTypes.map(() => '?').join(', ');
    const [entitiesRes, headRes] = await this.db.batch([
      prepareD1Statement(
        this.db,
        `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                has_primary_source, deleted_at, updated_at
         FROM entities
         WHERE deleted_at IS NULL AND entity_type IN (${placeholders})
         ORDER BY entity_type, entity_id`
      ).bind(...uniqueTypes),
      prepareD1Statement(this.db, HEAD_REV_SQL),
    ]);

    const entities = (entitiesRes?.results ?? []).map((rawRow) => mapEntityRow(parseDbEntityRow(rawRow)));
    const headRaw = headRes?.results[0];
    const headRow = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw) : undefined;

    return {
      head_revision_id: asRevisionId(headRow?.head_revision_id ?? 0),
      entities,
    };
  }

  async getActiveEntityCounts(): Promise<ActiveEntityCountsResult> {
    const [countsRes, headRes] = await this.db.batch([
      prepareD1Statement(
        this.db,
        `SELECT entity_type, COUNT(*) AS count
         FROM entities
         WHERE deleted_at IS NULL
         GROUP BY entity_type`
      ),
      prepareD1Statement(this.db, HEAD_REV_SQL),
    ]);

    let person = 0;
    let event = 0;
    let place = 0;
    let source = 0;
    let media = 0;
    let narrative = 0;

    for (const rawRow of countsRes?.results ?? []) {
      const row = parseDbEntityTypeCountRow(rawRow);
      const count = row.count >= 0 ? Math.trunc(row.count) : 0;
      switch (row.entity_type) {
        case 'person':
          person = count;
          break;
        case 'event':
          event = count;
          break;
        case 'place':
          place = count;
          break;
        case 'source':
          source = count;
          break;
        case 'media':
          media = count;
          break;
        case 'narrative':
          narrative = count;
          break;
      }
    }

    const headRaw = headRes?.results[0];
    const headRow = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw) : undefined;

    return {
      head_revision_id: asRevisionId(headRow?.head_revision_id ?? 0),
      person,
      event,
      place,
      source,
      media,
      narrative,
    };
  }

  async loadActiveKinshipEdges(): Promise<ActiveKinshipEdgesResult> {
    const cached = activeKinshipEdgesCaches.get(this.db);
    if (cached && cached.headRevisionId > 0) {
      const currentHeadRevisionId = await this.getHeadRevisionId();
      if (currentHeadRevisionId === cached.headRevisionId) {
        return {
          head_revision_id: currentHeadRevisionId,
          edges: cached.edges,
        };
      }
    }

    const [edgesRes, headRes] = await this.db.batch([
      prepareD1Statement(
        this.db,
        `SELECT from_person_id, to_person_id, relation
         FROM kinship_edges
         WHERE deleted_at IS NULL
         ORDER BY from_person_id, to_person_id, relation
         LIMIT ${MAX_KINSHIP_OG_EDGES + 1}`
      ),
      prepareD1Statement(this.db, HEAD_REV_SQL),
    ]);

    const edges = (edgesRes?.results ?? []).map((rawRow) =>
      mapActiveKinshipEdgeRow(parseDbActiveKinshipEdgeRow(rawRow))
    );
    const headRaw = headRes?.results[0];
    const headRow = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw) : undefined;
    const headRevisionId = asRevisionId(headRow?.head_revision_id ?? 0);

    if (headRevisionId > 0) {
      activeKinshipEdgesCaches.set(this.db, { headRevisionId, edges });
    } else {
      activeKinshipEdgesCaches.delete(this.db);
    }

    return {
      head_revision_id: headRevisionId,
      edges,
    };
  }

  async loadActiveSnapshot(): Promise<ArchiveRawSnapshot> {
    const [entitiesRes, kinshipRes, headRes] = await this.db.batch([
      prepareD1Statement(
        this.db,
        `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                has_primary_source, deleted_at, updated_at
         FROM entities
         WHERE deleted_at IS NULL
         ORDER BY entity_type, entity_id`
      ),
      prepareD1Statement(
        this.db,
        `SELECT edge_id, from_person_id, to_person_id, relation, family_xref,
                current_revision_id, deleted_at, updated_at
         FROM kinship_edges
         WHERE deleted_at IS NULL`
      ),
      prepareD1Statement(this.db, HEAD_REV_SQL),
    ]);

    const entities = (entitiesRes?.results ?? []).map((rawRow) => mapEntityRow(parseDbEntityRow(rawRow)));
    const kinship = (kinshipRes?.results ?? [])
      .map((rawRow) => mapKinshipRow(parseDbKinshipRow(rawRow)))
      .toSorted((a, b) => fastLocaleCompare(a.edge_id, b.edge_id));
    const headRaw = headRes?.results[0];
    const headRow = headRaw !== undefined ? parseDbHeadRevisionRow(headRaw) : undefined;

    return {
      head_revision_id: asRevisionId(headRow?.head_revision_id ?? 0),
      entities,
      kinship,
    };
  }

  async listRevisions(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
  }> {
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (query.entity_type) {
      conditions.push('entity_type = ?');
      bindings.push(query.entity_type);
    }
    if (query.entity_id) {
      conditions.push('entity_id = ?');
      bindings.push(query.entity_id);
    }
    if (query.batch_id) {
      conditions.push('batch_id = ? AND batch_id IS NOT NULL');
      bindings.push(query.batch_id);
    }
    if (query.author_type) {
      conditions.push('author_type = ?');
      bindings.push(query.author_type);
    }
    if (query.change_kind) {
      conditions.push('change_kind = ? AND change_kind IS NOT NULL');
      bindings.push(query.change_kind);
    }
    if (query.from) {
      conditions.push('created_at >= ?');
      bindings.push(query.from);
    }
    if (query.to) {
      conditions.push('created_at <= ?');
      bindings.push(query.to);
    }
    if (query.cursor !== undefined) {
      conditions.push('revision_id < ?');
      bindings.push(query.cursor);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rawRows = await this.queryRevisionRowsWithFallback(
      `${whereSql}
       ORDER BY revision_id DESC
       LIMIT ?`,
      [...bindings, limit + 1],
      { requiresChangesetColumn: Boolean(query.change_kind) }
    );

    return buildRevisionPageEnvelope(rawRows, limit, (rawRow) => mapRevisionRow(parseDbRevisionRow(rawRow)));
  }

  async getRevisionById(revisionId: RevisionId): Promise<RevisionRecord | null> {
    const rawRow = await this.querySingleRevisionRowWithFallback('WHERE revision_id = ?', [revisionId]);
    return rawRow !== null ? mapRevisionRow(parseDbRevisionRow(rawRow)) : null;
  }

  async getRevisionsByBatch(batchId: BatchId): Promise<readonly RevisionRecord[]> {
    const rawRows = await this.queryRevisionRowsWithFallback(
      `WHERE batch_id = ? AND batch_id IS NOT NULL
       ORDER BY revision_id ASC`,
      [batchId]
    );
    return rawRows.map((rawRow) => mapRevisionRow(parseDbRevisionRow(rawRow)));
  }

  async listRevisionBatchesByIds(
    batchIds: readonly string[]
  ): Promise<ReadonlyMap<string, RevisionBatchMeta>> {
    const result = new Map<string, RevisionBatchMeta>();
    const uniqueIds = Array.from(new Set(batchIds.filter((id) => id.trim().length > 0)));
    if (uniqueIds.length === 0 || getD1SchemaCapability(this.db, 'changesetSchema') === false) {
      return result;
    }

    const statements = chunkJsonArray(uniqueIds).map((idsJson) =>
      prepareD1Statement(
        this.db,
        `${REVISION_BATCH_SELECT}
         WHERE batch_id IN (SELECT value FROM json_each(?))`
      ).bind(idsJson)
    );

    try {
      const batchResults = await this.db.batch(statements);
      for (const res of batchResults) {
        for (const rawRow of res?.results ?? []) {
          const mapped = mapRevisionBatchRow(parseDbRevisionBatchRow(rawRow));
          result.set(mapped.batch_id, mapped);
        }
      }
      return result;
    } catch (error) {
      if (isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return result;
      }
      throw error;
    }
  }

  async updateRevisionBatchDigestMetadata(
    batchId: BatchId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null> {
    assertValidDigestChangeKind(patch.change_kind);

    if (getD1SchemaCapability(this.db, 'changesetSchema') === false) {
      return null;
    }

    let existingRaw: unknown;
    try {
      existingRaw = await prepareD1Statement(
        this.db,
        `${REVISION_BATCH_SELECT}
         WHERE batch_id = ?`
      )
        .bind(batchId)
        .first<unknown>();
    } catch (error) {
      if (isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return null;
      }
      throw error;
    }

    if (existingRaw === null) {
      return null;
    }

    const existing = mapRevisionBatchRow(parseDbRevisionBatchRow(existingRaw));
    const merged = mergeRevisionBatchDigestMetadata(existing, patch, actorId, updatedAt);
    const nextIncludeInDigestInt = merged.include_in_digest ? 1 : 0;

    if (existing.batch_group_id !== null) {
      await prepareD1Statement(
        this.db,
        `UPDATE revision_batches
            SET change_kind = ?, title = ?, include_in_digest = ?, updated_at = ?, updated_by = ?
          WHERE batch_group_id = ?`
      )
        .bind(
          merged.change_kind,
          merged.title,
          nextIncludeInDigestInt,
          merged.updated_at,
          merged.updated_by,
          existing.batch_group_id
        )
        .run();
    } else {
      await prepareD1Statement(
        this.db,
        `UPDATE revision_batches
            SET change_kind = ?, title = ?, include_in_digest = ?, updated_at = ?, updated_by = ?
          WHERE batch_id = ?`
      )
        .bind(
          merged.change_kind,
          merged.title,
          nextIncludeInDigestInt,
          merged.updated_at,
          merged.updated_by,
          batchId
        )
        .run();
    }

    return merged;
  }

  async upsertStandaloneRevisionDigestOverride(
    revisionId: RevisionId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null> {
    assertValidDigestChangeKind(patch.change_kind);

    if (getD1SchemaCapability(this.db, 'changesetSchema') === false) {
      return null;
    }

    const rev = await this.getRevisionById(revisionId);
    if (!rev) {
      return null;
    }

    const overrideBatchId = standaloneRevisionOverrideBatchId(revisionId);
    let existingOverride: RevisionBatchMeta | null = null;
    try {
      const raw = await prepareD1Statement(
        this.db,
        `${REVISION_BATCH_SELECT}
         WHERE batch_id = ?`
      )
        .bind(overrideBatchId)
        .first<unknown>();
      existingOverride = raw !== null ? mapRevisionBatchRow(parseDbRevisionBatchRow(raw)) : null;
    } catch (error) {
      if (isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return null;
      }
      throw error;
    }

    const meta = buildStandaloneRevisionDigestOverrideMeta({
      revisionId,
      revision: rev,
      existingOverride,
      patch,
      actorId,
      updatedAt,
    });

    try {
      await prepareD1Statement(
        this.db,
        `INSERT INTO revision_batches (
           batch_id, batch_group_id, change_kind, title, notes,
           include_in_digest, revision_count, author_id, author_name, author_type,
           reverted_at, updated_at, updated_by, created_at
         ) VALUES (?, NULL, ?, ?, NULL, ?, 1, ?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(batch_id) DO UPDATE SET
           change_kind = excluded.change_kind,
           title = excluded.title,
           include_in_digest = excluded.include_in_digest,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`
      )
        .bind(
          meta.batch_id,
          meta.change_kind,
          meta.title,
          meta.include_in_digest ? 1 : 0,
          meta.author_id,
          meta.author_name,
          meta.author_type,
          meta.updated_at,
          meta.updated_by,
          meta.created_at
        )
        .run();
    } catch (error) {
      if (isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return null;
      }
      throw error;
    }

    return meta;
  }

  async markBatchReverted(batchId: BatchId, revertedAt: string): Promise<void> {
    if (getD1SchemaCapability(this.db, 'changesetSchema') === false) {
      return;
    }

    try {
      await prepareD1Statement(
        this.db,
        `UPDATE revision_batches
            SET reverted_at = ?
          WHERE batch_id = ?`
      )
        .bind(revertedAt, batchId)
        .run();
    } catch (error) {
      if (isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return;
      }
      throw error;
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
    await prepareD1Statement(
      this.db,
      `INSERT INTO steward_reviews (target_kind, target_id, reviewer_id, reviewer_name, note, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(target_kind, target_id) DO UPDATE SET
         reviewer_id = excluded.reviewer_id,
         reviewer_name = excluded.reviewer_name,
         note = excluded.note,
         reviewed_at = excluded.reviewed_at`
    )
      .bind(
        input.target_kind,
        input.target_id,
        input.reviewer_id,
        input.reviewer_name,
        input.note,
        input.reviewed_at
      )
      .run();

    return buildStewardReviewStamp(input);
  }

  async deleteStewardReview(targetKind: StewardReviewTargetKind, targetId: string): Promise<boolean> {
    const res = await prepareD1Statement(
      this.db,
      `DELETE FROM steward_reviews
       WHERE target_kind = ? AND target_id = ?`
    )
      .bind(targetKind, targetId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
}
