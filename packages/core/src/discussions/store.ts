import type {
  DiscussionAnchor,
  DiscussionAnchorKind,
  DiscussionAuthorRole,
  DiscussionEntityType,
  DiscussionLinkedSource,
  DiscussionThreadKind,
  DiscussionThreadStatus,
} from './schemas.js';

/**
 * Internal stored discussion comment record including raw `author_id` email.
 * Never serialize directly to HTTP responses; project through `DiscussionService`.
 */
export interface StoredDiscussionComment {
  readonly comment_id: string;
  readonly thread_id: string;
  readonly author_id: string;
  readonly author_key: string;
  readonly author_name: string;
  readonly author_role: DiscussionAuthorRole;
  readonly body_md: string;
  readonly is_resolution: boolean;
  readonly created_at: string;
  readonly edited_at: string | null;
  readonly deleted_at: string | null;
}

/**
 * Internal stored discussion thread record including raw `author_id` and `claimed_by_email`.
 * Never serialize directly to HTTP responses; project through `DiscussionService`.
 */
export interface StoredDiscussionThread {
  readonly thread_id: string;
  readonly entity_type: DiscussionEntityType;
  readonly entity_id: string;
  readonly revision_id: number;
  readonly anchor_kind: DiscussionAnchorKind;
  readonly anchor: DiscussionAnchor;
  readonly thread_kind: DiscussionThreadKind;
  readonly status: DiscussionThreadStatus;
  readonly author_id: string;
  readonly author_key: string;
  readonly author_name: string;
  readonly notify_on_complete: boolean;
  readonly claimed_by_email: string | null;
  readonly claimed_by_name: string | null;
  readonly resolution_summary: string | null;
  readonly linked_sources: readonly DiscussionLinkedSource[];
  readonly completion_email_sent_at: string | null;
  readonly completion_email_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
  readonly deleted_at: string | null;
}

export interface StoredDiscussionThreadWithComments extends StoredDiscussionThread {
  readonly comments: readonly StoredDiscussionComment[];
}

export interface InsertStoredDiscussionCommentInput {
  readonly comment_id: string;
  readonly thread_id: string;
  readonly author_id: string;
  readonly author_key: string;
  readonly author_name: string;
  readonly author_role: DiscussionAuthorRole;
  readonly body_md: string;
  readonly is_resolution: boolean;
  readonly created_at: string;
}

export interface CreateStoredDiscussionThreadInput {
  readonly thread_id: string;
  readonly entity_type: DiscussionEntityType;
  readonly entity_id: string;
  readonly revision_id: number;
  readonly anchor: DiscussionAnchor;
  readonly thread_kind: DiscussionThreadKind;
  readonly author_id: string;
  readonly author_key: string;
  readonly author_name: string;
  readonly notify_on_complete: boolean;
  readonly created_at: string;
  readonly opening_comment: InsertStoredDiscussionCommentInput;
}

export interface ClaimStoredResearchRequestInput {
  readonly thread_id: string;
  readonly claimed_by_email: string;
  readonly claimed_by_name: string;
  readonly updated_at: string;
}

export interface CompleteStoredResearchRequestInput {
  readonly thread_id: string;
  readonly resolution_summary: string;
  readonly linked_sources: readonly DiscussionLinkedSource[];
  readonly resolution_comment: InsertStoredDiscussionCommentInput;
  readonly completed_at: string;
}

export interface RecordCompletionEmailSentInput {
  readonly thread_id: string;
  readonly sent_at: string;
  readonly email_id: string | null;
}

export interface ClaimCompletionEmailDispatchInput {
  readonly thread_id: string;
  readonly claim_token: string;
}

export interface ReleaseCompletionEmailClaimInput {
  readonly thread_id: string;
  readonly claim_token: string;
}

export interface SoftDeleteDiscussionCommentResult {
  readonly deleted: boolean;
  readonly threadDeleted: boolean;
}

export interface ListDiscussionThreadsInWindowInput {
  readonly from: string;
  readonly to: string;
  readonly limit?: number | undefined;
}

