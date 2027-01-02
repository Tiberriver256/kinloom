import type {
  ActiveEntitiesByTypesResult,
  ActiveEntityCountsResult,
  ActiveKinshipEdgesResult,
  AgentTokenRecord,
  ArchiveRawSnapshot,
  AtomicMutationOp,
  BatchId,
  Clock,
  CommitMutationsResult,
  EntityLookupKey,
  EntitySlugLookupKey,
  InviteRecord,
  LinkedNarrativeMetadataRow,
  MagicLinkRecord,
  NonKinshipEntityType,
  ReadingSourceLinkedEntitiesResult,
  RevisionAuthor,
  RevisionBatchDigestMetadataPatch,
  RevisionBatchInput,
  RevisionId,
  RevisionQuery,
  Sha256Hex,
  StoredEntityRecord,
  StoredEntityRow,
  UserRecord,
} from './contractsPrimitives.js';
import type { DiscussionStore } from './discussions/store.js';
import type { PluginDocumentation } from './schemas/adminDocs.js';
import type { ChangelogEntry } from './schemas/changelogs.js';
import type { KinloomSiteConfig } from './schemas/config.js';
import type { PluginRuntimeStatus, PluginStatusProbeResult } from './schemas/diagnostics.js';
import type { ArchiveBundle, MediaItem, Pronunciation } from './schemas/entities.js';
import type {
  KinloomMcpPromptContribution,
  KinloomMcpResourceContribution,
  KinloomMcpToolContribution,
} from './schemas/mcpTools.js';
import type { UpdateOnboardingStateRequest, UserOnboardingState } from './schemas/onboarding.js';
import type {
  AppliedPluginMigrationRecord,
  PluginDatabaseFactory,
  PluginDatabasePort,
  PluginSqlMigration,
  PluginSqlRunResult,
  PluginSqlStatement,
  PluginSqlValue,
} from './schemas/pluginDatabase.js';
import type {
  PluginSettingScalarValue,
  PluginSettingsSchema,
  PluginSettingsSecretWriteOp,
} from './schemas/pluginSettings.js';
import type {
  AgentTokenScope,
  ApiErrorEnvelope,
  EntityType,
  RevisionBatchMeta,
  RevisionRecord,
  StewardReviewStamp,
  StewardReviewTargetKind,
  TalkComment,
  UserRole,
} from './schemas/revisions.js';

export {
  type ActiveEntitiesByTypesResult,
  type ActiveEntityCountsResult,
  type ActiveKinshipEdgesResult,
  type AgentTokenRecord,
  type ArchiveRawSnapshot,
  type AtomicMutationOp,
  asBatchId,
  asRevisionId,
  asSha256Hex,
  type BatchId,
  type Clock,
  type CommitMutationsResult,
  type EntityLookupKey,
  type EntitySlugLookupKey,
  entityLookupCompositeKey,
  entitySlugLookupCompositeKey,
  type InviteRecord,
  type LinkedNarrativeMetadataRow,
  type MagicLinkRecord,
  type NonKinshipEntityType,
  type OptimisticConflictError,
  type ReadingSourceLinkedEntitiesResult,
  type RevisionAuthor,
  type RevisionBatchDigestMetadataPatch,
  type RevisionBatchInput,
  type RevisionId,
  type RevisionQuery,
  type Sha256Hex,
  type SlugLookupEntityType,
  type StoredEntityRecord,
  type StoredEntityRow,
  type StoredKinshipRow,
  storedRecordToEntityPayload,
  type UserRecord,
} from './contractsPrimitives.js';
export {
  type AdminDataSource,
  type ArchiveApiErrorShape,
  type ArchiveAuthProviders,
  type ArchiveCapabilities,
  type ArchiveDataSource,
  type ArchiveMcpAuthMode,
  type ArchiveSessionState,
  type CalendarTokenResponse,
  type CreatedAgentTokenResponse,
  type CreatedInviteResponse,
  type CreatedUserWithDeliveryResponse,
  type EntityWriteInput,
  type GeneratedPronunciationAudioResult,
  type GeneratePronunciationAudioInput,
  type InvitePreviewDestination,
  type InvitePreviewDestinationKind,
  type InvitePreviewResponse,
  type InvitePreviewStatus,
  isArchiveApiError,
  type OgPreviewDestinationResponse,
  type OgPreviewKeyResponse,
  type PersonalShareInviteResponse,
  type PodcastTokenResponse,
  type PronunciationLexicon,
  type PublicAgentTokenRecord,
  type SendInviteEmailResponse,
  type StaticFeedConfig,
  type UpsertPronunciationTermResult,
} from './contractsUi.js';
export type { AgentTokenScope, ApiErrorEnvelope, UserRole } from './schemas/revisions.js';
export type {
  AppliedPluginMigrationRecord,
  PluginDatabaseFactory,
  PluginDatabasePort,
  PluginSqlMigration,
  PluginSqlRunResult,
  PluginSqlStatement,
  PluginSqlValue,
};

