import type {
  AgentTokenRecord,
  BatchId,
  InviteRecord,
  OptimisticConflictError,
  RevisionId,
  RevisionQuery,
  UserRecord,
} from './contractsPrimitives.js';
import type { AdminDocsResponse } from './schemas/adminDocs.js';
import type { ChangeKind } from './schemas/changeKind.js';
import type { AdminChangelogsResponse } from './schemas/changelogs.js';
import type { AdminDiagnosticsReport } from './schemas/diagnostics.js';
import type {
  ArchiveBundle,
  MediaChecklistItem,
  MediaItem,
  Pronunciation,
  ReadingsBundle,
} from './schemas/entities.js';
import type { OnboardingSessionResponse, UpdateOnboardingStateRequest } from './schemas/onboarding.js';
import type { PluginSettingsSnapshot, PluginSettingsUpdateRequest } from './schemas/pluginSettings.js';
import type {
  AgentTokenScope,
  EntityPayload,
  EntityType,
  RevisionBatchMeta,
  RevisionRecord,
  StewardReviewStamp,
  TalkComment,
  UserRole,
} from './schemas/revisions.js';
import type {
  AdminSiteUpdatesResponse,
  ApplySiteUpdateRequest,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  UpdateSiteUpdatePolicyRequest,
} from './schemas/siteUpdates.js';

export type PronunciationLexicon = Record<string, Pronunciation>;

export interface ArchiveApiErrorShape {
  readonly status: number;
  readonly code: string;
  readonly message?: string;
  readonly details?: unknown;
}

export function isArchiveApiError(err: unknown): err is ArchiveApiErrorShape {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  return (
    typeof candidate.status === 'number' &&
    Number.isFinite(candidate.status) &&
    typeof candidate.code === 'string' &&
    candidate.code.length > 0 &&
    (candidate.message === undefined || typeof candidate.message === 'string')
  );
}

export interface UpsertPronunciationTermResult {
  readonly term: string;
  readonly pronunciation: Pronunciation | null;
  readonly pronunciations: PronunciationLexicon;
}

export interface GeneratePronunciationAudioInput {
  readonly entity_type: 'person' | 'place';
  readonly entity_id: string;
  readonly text?: string;
  readonly phonetic?: string;
  readonly ipa?: string;
  readonly language?: string;
  readonly voice?: string;
}

export interface GeneratedPronunciationAudioResult {
  readonly audio_url: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly deduplicated?: boolean;
}

export interface ArchiveAuthProviders {
  google: boolean;
  magicLink: boolean;
}

export interface ArchiveSessionState {
  authenticated: boolean;
  principal_kind: 'anonymous' | 'invite_viewer' | 'user';
  email?: string;
  displayName?: string;
  role?: 'admin' | 'editor' | 'viewer';
  inviteLabel?: string;
}

export type ArchiveMcpAuthMode = 'bearer' | 'oauth' | 'public_anonymous';

export interface ArchiveCapabilities {
  canEdit: boolean;
  canUploadMedia: boolean;
  hasRevisionHistory: boolean;
  hasTalk: boolean;
  canManageSite: boolean;
  canCreateInvites?: boolean;
  canReadArchive?: boolean;
  canSendEmail?: boolean;
  hasReadings?: boolean;
  hasMediaChecklist?: boolean;
  /** True when the archive backend exposes an active remote MCP endpoint for AI assistants. */
  hasMcp?: boolean;
  /** Optional canonical remote MCP endpoint URL when hasMcp is true (defaults to <origin>/mcp). */
  mcpEndpointUrl?: string;
  /** Active authentication mode for the remote MCP endpoint when hasMcp is true. */
  mcpAuthMode?: ArchiveMcpAuthMode;
}

export interface PersonalShareInviteResponse {
  readonly invite: InviteRecord;
  readonly invite_url: string;
  readonly share_url: string;
  readonly reused: boolean;
}

export interface OgPreviewKeyResponse {
  readonly key: string | null;
  readonly query_param: 'og';
}

export interface OgPreviewDestinationResponse {
  readonly destination: InvitePreviewDestination | null;
}

export interface EntityWriteInput {
  entity_id?: string;
  data: EntityPayload;
  expected_parent_revision_id?: RevisionId;
  merge?: boolean;
  summary: string;
  has_primary_source: boolean;
  change_kind?: ChangeKind | undefined;
}

export type PublicAgentTokenRecord = Omit<AgentTokenRecord, 'token_hash'>;

export interface CreatedUserWithDeliveryResponse {
  readonly user: UserRecord;
  readonly email_sent: boolean;
  readonly email_error?: string;
}

export interface CreatedInviteResponse {
  invite: InviteRecord;
  invite_url: string;
  email_sent?: boolean;
  email_error?: string;
}

