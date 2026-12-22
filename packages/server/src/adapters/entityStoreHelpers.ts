import {
  asRevisionId,
  defaultIncludeInDigest,
  type EntitySlugLookupKey,
  entitySlugLookupCompositeKey,
  inferLegacyChangeKind,
  isChangeKind,
  type PrivacyConfig,
  type RevisionBatchDigestMetadataPatch,
  type RevisionBatchMeta,
  type RevisionId,
  type RevisionRecord,
  resolveEffectiveLiving,
  type StewardReviewStamp,
  type StewardReviewTargetKind,
  type StoredEntityRow,
} from '@kinloom/core';
import { KinloomHttpError } from '../errors.js';

export interface LivingPersonProjectionInput {
  readonly is_living?: unknown;
  readonly birth_edtf?: unknown;
  readonly death_edtf?: unknown;
}

export interface PreparedSlugBatchLookup {
  readonly result: Map<string, StoredEntityRow | null>;
  readonly uniqueKeys: readonly EntitySlugLookupKey[];
}

export interface BuildStandaloneRevisionDigestOverrideParams {
  readonly revisionId: RevisionId;
  readonly revision: RevisionRecord;
  readonly existingOverride?: RevisionBatchMeta | null | undefined;
  readonly patch: RevisionBatchDigestMetadataPatch;
  readonly actorId: string;
  readonly updatedAt: string;
}

export interface RevisionPageEnvelope {
  readonly items: readonly RevisionRecord[];
  readonly next_cursor: RevisionId | null;
}

export interface StewardReviewStampInput {
  readonly target_kind: StewardReviewTargetKind;
  readonly target_id: string;
  readonly reviewer_id: string;
  readonly reviewer_name: string;
  readonly note: string | null;
  readonly reviewed_at: string;
}

/**
 * Validates an optional digest `change_kind` patch value and throws a 400 `VALIDATION_ERROR`
 * when a defined value is not a recognized `ChangeKind`.
 */
export function assertValidDigestChangeKind(changeKind: unknown): void {
  if (changeKind !== undefined && !isChangeKind(changeKind)) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
    );
  }
}

/**
 * Merges a `RevisionBatchDigestMetadataPatch` onto an existing `RevisionBatchMeta`
 * without mutating the input record.
 */
export function mergeRevisionBatchDigestMetadata(
  existing: RevisionBatchMeta,
  patch: RevisionBatchDigestMetadataPatch,
  actorId: string,
  updatedAt: string
): RevisionBatchMeta {
  return {
    ...existing,
    change_kind: patch.change_kind ?? existing.change_kind,
    title: patch.title ?? existing.title,
    include_in_digest:
      patch.include_in_digest !== undefined ? patch.include_in_digest : existing.include_in_digest,
    updated_at: updatedAt,
    updated_by: actorId,
  };
}

/**
 * Computes the synthetic batch identifier (`rev_<revisionId>`) used for standalone
 * revision digest metadata overrides.
 */
export function standaloneRevisionOverrideBatchId(revisionId: RevisionId): string {
  return `rev_${revisionId}`;
}

/**
 * Assembles the 14-field `RevisionBatchMeta` record for a standalone revision digest
 * override using the canonical fallback chains for `change_kind`, `title`,
 * `include_in_digest`, `reverted_at`, and `created_at`.
 */