export interface PrefetchedWriteContext {
  headRevisionId: RevisionId;
  livingPersonIds: ReadonlySet<string>;
  entities: Map<string, StoredEntityRecord | null>;
  batchIdExists?: boolean;
}

export interface EntityReadStore {
  /**
   * Optional stable object identity for isolate-lifetime read caches (for example, the underlying
   * `D1Database` binding when per-request repository wrappers are allocated). Callers caching
   * revision-scoped derived structures in a `WeakMap` should key on this object when present and
   * fall back to the store instance itself.
   */
  getCacheIdentity?(): object;
  getHeadRevisionId(): Promise<RevisionId>;
  getEntity(entityType: EntityType, entityId: string): Promise<StoredEntityRecord | null>;
  getEntityBySlug?(
    entityType: 'person' | 'place' | 'narrative',
    slugOrId: string
  ): Promise<StoredEntityRow | null>;
  /**
   * Batch-resolves active (non-deleted) entities by slug or entity ID, returning raw stored rows
   * keyed by `entitySlugLookupCompositeKey(key.entityType, key.slugOrId)` (unfiltered for living-person
   * privacy; callers must apply living-person redaction).
   */
  getEntitiesBySlugsBatch?(
    keys: readonly EntitySlugLookupKey[]
  ): Promise<Map<string, StoredEntityRow | null>>;
  getEntitiesBatch?(keys: readonly EntityLookupKey[]): Promise<Map<string, StoredEntityRecord | null>>;
  prefetchWriteContext?(
    keys: readonly EntityLookupKey[],
    options?: { readonly checkBatchId?: BatchId; readonly includeLivingIds?: boolean }
  ): Promise<PrefetchedWriteContext>;
  getLivingPersonIds(): Promise<ReadonlySet<string>>;
  /**
   * Loads minimal projected privacy fields for all active (non-deleted) `person` entities alongside
   * the current head revision ID in a single storage read, avoiding full `data_json` row transfers.
   *
   * Living-person privacy-filter state: returns raw unredacted person privacy slices; callers MUST
   * enforce fail-closed living-person redaction before exposing any derived output.
   */
  loadPersonPrivacySlices?(): Promise<{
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
  }>;
  /**
   * Returns `true` when `mediaUrl` (normalized across `/media/<key>`, `media/<key>`, bare `<key>`,
   * and `/sources/<key>` / `sources/<key>`) is referenced by any active or soft-deleted `media`
   * entity, active or historical `person.portrait_url` / `thumb_url`, or media-linked event
   * participant belonging to a currently living person.
   *
   * Implementations that support single-round-trip privacy checks may combine living-person
   * resolution and indexed media URL lookup in one storage batch. Always fails closed on
   * malformed `media` payloads.
   */
  isMediaUrlLinkedToLiving?(mediaUrl: string): Promise<boolean>;
  /**
   * Returns `true` when `mediaUrl` (normalized across `/media/<key>`, `media/<key>`, bare `<key>`,
   * and `/sources/<key>` / `sources/<key>`) is referenced by any active or soft-deleted `media`
   * entity, active or historical `person.portrait_url` / `thumb_url`, or media-linked event
   * participant belonging to a currently living person.
   */
  isMediaUrlLinkedToLivingPerson?(mediaUrl: string, livingPersonIds: ReadonlySet<string>): Promise<boolean>;
  /**
   * Batch-checks which URLs in `mediaUrls` (normalized across `/media/<key>`, `media/<key>`,
   * bare `<key>`, and `/sources/<key>` / `sources/<key>`) are referenced by any active or
   * soft-deleted `media` entity, active or historical `person.portrait_url` / `thumb_url`,
   * or media-linked event participant belonging to a currently living person.
   *
   * Returns the set of normalized canonical URLs (`/media/...` or `/sources/...`) linked to a
   * living person, always failing closed on malformed `media` or `event` payloads. When
   * `livingPersonIds` is omitted, implementations resolve current effective living people
   * (optionally in the same storage batch as the indexed media URL lookup).
   */
  findMediaUrlsLinkedToLiving?(
    mediaUrls: readonly string[],
    livingPersonIds?: ReadonlySet<string>
  ): Promise<ReadonlySet<string>>;
  /**
   * Lists active (non-deleted) `media` entities with `kind === 'portrait'` linked to `personId`
   * via `person_id` or `person_ids[]`. Raw store output; callers must enforce living-person privacy.
   */
  listPortraitMediaForPerson?(personId: string): Promise<readonly MediaItem[]>;
  /**
   * Lists lightweight metadata projections for active (non-deleted) `narrative` entities linked
   * to `personId` via trimmed `subject_person_id` or `person_ids[]`, omitting `body_md` prose.
   * Raw store output (unfiltered for living-person privacy; callers must apply living-person redaction).
   */
  listLinkedNarrativesForPerson?(personId: string): Promise<readonly LinkedNarrativeMetadataRow[]>;
  /**
   * Loads active (non-deleted) `event`, `media`, and `narrative` rows referencing `sourceId`
   * (via `event.sources[].source_id`, `media.source_id`, or `narrative.source_ids[]`) or
   * matching an event ID in `mappedEventIds`, alongside `has_malformed_active_event` so callers
   * can enforce fail-closed living-person redaction without scanning all active entities.
   * Raw store output (unfiltered for living-person privacy; callers must apply living-person redaction).
   */
  loadReadingSourceLinkedEntities?(
    sourceId: string,
    mappedEventIds?: readonly string[]
  ): Promise<ReadingSourceLinkedEntitiesResult>;
  /**
   * Loads active (non-deleted) entity rows for a subset of non-kinship entity types alongside the
   * current `head_revision_id`, sorted by `(entity_type, entity_id)`.
   * Raw store output (unfiltered for living-person privacy; callers must apply living-person redaction).
   */
  loadActiveEntitiesByTypes?(
    entityTypes: readonly NonKinshipEntityType[]
  ): Promise<ActiveEntitiesByTypesResult>;
  /**
   * Returns active (non-deleted) entity counts grouped by non-kinship `entity_type` alongside
   * the current `head_revision_id`, without loading `data_json` or `kinship_edges`.
   * Raw store output (unfiltered for living-person privacy; callers must apply living-person
   * privacy rules, e.g., combining `person` with `getLivingPersonIds()`).
   */
  getActiveEntityCounts?(): Promise<ActiveEntityCountsResult>;
  /**
   * Loads up to `MAX_KINSHIP_OG_EDGES + 1` active (non-deleted) kinship edges
   * `(from, to, relation)` alongside the current `head_revision_id`, sorted deterministically by
   * `(from, to, relation)` without reading the `entities` table. Returning at most
   * `MAX_KINSHIP_OG_EDGES + 1` rows prevents oversized graphs from materializing all rows before
   * callers enforce `MAX_KINSHIP_OG_EDGES`.
   * Raw store output (unfiltered for living-person privacy; callers must enforce living-person
   * redaction on endpoints and any displayed connector people).
   */
  loadActiveKinshipEdges?(): Promise<ActiveKinshipEdgesResult>;
  loadActiveSnapshot(): Promise<ArchiveRawSnapshot>;
}