export interface SendInviteEmailResponse {
  readonly email_sent: boolean;
  readonly recipient_email: string;
  readonly share_url?: string;
}

export interface CreatedAgentTokenResponse {
  token_id: string;
  label: string;
  scope: AgentTokenScope;
  plaintext_secret: string;
}

export interface AdminDataSource {
  listUsers(): Promise<readonly UserRecord[]>;
  createUser?(input: {
    email: string;
    display_name: string;
    role: UserRole;
    send_welcome_email?: boolean;
  }): Promise<UserRecord>;
  createUserWithDelivery?(input: {
    email: string;
    display_name: string;
    role: UserRole;
    send_welcome_email?: boolean;
  }): Promise<CreatedUserWithDeliveryResponse>;
  updateUserRole(email: string, input: { role: UserRole; display_name?: string }): Promise<UserRecord>;
  deleteUser?(email: string): Promise<void>;
  listInvites(): Promise<readonly InviteRecord[]>;
  createInvite(input: {
    label: string;
    expires_in_days?: number;
    recipient_email?: string;
    personal_note?: string;
  }): Promise<CreatedInviteResponse>;
  sendInviteEmail?(
    token: string,
    input: { recipient_email: string; personal_note?: string }
  ): Promise<SendInviteEmailResponse>;
  revokeInvite(token: string): Promise<void>;
  listAgentTokens(): Promise<readonly PublicAgentTokenRecord[]>;
  createAgentToken(input: { label: string; scope: AgentTokenScope }): Promise<CreatedAgentTokenResponse>;
  revokeAgentToken(tokenId: string): Promise<void>;
  getSystemDiagnostics?(): Promise<AdminDiagnosticsReport>;
  getChangelogs?(): Promise<AdminChangelogsResponse>;
  getAdminDocs?(): Promise<AdminDocsResponse>;
  getPluginSettings?(): Promise<readonly PluginSettingsSnapshot[]>;
  updatePluginSettings?(
    pluginId: string,
    input: PluginSettingsUpdateRequest
  ): Promise<PluginSettingsSnapshot>;
  getSiteUpdates?(): Promise<AdminSiteUpdatesResponse>;
  checkSiteUpdates?(): Promise<AdminSiteUpdatesResponse>;
  updateSiteUpdatePolicy?(input: UpdateSiteUpdatePolicyRequest): Promise<AdminSiteUpdatesResponse>;
  applySiteUpdate?(input: ApplySiteUpdateRequest): Promise<SiteUpdateMutationResponse>;
  rollbackSiteUpdate?(input: RollbackSiteUpdateRequest): Promise<SiteUpdateMutationResponse>;
}

export type InvitePreviewStatus = 'active' | 'expired' | 'revoked' | 'not_found';

export type InvitePreviewDestinationKind =
  | 'person'
  | 'place'
  | 'tree'
  | 'map'
  | 'kinship'
  | 'stories'
  | 'story'
  | 'recipes'
  | 'recipe'
  | 'book'
  | 'podcast'
  | 'time'
  | 'evidence'
  | 'places'
  | 'media';

export interface InvitePreviewDestination {
  readonly kind: InvitePreviewDestinationKind;
  readonly title: string;
  readonly description?: string | undefined;
  readonly imageUrl?: string | undefined;
}

export interface InvitePreviewResponse {
  readonly status: InvitePreviewStatus;
  readonly label?: string | null;
  readonly expires_at?: string | null;
  readonly destination?: InvitePreviewDestination | null;
}

export interface CalendarTokenResponse {
  readonly token: string;
  readonly feed_url: string;
  readonly webcal_url: string;
  readonly archive_mode: 'public' | 'private';
}

export interface PodcastTokenResponse {
  readonly token: string;
  readonly feed_url: string;
  readonly podcast_url: string;
  readonly archive_mode: 'public' | 'private';
}

export interface StaticFeedConfig {
  readonly calendarUrl: string | null;
  readonly podcastUrl: string | null;
}

export interface ArchiveDataSource {
  readonly admin?: AdminDataSource;
  loadArchive(options?: { ifNoneMatch?: string }): Promise<{
    bundle: ArchiveBundle;
    etag: string | null;
    notModified: boolean;
  }>;
  loadReadings(): Promise<ReadingsBundle | null>;
  loadMediaChecklist?(): Promise<MediaChecklistItem[]>;
  getCalendarToken?(): Promise<CalendarTokenResponse>;
  rotateCalendarToken?(): Promise<CalendarTokenResponse>;
  getPodcastToken?(): Promise<PodcastTokenResponse>;
  rotatePodcastToken?(): Promise<PodcastTokenResponse>;
  getStaticFeeds?(options?: { readonly canonicalUrl?: string | null | undefined }): StaticFeedConfig;
  getSession?(): Promise<{
    session: ArchiveSessionState;
    capabilities: ArchiveCapabilities;
    authProviders?: ArchiveAuthProviders;
  }>;
  getOnboardingState?(options?: { signal?: AbortSignal }): Promise<OnboardingSessionResponse>;
  updateOnboardingState?(
    patch: UpdateOnboardingStateRequest,
    options?: { signal?: AbortSignal }
  ): Promise<OnboardingSessionResponse>;