export interface ClaimDiscussionNotificationCooldownInput {
  readonly thread_id: string;
  readonly recipient_email: string;
  readonly now_iso: string;
  readonly cooldown_cutoff_iso: string;
}

export interface ReleaseDiscussionNotificationCooldownInput {
  readonly thread_id: string;
  readonly recipient_email: string;
  readonly sent_at: string;
}

export interface ResearchQueueCounts {
  readonly all: number;
  readonly open: number;
  readonly in_progress: number;
  readonly answered: number;
}

/**
 * Thrown by {@link DiscussionStore.insertComment} when the target thread does not exist or was soft-deleted.
 */
export class DiscussionThreadNotFoundError extends Error {
  readonly threadId: string;

  constructor(threadId: string) {
    super(`Discussion thread '${threadId}' does not exist.`);
    this.name = 'DiscussionThreadNotFoundError';
    this.threadId = threadId;
  }
}

/**
 * Focused storage port for anchored discussion threads, replies, and researcher queue workflows.
 * Implemented by both `InMemoryDiscussionStore` and `D1DiscussionStore`.
 */
export interface DiscussionStore {
  readonly adapterKind?: string;
  listThreadsForEntity(
    entityType: DiscussionEntityType,
    entityId: string
  ): Promise<readonly StoredDiscussionThreadWithComments[]>;
  /**
   * Batch-lists active (non-deleted) discussion threads and comments across multiple entities
   * of the same `entityType`, sorted deterministically by `created_at ASC`.
   * Raw store output (callers must enforce living-person privacy filtering).
   */
  listThreadsForEntities?(
    entityType: DiscussionEntityType,
    entityIds: readonly string[]
  ): Promise<readonly StoredDiscussionThreadWithComments[]>;
  getThreadById(threadId: string): Promise<StoredDiscussionThreadWithComments | null>;
  getCommentById(commentId: string): Promise<StoredDiscussionComment | null>;
  countRecentCommentsByAuthor(authorId: string, sinceIso: string): Promise<number>;
  createThreadWithOpeningComment(
    input: CreateStoredDiscussionThreadInput
  ): Promise<StoredDiscussionThreadWithComments>;
  insertComment(input: InsertStoredDiscussionCommentInput): Promise<StoredDiscussionComment>;
  softDeleteComment(commentId: string, deletedAt: string): Promise<SoftDeleteDiscussionCommentResult>;
  countResearchRequestsByStatus(): Promise<ResearchQueueCounts>;
  listResearchRequests(
    status?: DiscussionThreadStatus
  ): Promise<readonly StoredDiscussionThreadWithComments[]>;
  claimResearchRequest(
    input: ClaimStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null>;
  completeResearchRequest(
    input: CompleteStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null>;
  claimCompletionEmailDispatch(input: ClaimCompletionEmailDispatchInput): Promise<boolean>;
  releaseCompletionEmailClaim(input: ReleaseCompletionEmailClaimInput): Promise<boolean>;
  recordCompletionEmailSent(input: RecordCompletionEmailSentInput): Promise<boolean>;
  /**
   * Lists active (non-deleted) discussion threads and research requests updated within
   * `(from, to]`, ordered deterministically by `updated_at DESC, thread_id ASC`.
   * Raw store output (callers must enforce living-person privacy filtering).
   */
  listThreadsInWindow?(
    input: ListDiscussionThreadsInWindowInput
  ): Promise<readonly StoredDiscussionThreadWithComments[]>;
  /**
   * Atomically claims a per-recipient, per-thread notification cooldown slot if no alert
   * has been recorded after `cooldown_cutoff_iso`. Returns `true` if claimed, `false` if suppressed.
   */
  claimNotificationCooldown?(input: ClaimDiscussionNotificationCooldownInput): Promise<boolean>;
  /**
   * Releases a previously claimed cooldown slot (e.g. when email delivery fails) if its
   * recorded timestamp still matches `sent_at`.
   */
  releaseNotificationCooldown?(input: ReleaseDiscussionNotificationCooldownInput): Promise<void>;
}