export interface AtomicMutationStore {
  commitAtomicMutations(params: {
    batch_id: BatchId | null;
    author: RevisionAuthor;
    nowIso: string;
    operations: readonly AtomicMutationOp[];
    batchMetadata?: RevisionBatchInput;
  }): Promise<CommitMutationsResult>;
}

export interface RevisionLogStore {
  listRevisions(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
  }>;
  getRevisionById(revisionId: RevisionId): Promise<RevisionRecord | null>;
  getRevisionsByBatch(batchId: BatchId): Promise<readonly RevisionRecord[]>;
  upsertStewardReview(input: {
    target_kind: StewardReviewTargetKind;
    target_id: string;
    reviewer_id: string;
    reviewer_name: string;
    note: string | null;
    reviewed_at: string;
  }): Promise<StewardReviewStamp>;
  deleteStewardReview(targetKind: StewardReviewTargetKind, targetId: string): Promise<boolean>;
  listRevisionBatchesByIds?(batchIds: readonly string[]): Promise<ReadonlyMap<string, RevisionBatchMeta>>;
  updateRevisionBatchDigestMetadata?(
    batchId: BatchId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null>;
  upsertStandaloneRevisionDigestOverride?(
    revisionId: RevisionId,
    patch: RevisionBatchDigestMetadataPatch,
    actorId: string,
    updatedAt: string
  ): Promise<RevisionBatchMeta | null>;
  markBatchReverted?(batchId: BatchId, revertedAt: string): Promise<void>;
}

export interface TalkCommentStore {
  listTalkComments(entityType: EntityType, entityId: string): Promise<readonly TalkComment[]>;
  insertTalkComment(input: {
    entity_type: EntityType;
    entity_id: string;
    author_id: string;
    author_name: string;
    body_md: string;
    created_at: string;
  }): Promise<TalkComment>;
  softDeleteTalkComment(commentId: number, deletedAt: string): Promise<boolean>;
}

export interface AccessControlStore {
  getUser(email: string): Promise<UserRecord | null>;
  listUsers(): Promise<readonly UserRecord[]>;
  upsertUser(user: UserRecord): Promise<UserRecord>;
  updateUserRole(email: string, role: UserRole): Promise<UserRecord | null>;
  deleteUser(email: string): Promise<boolean>;
  touchUserLogin(email: string, atIso: string): Promise<void>;
  bumpUserCalendarTokenNonce?(email: string): Promise<number | null>;
  bumpUserPodcastTokenNonce?(email: string): Promise<number | null>;
  setUserResearchEmailOptOut?(email: string, optOut: boolean): Promise<boolean>;