  getEntity?(
    entityType: EntityType,
    entityId: string
  ): Promise<{
    entity: EntityPayload;
    current_revision_id: RevisionId;
    has_primary_source: boolean;
    deleted_at: string | null;
    updated_at: string;
  }>;
  createEntity?(
    entityType: EntityType,
    input: EntityWriteInput
  ): Promise<{
    entity: EntityPayload;
    revision: RevisionRecord;
    etag: string;
  }>;
  updateEntity?(
    entityType: EntityType,
    entityId: string,
    input: EntityWriteInput,
    options?: { signal?: AbortSignal }
  ): Promise<
    | { ok: true; entity: EntityPayload; revision: RevisionRecord; etag: string }
    | { ok: false; conflict: OptimisticConflictError }
  >;
  deleteEntity?(
    entityType: EntityType,
    entityId: string,
    input: { expected_parent_revision_id: RevisionId; summary: string }
  ): Promise<{ revision: RevisionRecord; etag: string }>;
  restoreEntity?(
    entityType: EntityType,
    entityId: string,
    input: { expected_parent_revision_id: RevisionId; data?: EntityPayload; summary: string }
  ): Promise<{ entity: EntityPayload; revision: RevisionRecord; etag: string }>;

  listRevisions?(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
    total?: number;
    batches?: Readonly<Record<string, RevisionBatchMeta>>;
  }>;
  revertRevision?(
    revisionId: RevisionId,
    summary?: string
  ): Promise<{
    revision: RevisionRecord;
    etag: string;
  }>;
  revertBatch?(
    batchId: BatchId,
    summary?: string
  ): Promise<{
    revisions: readonly RevisionRecord[];
    etag: string;
  }>;
  markRevisionReviewed?(
    revisionId: RevisionId,
    note?: string | null
  ): Promise<{ review: StewardReviewStamp }>;
  clearRevisionReview?(revisionId: RevisionId): Promise<void>;
  markBatchReviewed?(batchId: BatchId, note?: string | null): Promise<{ review: StewardReviewStamp }>;
  clearBatchReview?(batchId: BatchId): Promise<void>;

  uploadMedia?(
    formData: FormData,
    options?: { signal?: AbortSignal }
  ): Promise<{
    media: MediaItem;
    url: string;
    revision: RevisionRecord;
    etag: string;
  }>;

  listTalkComments?(entityType: EntityType, entityId: string): Promise<readonly TalkComment[]>;
  postTalkComment?(entityType: EntityType, entityId: string, bodyMd: string): Promise<TalkComment>;
  deleteTalkComment?(entityType: EntityType, entityId: string, commentId: number): Promise<void>;

  requestMagicLink?(
    email: string,
    options?: { next?: string; inviteToken?: string; signal?: AbortSignal }
  ): Promise<{ sent: boolean }>;
  logout?(): Promise<void>;

  loadPronunciations?(options?: { signal?: AbortSignal }): Promise<PronunciationLexicon | undefined>;
  upsertPronunciationTerm?(
    term: string,
    entry: Pronunciation,
    options?: { signal?: AbortSignal }
  ): Promise<UpsertPronunciationTermResult>;
  generatePronunciationAudio?(
    input: GeneratePronunciationAudioInput,
    options?: { signal?: AbortSignal }
  ): Promise<GeneratedPronunciationAudioResult>;
  getGoogleSignInUrl?(returnTo?: string, options?: { selectAccount?: boolean; inviteToken?: string }): string;
  previewInvite?(
    token: string,
    options?: { next?: string; signal?: AbortSignal }
  ): Promise<InvitePreviewResponse>;
  getInviteGuestPreviewUrl?(token: string, nextPath?: string): string;
  getOrCreatePersonalShareInvite?(input?: {
    next?: string;
    label?: string;
  }): Promise<PersonalShareInviteResponse>;
  sendPersonalShareInviteEmail?(input: {
    recipient_email: string;
    personal_note?: string;
    next?: string;
    page_title?: string;
    include_invite?: boolean;
  }): Promise<SendInviteEmailResponse>;
  mintOgPreviewKey?(
    input: { readonly path: string },
    options?: { readonly signal?: AbortSignal }
  ): Promise<OgPreviewKeyResponse>;
  previewOgDestination?(
    input: { readonly path: string; readonly og: string },
    options?: { readonly signal?: AbortSignal }
  ): Promise<OgPreviewDestinationResponse>;
}