export function buildStandaloneRevisionDigestOverrideMeta(
  params: BuildStandaloneRevisionDigestOverrideParams
): RevisionBatchMeta {
  const { revisionId, revision, existingOverride, patch, actorId, updatedAt } = params;
  const overrideBatchId = standaloneRevisionOverrideBatchId(revisionId);
  const resolvedChangeKind =
    patch.change_kind ??
    existingOverride?.change_kind ??
    revision.change_kind ??
    inferLegacyChangeKind(revision.entity_type, revision.action) ??
    'chore';
  const resolvedTitle = patch.title ?? existingOverride?.title ?? revision.summary.slice(0, 120);
  const resolvedIncludeInDigest =
    patch.include_in_digest ??
    existingOverride?.include_in_digest ??
    revision.include_in_digest ??
    defaultIncludeInDigest(resolvedChangeKind);
  const createdAt = existingOverride?.created_at ?? revision.created_at;

  return {
    batch_id: overrideBatchId,
    batch_group_id: null,
    change_kind: resolvedChangeKind,
    title: resolvedTitle,
    notes: null,
    include_in_digest: resolvedIncludeInDigest,
    revision_count: 1,
    author_id: revision.author_id,
    author_name: revision.author_name,
    author_type: revision.author_type,
    reverted_at: existingOverride?.reverted_at ?? null,
    updated_at: updatedAt,
    updated_by: actorId,
    created_at: createdAt,
  };
}

function normalizeProjectionEdtfField(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

/**
 * Evaluates whether a raw (unfiltered) stored person record or nullable D1 living-person
 * projection row is effectively living under {@link resolveEffectiveLiving}.
 *
 * Accepts either a JSON record map (`EntityPayload`) or a D1 scalar projection row,
 * normalizing `is_living` via `Boolean(...)` and `birth_edtf`/`death_edtf` to EDTF strings.
 */
export function isProjectedPersonLiving(
  record: LivingPersonProjectionInput,
  privacyConfig: Partial<PrivacyConfig> | undefined,
  referenceYear: number
): boolean {
  return resolveEffectiveLiving(
    {
      is_living: Boolean(record.is_living),
      birth_edtf: normalizeProjectionEdtfField(record.birth_edtf),
      death_edtf: normalizeProjectionEdtfField(record.death_edtf),
    },
    privacyConfig,
    referenceYear
  );
}

/**
 * Prepares a slug-batch lookup by handling empty input, deduplicating keys with
 * {@link entitySlugLookupCompositeKey}, seeding the result map with `null`, and
 * returning the deduplicated lookup entries in first-seen order.
 */
export function prepareSlugBatchLookup(keys: readonly EntitySlugLookupKey[]): PreparedSlugBatchLookup {
  const result = new Map<string, StoredEntityRow | null>();
  if (keys.length === 0) {
    return { result, uniqueKeys: [] };
  }

  const uniqueKeys: EntitySlugLookupKey[] = [];
  for (const key of keys) {
    const composite = entitySlugLookupCompositeKey(key.entityType, key.slugOrId);
    if (result.has(composite)) {
      continue;
    }
    result.set(composite, null);
    uniqueKeys.push(key);
  }
  return { result, uniqueKeys };
}

/**
 * Builds a cursor-paginated revision list envelope from `limit + 1`-fetched rows.
 * When `mapRow` is provided, only the sliced page items are mapped, avoiding unnecessary
 * parsing of the sentinel row.
 */
export function buildRevisionPageEnvelope<T extends RevisionRecord = RevisionRecord>(
  records: readonly T[],
  limit: number
): RevisionPageEnvelope;
export function buildRevisionPageEnvelope<T>(
  rawRows: readonly T[],
  limit: number,
  mapRow: (row: T) => RevisionRecord
): RevisionPageEnvelope;
export function buildRevisionPageEnvelope<T>(
  rows: readonly T[],
  limit: number,
  mapRow?: (row: T) => RevisionRecord
): RevisionPageEnvelope {
  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  const items = mapRow ? sliced.map(mapRow) : (sliced as readonly RevisionRecord[]);
  const lastItem = items[items.length - 1];
  return {
    items,
    next_cursor: hasMore && lastItem ? asRevisionId(lastItem.revision_id) : null,
  };
}

/**
 * Constructs the canonical 6-field `StewardReviewStamp` object.
 */
export function buildStewardReviewStamp(input: StewardReviewStampInput): StewardReviewStamp {
  return {
    target_kind: input.target_kind,
    target_id: input.target_id,
    reviewer_id: input.reviewer_id,
    reviewer_name: input.reviewer_name,
    note: input.note,
    reviewed_at: input.reviewed_at,
  };
}