  getInvite(token: string): Promise<InviteRecord | null>;
  listInvites(): Promise<readonly InviteRecord[]>;
  createInvite(invite: InviteRecord): Promise<InviteRecord>;
  recordInviteUse(token: string, atIso: string): Promise<void>;
  revokeInvite(token: string, atIso: string): Promise<boolean>;

  insertMagicLink(record: MagicLinkRecord): Promise<void>;
  getMagicLink?(tokenHash: Sha256Hex): Promise<MagicLinkRecord | null>;
  countRecentMagicLinks(email: string, sinceIso: string): Promise<number>;
  consumeMagicLink(tokenHash: Sha256Hex, nowIso: string): Promise<MagicLinkRecord | null>;

  countRecentPersonalShareEmails?(senderEmail: string, sinceIso: string): Promise<number>;
  recordPersonalShareEmailSend?(senderEmail: string, sentAtIso: string): Promise<void>;

  findActiveAgentTokenByHash(tokenHash: Sha256Hex): Promise<AgentTokenRecord | null>;
  listAgentTokens(): Promise<readonly AgentTokenRecord[]>;
  createAgentToken(record: AgentTokenRecord): Promise<AgentTokenRecord>;
  revokeAgentToken(tokenId: string, atIso: string): Promise<boolean>;
}

export interface ArchiveRepository
  extends EntityReadStore,
    AtomicMutationStore,
    RevisionLogStore,
    TalkCommentStore,
    AccessControlStore {
  readonly adapterKind?: string;
}

export interface CachedBundleMetadata {
  readonly etag: string;
  readonly revision_id: RevisionId;
  readonly byteLength: number;
  readonly generated_at: string;
}

export interface CachedBundleObject {
  etag: string;
  revision_id: RevisionId;
  body: ReadableStream<Uint8Array> | string;
  byteLength: number;
  generated_at: string;
  readonly parsedBundle?: ArchiveBundle;
}

export interface BundleCache {
  readonly adapterKind?: string;
  hasWarmMemo?(): boolean;
  headCached?(): Promise<{ status: 'hit'; metadata: CachedBundleMetadata } | { status: 'miss' }>;
  getCachedFromMemo?(
    ifNoneMatch: string | null,
    expectedRevisionId: RevisionId
  ):
    | { status: 'not_modified'; etag: string }
    | { status: 'hit'; object: CachedBundleObject }
    | { status: 'miss' };
  getCached(
    ifNoneMatch: string | null
  ): Promise<
    | { status: 'not_modified'; etag: string }
    | { status: 'hit'; object: CachedBundleObject }
    | { status: 'miss' }
  >;
  rebuildAndStore(snapshot: ArchiveRawSnapshot): Promise<CachedBundleObject>;
  applyMutationsAndStore?(
    previous: ArchiveBundle,
    mutations: readonly RevisionRecord[]
  ): Promise<CachedBundleObject>;
  tryApplyMutationsFromMemo?(mutations: readonly RevisionRecord[]): Promise<CachedBundleObject | null>;
}

export type MediaByteRange = { offset: number; length?: number } | { suffix: number };

export interface ResolvedMediaByteRange {
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

/**
 * Resolves a syntactic {@link MediaByteRange} against an object's total byte length.
 * Returns `null` when the object is empty or the range is unsatisfiable per RFC 9110.
 */
export function resolveMediaByteRange(
  range: MediaByteRange,
  totalBytes: number
): ResolvedMediaByteRange | null {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    return null;
  }
  if ('suffix' in range) {
    if (!Number.isSafeInteger(range.suffix) || range.suffix <= 0) {
      return null;
    }
    const start = Math.max(0, totalBytes - range.suffix);
    const end = totalBytes - 1;
    return { start, end, length: end - start + 1 };
  }
  if (!Number.isSafeInteger(range.offset) || range.offset < 0 || range.offset >= totalBytes) {
    return null;
  }
  if (range.length !== undefined) {
    if (!Number.isSafeInteger(range.length) || range.length <= 0) {
      return null;
    }
    const end = Math.min(totalBytes - 1, range.offset + range.length - 1);
    return { start: range.offset, end, length: end - range.offset + 1 };
  }
  const end = totalBytes - 1;
  return { start: range.offset, end, length: end - range.offset + 1 };
}

/**
 * Thrown by {@link MediaStore.get} when a requested byte range cannot be satisfied for the stored object.
 */
export class MediaRangeNotSatisfiableError extends Error {
  readonly totalBytes: number;

