import type { EntityDiffSummary } from './revisions.js';
import type { ChangeKind } from './schemas/changeKind.js';
import type { KinshipEdge } from './schemas/entities.js';
import { toEntityPayload } from './schemas/pureHelpers.js';
import type {
  AgentTokenScope,
  AuthorType,
  EntityPayload,
  EntityType,
  RevisionAction,
  RevisionRecord,
  UserRole,
} from './schemas/revisions.js';

/**
 * Branded semantic primitives prevent mixing entity IDs, revision numbers, and opaque digests.
 */
export type RevisionId = number & { readonly __brand: 'RevisionId' };
export type BatchId = string & { readonly __brand: 'BatchId' };
export type Sha256Hex = string & { readonly __brand: 'Sha256Hex' };

export function asRevisionId(value: number): RevisionId {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`Invalid RevisionId: ${value}`);
  }
  return value as RevisionId;
}

export function asBatchId(value: string): BatchId {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new RangeError('BatchId must be a non-empty string');
  }
  return trimmed as BatchId;
}

export function asSha256Hex(value: string): Sha256Hex {
  const normalized = value.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new RangeError(`Invalid Sha256Hex digest: ${value}`);
  }
  return normalized as Sha256Hex;
}

export interface Clock {
  now(): Date;
  nowIso(): string;
  currentYear(): number;
}

export type NonKinshipEntityType = Exclude<EntityType, 'kinship_edge'>;

export interface StoredEntityRow {
  entity_type: NonKinshipEntityType;
  entity_id: string;
  slug: string | null;
  data: EntityPayload;
  current_revision_id: RevisionId;
  has_primary_source: boolean;
  deleted_at: string | null;
  updated_at: string;
}

export interface StoredKinshipRow {
  edge_id: string;
  edge: KinshipEdge;
  current_revision_id: RevisionId;
  deleted_at: string | null;
  updated_at: string;
}

export type StoredEntityRecord = StoredEntityRow | StoredKinshipRow;

export function storedRecordToEntityPayload(row: StoredEntityRecord): EntityPayload {
  if ('edge' in row) {
    return toEntityPayload(structuredClone(row.edge));
  }
  return structuredClone(row.data);
}

export interface EntityLookupKey {
  readonly entityType: EntityType;
  readonly entityId: string;
}

export function entityLookupCompositeKey(entityType: EntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export type SlugLookupEntityType = 'person' | 'place' | 'narrative';

export interface EntitySlugLookupKey {
  readonly entityType: SlugLookupEntityType;
  readonly slugOrId: string;
}

export function entitySlugLookupCompositeKey(entityType: SlugLookupEntityType, slugOrId: string): string {
  return `${entityType}:${slugOrId}`;
}

export interface ActiveEntitiesByTypesResult {
  head_revision_id: RevisionId;
  entities: readonly StoredEntityRow[];
}

export interface ActiveKinshipEdgesResult {
  head_revision_id: RevisionId;
  edges: readonly KinshipEdge[];
}

/**
 * Targeted lookup of active (non-deleted) `event`, `media`, and `narrative` rows linked to a
 * reading document `sourceId` or `mappedEventIds`, alongside a fail-closed flag indicating whether
 * any active `event` row in the store has a malformed payload.
 * Raw store output (unfiltered for living-person privacy; callers must apply living-person redaction).
 */
export interface ReadingSourceLinkedEntitiesResult {
  readonly head_revision_id: RevisionId;
  readonly entities: readonly StoredEntityRow[];
  readonly has_malformed_active_event: boolean;
}

/**
 * Lightweight projection of an active (non-deleted) `narrative` row linked to a person,
 * omitting `body_md` prose while retaining metadata required for privacy checks and revision tracking.
 * Raw store output (unfiltered for living-person privacy; callers must apply living-person redaction).
 */
export interface LinkedNarrativeMetadataRow {
  readonly entity_id: string;
  readonly slug: string | null;
  readonly current_revision_id: RevisionId;
  readonly has_primary_source: boolean;
  readonly deleted_at: string | null;
  readonly updated_at: string;
  readonly subject_person_id: string | null;
  readonly person_ids: readonly string[];
  readonly event_ids: readonly string[];
  readonly living_redacted: boolean;
}

export interface ActiveEntityCountsResult {
  head_revision_id: RevisionId;
  person: number;
  event: number;
  place: number;
  source: number;
  media: number;
  narrative: number;
}

export interface ArchiveRawSnapshot {
  head_revision_id: RevisionId;
  entities: readonly StoredEntityRow[];
  kinship: readonly StoredKinshipRow[];
}

export interface RevisionAuthor {
  author_id: string;
  author_name: string;
  author_type: AuthorType;
}

export interface RevisionBatchInput {
  readonly batch_group_id?: string | null;
  readonly change_kind: ChangeKind;
  readonly title: string;
  readonly notes?: string | null;
  readonly include_in_digest: boolean;
}

export interface RevisionBatchDigestMetadataPatch {
  readonly change_kind?: ChangeKind;
  readonly title?: string;
  readonly include_in_digest?: boolean;
}

export interface AtomicMutationOp {
  entity_type: EntityType;
  entity_id: string;
  slug?: string | null;
  action: RevisionAction;
  expected_parent_revision_id: RevisionId | null;
  reverted_revision_id?: RevisionId | null;
  summary: string;
  has_primary_source: boolean;
  change_kind?: ChangeKind | null;
  include_in_digest?: boolean | null;
  before_json: EntityPayload | null;
  after_json: EntityPayload | null;
  soft_delete?: boolean;
  restore_deleted?: boolean;
}

export interface OptimisticConflictError {
  kind: 'conflict';
  entity_type: EntityType;
  entity_id: string;
  expected_parent_revision_id: RevisionId | null;
  server_revision_id: RevisionId;
  server_entity: EntityPayload | null;
  server_deleted_at: string | null;
  last_author_name: string;
  last_updated_at: string;
  diff: EntityDiffSummary;
}

export type CommitMutationsResult =
  | {
      kind: 'committed';
      head_revision_id: RevisionId;
      revisions: readonly RevisionRecord[];
    }
  | OptimisticConflictError;

export interface UserRecord {
  email: string;
  display_name: string;
  role: UserRole;
  added_by: string;
  added_at: string;
  last_login_at: string | null;
  calendar_token_nonce?: number;
  podcast_token_nonce?: number;
  research_email_opt_out?: boolean;
}

export interface InviteRecord {
  token: string;
  label: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  uses: number;
  last_used_at: string | null;
}

export interface MagicLinkRecord {
  token_hash: Sha256Hex;
  email: string;
  invite_token: string | null;
  next_path?: string | null;
  expires_at: string;
  used_at: string | null;
}

export interface AgentTokenRecord {
  token_id: string;
  token_hash: Sha256Hex;
  label: string;
  scope: AgentTokenScope;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

export interface RevisionQuery {
  entity_type?: EntityType;
  entity_id?: string;
  batch_id?: BatchId;
  author_type?: AuthorType;
  change_kind?: ChangeKind;
  from?: string;
  to?: string;
  cursor?: RevisionId;
  limit?: number;
}