  constructor(totalBytes: number, message = 'Requested byte range is not satisfiable.') {
    super(message);
    this.name = 'MediaRangeNotSatisfiableError';
    this.totalBytes = totalBytes;
  }
}

export interface StoredMediaObject {
  key: string;
  contentType: string;
  sizeBytes: number;
  sha256?: Sha256Hex;
  etag?: string;
  body: ReadableStream<Uint8Array>;
  range?: { start: number; end: number; total: number };
}

export interface MediaMultipartUploadHandle {
  readonly uploadId: string;
  readonly key: string;
}

export interface MediaMultipartUploadedPart {
  readonly partNumber: number;
  readonly etag: string;
}

export interface MediaStore {
  readonly adapterKind?: string;
  head(key: string): Promise<{
    exists: boolean;
    sizeBytes?: number;
    contentType?: string;
    sha256?: Sha256Hex;
    etag?: string;
  }>;
  put(params: {
    key: string;
    body: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>;
    contentType: string;
    sha256?: Sha256Hex | undefined;
  }): Promise<void>;
  get(key: string, options?: { range?: MediaByteRange }): Promise<StoredMediaObject | null>;
  delete?(key: string): Promise<void>;
  createMultipartUpload?(
    key: string,
    options?: {
      readonly contentType?: string | undefined;
      readonly sha256?: Sha256Hex | undefined;
    }
  ): Promise<MediaMultipartUploadHandle>;
  uploadMultipartPart?(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Uint8Array | ReadableStream<Uint8Array>
  ): Promise<MediaMultipartUploadedPart>;
  completeMultipartUpload?(
    key: string,
    uploadId: string,
    parts: readonly MediaMultipartUploadedPart[]
  ): Promise<void>;
  abortMultipartUpload?(key: string, uploadId: string): Promise<void>;
}

export interface AssetHandler {
  fetch(request: Request): Promise<Response>;
}

export interface TransactionalEmailMessage {
  readonly to: string;
  readonly from: string;
  readonly fromName?: string;
  readonly replyTo?: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
}

export interface EmailSender {
  readonly adapterKind?: string;
  readonly configured?: boolean;
  sendMagicLink(params: {
    toEmail: string;
    siteTitle: string;
    magicLinkUrl: string;
    expiresMinutes: number;
  }): Promise<void>;
  sendEmail?(message: TransactionalEmailMessage): Promise<{ messageId?: string }>;
}

export interface AuthProvider {
  readonly id: string;
  readonly configured?: boolean;
  buildAuthorizationUrl(params: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
    prompt?: 'select_account' | 'consent';
  }): string;
  exchangeCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ email: string; displayName: string; emailVerified: boolean }>;
}

export type CallerPrincipal =
  | { kind: 'anonymous' }
  | { kind: 'invite_viewer'; invite_token: string; label: string }
  | { kind: 'user'; email: string; display_name: string; role: UserRole }
  | { kind: 'agent'; token_id: string; label: string; scope: AgentTokenScope };

export type PluginRouteMinRole = 'public' | 'archive_read' | 'viewer' | 'editor' | 'admin';

/**
 * Per-request execution context passed to {@link KinloomServerPluginRoute.handle}.
 *
 * @remarks
 * Inspect `ctx.mode` (`'public'` vs `'private'`) and query `ctx.ports.repository.getLivingPersonIds()`
 * or `ctx.ports.bundleCache.getCached()` before returning person or event records so plugin
 * endpoints enforce the archive's living-person privacy policy.
 */
export interface KinloomServerPluginContext {
  request: Request;
  url: URL;
  principal: CallerPrincipal;
  siteConfig: KinloomSiteConfig;
  ports: KinloomServerPorts;
  /** Effective archive visibility mode ('private' or 'public'). */
  mode?: 'private' | 'public';
  /** Scoped database port when plugin declares databaseNamespace and host provides pluginDatabaseFactory. */
  pluginDb?: PluginDatabasePort;
  /**
   * Derives a domain-separated deterministic HMAC signing key for this plugin without exposing
   * the host sessionSecret. Safe across Cloudflare Worker isolates.
   */
  readonly derivePluginSigningKey?: (purpose?: string) => Promise<string>;
}

export interface KinloomServerPluginStatusContext {
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
}

export interface KinloomServerPluginScheduledContext {
  readonly cron: string;
  readonly scheduledTime: number;
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly siteOrigin?: string | undefined;
  readonly pluginDb?: PluginDatabasePort | undefined;
  readonly derivePluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export interface KinloomServerPluginVersionUpdatedEvent {
  readonly previousVersion: string | null;
  readonly targetVersion: string;
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly pluginDb?: PluginDatabasePort | undefined;
  readonly siteOrigin?: string | undefined;
}

export interface KinloomServerPluginUserDeletedEvent {
  readonly email: string;
  readonly deletedAt: string;
  readonly pluginDb?: PluginDatabasePort | undefined;
}

/**
 * HTTP route registration exposed by a {@link KinloomServerPlugin}.
 *
 * @remarks
 * The host enforces CSRF protection and `minRole` authorization before invoking `handle`.
 */
export interface KinloomServerPluginRoute {
  method: string;
  pathPrefix: string;
  minRole: PluginRouteMinRole;
  /**
   * Explicitly exempts a `minRole: 'public'` route from browser CSRF origin enforcement
   * (for example RFC 8058 one-click unsubscribe or cryptographically verified webhooks).
   * Forbidden for any non-public `minRole` (validated at server startup).
   */
  readonly csrfExempt?: boolean;
  handle(ctx: KinloomServerPluginContext): Promise<Response>;
}

export interface KinloomServerPluginReadonlySettingsContext {
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly values: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly configuredSecrets: Readonly<Record<string, boolean>>;
}

export interface KinloomServerPluginSettingsUpdatedEvent {
  readonly values: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly configuredSecrets: Readonly<Record<string, boolean>>;
}

/**
 * Core server plugin contract shared across `@kinloom/core`, `@kinloom/server`, and `@kinloom/worker`.
 *
 * @remarks
 * Plugins execute in the order declared in the host configuration array. Any plugin that
 * serves or exports archive data must respect `ctx.mode` and living-person privacy rules.
 */
export interface KinloomServerPlugin {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly status?: PluginRuntimeStatus;
  readonly changelog?: readonly ChangelogEntry[];
  readonly documentation?: PluginDocumentation;
  readonly routes?: readonly KinloomServerPluginRoute[];
  readonly settingsSchema?: PluginSettingsSchema;
  /** Optional SQL namespace segment (for example 'recipes' -> tables must start with 'plugin_recipes_'). */
  readonly databaseNamespace?: string;
  /** Ordered, idempotent DDL migrations owned by this plugin. Requires databaseNamespace. */
  readonly migrations?: readonly PluginSqlMigration[];
  /** Optional declarative MCP tools contributed to the opt-in kinloom-mcp-server host. */
  readonly mcpTools?: readonly KinloomMcpToolContribution[];
  /** Optional declarative MCP resources contributed to the opt-in kinloom-mcp-server host. */
  readonly mcpResources?: readonly KinloomMcpResourceContribution[];
  /** Optional declarative MCP prompts contributed to the opt-in kinloom-mcp-server host. */
  readonly mcpPrompts?: readonly KinloomMcpPromptContribution[];
  getStatus?(
    ctx?: KinloomServerPluginStatusContext
  ): PluginStatusProbeResult | Promise<PluginStatusProbeResult>;
  getReadonlySettings?(
    ctx: KinloomServerPluginReadonlySettingsContext
  ):
    | Readonly<Record<string, PluginSettingScalarValue>>
    | Promise<Readonly<Record<string, PluginSettingScalarValue>>>;
  onSettingsUpdated?(event: KinloomServerPluginSettingsUpdatedEvent): void | Promise<void>;
  onRevisionCommitted?(event: {
    revisions: readonly RevisionRecord[];
    headRevisionId: RevisionId;
  }): Promise<void>;
  onScheduled?(ctx: KinloomServerPluginScheduledContext): Promise<void>;
  onUserDeleted?(event: KinloomServerPluginUserDeletedEvent): Promise<void>;
  onPluginVersionUpdated?(event: KinloomServerPluginVersionUpdatedEvent): Promise<void>;
}

export interface StoredPluginSettingsRecord {
  readonly plugin_id: string;
  readonly values: Readonly<Record<string, PluginSettingScalarValue>>;
  readonly updated_at: string;
  readonly updated_by: string;
}

export interface StoredPluginSecretMetadata {
  readonly configured: boolean;
  readonly updated_at: string | null;
}

export interface PluginSettingsStore {
  readonly adapterKind?: string;
  getSettings(pluginId: string): Promise<StoredPluginSettingsRecord | null>;
  getSecretMetadata(pluginId: string): Promise<Readonly<Record<string, StoredPluginSecretMetadata>>>;
  getSecretValue?(pluginId: string, fieldKey: string): Promise<string | null>;
  savePluginSettings(params: {
    readonly pluginId: string;
    readonly values: Readonly<Record<string, PluginSettingScalarValue>>;
    readonly secretMutations: readonly PluginSettingsSecretWriteOp[];
    readonly updatedBy: string;
    readonly updatedAt: string;
  }): Promise<{
    readonly settings: StoredPluginSettingsRecord;
    readonly secretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>;
  }>;
}

export type PronunciationPhonemeMode = 'ipa' | 'arpabet' | 'plain';

export interface PronunciationAudioResult {
  bytes: Uint8Array;
  contentType: string;
  ext: 'wav' | 'mp3';
}

export interface PronunciationAudioGenerator {
  readonly adapterKind?: string;
  generate(params: {
    text: string;
    phonetic?: string;
    ipa?: string;
    language?: string;
    voice?: string;
    phonemeMode?: PronunciationPhonemeMode;
  }): Promise<PronunciationAudioResult>;
}

export interface PronunciationEnvDefaults {
  readonly geminiApiKey?: string;
  readonly geminiModel?: string;
  readonly googleCloudTtsApiKey?: string;
  readonly gcpProjectId?: string;
  readonly chirpVoice?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PronunciationLexiconStore {
  readonly adapterKind?: string;
  list(): Promise<Record<string, Pronunciation>>;
  upsert(term: string, entry: Pronunciation, updatedBy: string, updatedAt: string): Promise<Pronunciation>;
  delete(term: string): Promise<void>;
}

export interface StoredUserOnboardingRecord {
  readonly email: string;
  readonly state: UserOnboardingState;
  readonly first_login_pending: boolean;
}

export interface UserOnboardingStore {
  readonly adapterKind?: string;
  get(email: string): Promise<StoredUserOnboardingRecord | null>;
  markFirstLoginIfUnset(email: string, nowIso: string): Promise<StoredUserOnboardingRecord>;
  patch(
    email: string,
    mutation: UpdateOnboardingStateRequest,
    nowIso: string
  ): Promise<StoredUserOnboardingRecord>;
}

/**
 * Runtime-agnostic headless browser binding capable of rendering HTML to PDF
 * (for example Cloudflare Workers Browser Rendering `env.BROWSER`).
 */
export interface BrowserRenderBinding {
  quickAction(action: 'pdf', payload: Record<string, unknown>): Promise<Response>;
  fetch?(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Hexagonal port container injected into Kinloom server handlers and plugins.
 */
export interface KinloomServerPorts {
  repository: ArchiveRepository;
  bundleCache: BundleCache;
  mediaStore: MediaStore;
  emailSender: EmailSender;
  authProvider?: AuthProvider;
  clock: Clock;
  assetHandler?: AssetHandler;
  pronunciationGenerator?: PronunciationAudioGenerator;
  pronunciationEnv?: PronunciationEnvDefaults;
  pronunciationLexiconStore?: PronunciationLexiconStore;
  pluginSettingsStore?: PluginSettingsStore;
  pluginDatabaseFactory?: PluginDatabaseFactory;
  userOnboardingStore?: UserOnboardingStore;
  discussionStore?: DiscussionStore;
  browserBinding?: BrowserRenderBinding;
  /** Optional generic runtime bindings bag for plugin-specific platform bindings. */
  runtimeBindings?: Readonly<Record<string, unknown>>;
  plugins?: readonly KinloomServerPlugin[];
}

export type { ApiErrorEnvelope as KinloomApiErrorEnvelope };
