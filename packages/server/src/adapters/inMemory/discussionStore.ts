import {
  type ClaimCompletionEmailDispatchInput,
  type ClaimDiscussionNotificationCooldownInput,
  type ClaimStoredResearchRequestInput,
  type CompleteStoredResearchRequestInput,
  type CreateStoredDiscussionThreadInput,
  type DiscussionEntityType,
  type DiscussionStore,
  DiscussionThreadNotFoundError,
  type DiscussionThreadStatus,
  type InsertStoredDiscussionCommentInput,
  type ListDiscussionThreadsInWindowInput,
  type RecordCompletionEmailSentInput,
  type ReleaseCompletionEmailClaimInput,
  type ReleaseDiscussionNotificationCooldownInput,
  type ResearchQueueCounts,
  type SoftDeleteDiscussionCommentResult,
  type StoredDiscussionComment,
  type StoredDiscussionThread,
  type StoredDiscussionThreadWithComments,
} from '@kinloom/core';

interface MutableStoredDiscussionThread {
  thread_id: string;
  entity_type: DiscussionEntityType;
  entity_id: string;
  revision_id: number;
  anchor_kind: StoredDiscussionThread['anchor_kind'];
  anchor: StoredDiscussionThread['anchor'];
  thread_kind: StoredDiscussionThread['thread_kind'];
  status: DiscussionThreadStatus;
  author_id: string;
  author_key: string;
  author_name: string;
  notify_on_complete: boolean;
  claimed_by_email: string | null;
  claimed_by_name: string | null;
  resolution_summary: string | null;
  linked_sources: StoredDiscussionThread['linked_sources'];
  completion_email_sent_at: string | null;
  completion_email_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  deleted_at: string | null;
}

interface MutableStoredDiscussionComment {
  comment_id: string;
  thread_id: string;
  author_id: string;
  author_key: string;
  author_name: string;
  author_role: StoredDiscussionComment['author_role'];
  body_md: string;
  is_resolution: boolean;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

/**
 * In-memory implementation of {@link DiscussionStore} for deterministic unit and contract testing.
 */
export class InMemoryDiscussionStore implements DiscussionStore {
  readonly adapterKind = 'in-memory';
  private readonly threads = new Map<string, MutableStoredDiscussionThread>();
  private readonly comments = new Map<string, MutableStoredDiscussionComment>();
  private readonly notificationCooldowns = new Map<string, string>();

  private activeCommentsForThread(threadId: string): StoredDiscussionComment[] {
    return [...this.comments.values()]
      .filter((c) => c.thread_id === threadId && c.deleted_at === null)
      .toSorted((a, b) => a.created_at.localeCompare(b.created_at))
      .map((c) => structuredClone(c));
  }

  private hydrateThread(thread: MutableStoredDiscussionThread): StoredDiscussionThreadWithComments {
    return {
      ...structuredClone(thread),
      comments: this.activeCommentsForThread(thread.thread_id),
    };
  }

  async listThreadsForEntity(
    entityType: DiscussionEntityType,
    entityId: string
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    return [...this.threads.values()]
      .filter((t) => t.entity_type === entityType && t.entity_id === entityId && t.deleted_at === null)
      .toSorted((a, b) => a.created_at.localeCompare(b.created_at))
      .map((t) => this.hydrateThread(t));
  }

  async listThreadsForEntities(
    entityType: DiscussionEntityType,
    entityIds: readonly string[]
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const idSet = new Set(entityIds);
    if (idSet.size === 0) {
      return [];
    }
    return [...this.threads.values()]
      .filter((t) => t.entity_type === entityType && idSet.has(t.entity_id) && t.deleted_at === null)
      .toSorted((a, b) => a.created_at.localeCompare(b.created_at) || a.thread_id.localeCompare(b.thread_id))
      .map((t) => this.hydrateThread(t));
  }

  async getThreadById(threadId: string): Promise<StoredDiscussionThreadWithComments | null> {
    const thread = this.threads.get(threadId);
    if (!thread || thread.deleted_at !== null) {
      return null;
    }
    return this.hydrateThread(thread);
  }

  async getCommentById(commentId: string): Promise<StoredDiscussionComment | null> {
    const comment = this.comments.get(commentId);
    return comment ? structuredClone(comment) : null;
  }

  async countRecentCommentsByAuthor(authorId: string, sinceIso: string): Promise<number> {
    let count = 0;
    for (const comment of this.comments.values()) {
      if (comment.author_id === authorId && comment.created_at > sinceIso) {
        count += 1;
      }
    }
    return count;
  }

  async createThreadWithOpeningComment(
    input: CreateStoredDiscussionThreadInput
  ): Promise<StoredDiscussionThreadWithComments> {
    const thread: MutableStoredDiscussionThread = {
      thread_id: input.thread_id,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      revision_id: input.revision_id,
      anchor_kind: input.anchor.kind,
      anchor: structuredClone(input.anchor),
      thread_kind: input.thread_kind,
      status: 'open',
      author_id: input.author_id,
      author_key: input.author_key,
      author_name: input.author_name,
      notify_on_complete: input.notify_on_complete,
      claimed_by_email: null,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      completion_email_id: null,
      created_at: input.created_at,
      updated_at: input.created_at,
      completed_at: null,
      deleted_at: null,
    };
    const opening: MutableStoredDiscussionComment = {
      comment_id: input.opening_comment.comment_id,
      thread_id: input.opening_comment.thread_id,
      author_id: input.opening_comment.author_id,
      author_key: input.opening_comment.author_key,
      author_name: input.opening_comment.author_name,
      author_role: input.opening_comment.author_role,
      body_md: input.opening_comment.body_md,
      is_resolution: input.opening_comment.is_resolution,
      created_at: input.opening_comment.created_at,
      edited_at: null,
      deleted_at: null,
    };
    this.threads.set(thread.thread_id, thread);
    this.comments.set(opening.comment_id, opening);
    return this.hydrateThread(thread);
  }

  async insertComment(input: InsertStoredDiscussionCommentInput): Promise<StoredDiscussionComment> {
    const thread = this.threads.get(input.thread_id);
    if (!thread || thread.deleted_at !== null) {
      throw new DiscussionThreadNotFoundError(input.thread_id);
    }
    const comment: MutableStoredDiscussionComment = {
      comment_id: input.comment_id,
      thread_id: input.thread_id,
      author_id: input.author_id,
      author_key: input.author_key,
      author_name: input.author_name,
      author_role: input.author_role,
      body_md: input.body_md,
      is_resolution: input.is_resolution,
      created_at: input.created_at,
      edited_at: null,
      deleted_at: null,
    };
    this.comments.set(comment.comment_id, comment);
    thread.updated_at = input.created_at;
    return structuredClone(comment);
  }

  async softDeleteComment(commentId: string, deletedAt: string): Promise<SoftDeleteDiscussionCommentResult> {
    const comment = this.comments.get(commentId);
    if (!comment || comment.deleted_at !== null) {
      return { deleted: false, threadDeleted: false };
    }
    comment.deleted_at = deletedAt;

    const remainingActive = [...this.comments.values()].filter(
      (c) => c.thread_id === comment.thread_id && c.deleted_at === null
    );
    let threadDeleted = false;
    const thread = this.threads.get(comment.thread_id);
    if (thread && thread.deleted_at === null) {
      if (remainingActive.length === 0) {
        thread.deleted_at = deletedAt;
        threadDeleted = true;
      }
      thread.updated_at = deletedAt;
    }
    return { deleted: true, threadDeleted };
  }

  async countResearchRequestsByStatus(): Promise<ResearchQueueCounts> {
    let all = 0;
    let open = 0;
    let inProgress = 0;
    let answered = 0;
    for (const thread of this.threads.values()) {
      if (thread.deleted_at !== null || thread.thread_kind !== 'research_request') {
        continue;
      }
      all += 1;
      if (thread.status === 'open') {
        open += 1;
      } else if (thread.status === 'in_progress') {
        inProgress += 1;
      } else if (thread.status === 'answered') {
        answered += 1;
      }
    }
    return { all, open, in_progress: inProgress, answered };
  }

  async listResearchRequests(
    status?: DiscussionThreadStatus
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    return [...this.threads.values()]
      .filter(
        (t) =>
          t.deleted_at === null &&
          t.thread_kind === 'research_request' &&
          (status === undefined || t.status === status)
      )
      .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
      .map((t) => this.hydrateThread(t));
  }

  async claimResearchRequest(
    input: ClaimStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null> {
    const thread = this.threads.get(input.thread_id);
    if (
      !thread ||
      thread.deleted_at !== null ||
      thread.thread_kind !== 'research_request' ||
      thread.status !== 'open'
    ) {
      return null;
    }
    thread.status = 'in_progress';
    thread.claimed_by_email = input.claimed_by_email;
    thread.claimed_by_name = input.claimed_by_name;
    thread.updated_at = input.updated_at;
    return this.hydrateThread(thread);
  }

  async completeResearchRequest(
    input: CompleteStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null> {
    const thread = this.threads.get(input.thread_id);
    if (
      !thread ||
      thread.deleted_at !== null ||
      thread.thread_kind !== 'research_request' ||
      (thread.status !== 'open' && thread.status !== 'in_progress')
    ) {
      return null;
    }
    thread.status = 'answered';
    thread.resolution_summary = input.resolution_summary;
    thread.linked_sources = structuredClone(input.linked_sources);
    thread.completed_at = input.completed_at;
    thread.updated_at = input.completed_at;

    const resolutionComment: MutableStoredDiscussionComment = {
      comment_id: input.resolution_comment.comment_id,
      thread_id: input.thread_id,
      author_id: input.resolution_comment.author_id,
      author_key: input.resolution_comment.author_key,
      author_name: input.resolution_comment.author_name,
      author_role: input.resolution_comment.author_role,
      body_md: input.resolution_comment.body_md,
      is_resolution: true,
      created_at: input.resolution_comment.created_at,
      edited_at: null,
      deleted_at: null,
    };
    this.comments.set(resolutionComment.comment_id, resolutionComment);
    return this.hydrateThread(thread);
  }

  async claimCompletionEmailDispatch(input: ClaimCompletionEmailDispatchInput): Promise<boolean> {
    const thread = this.threads.get(input.thread_id);
    if (
      !thread ||
      thread.deleted_at !== null ||
      thread.completion_email_sent_at !== null ||
      thread.completion_email_id !== null
    ) {
      return false;
    }
    thread.completion_email_id = input.claim_token;
    return true;
  }

  async releaseCompletionEmailClaim(input: ReleaseCompletionEmailClaimInput): Promise<boolean> {
    const thread = this.threads.get(input.thread_id);
    if (
      !thread ||
      thread.deleted_at !== null ||
      thread.completion_email_sent_at !== null ||
      thread.completion_email_id !== input.claim_token
    ) {
      return false;
    }
    thread.completion_email_id = null;
    return true;
  }

  async recordCompletionEmailSent(input: RecordCompletionEmailSentInput): Promise<boolean> {
    const thread = this.threads.get(input.thread_id);
    if (!thread || thread.deleted_at !== null || thread.completion_email_sent_at !== null) {
      return false;
    }
    thread.completion_email_sent_at = input.sent_at;
    thread.completion_email_id = input.email_id;
    return true;
  }

  async listThreadsInWindow(
    input: ListDiscussionThreadsInWindowInput
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const limit = Math.max(1, Math.min(500, Math.trunc(input.limit ?? 200)));
    return [...this.threads.values()]
      .filter((t) => t.deleted_at === null && t.updated_at > input.from && t.updated_at <= input.to)
      .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at) || a.thread_id.localeCompare(b.thread_id))
      .slice(0, limit)
      .map((t) => this.hydrateThread(t));
  }

  async claimNotificationCooldown(input: ClaimDiscussionNotificationCooldownInput): Promise<boolean> {
    const key = `${input.thread_id}\0${input.recipient_email.trim().toLowerCase()}`;
    const existing = this.notificationCooldowns.get(key);
    if (existing !== undefined && existing > input.cooldown_cutoff_iso) {
      return false;
    }
    this.notificationCooldowns.set(key, input.now_iso);
    return true;
  }

  async releaseNotificationCooldown(input: ReleaseDiscussionNotificationCooldownInput): Promise<void> {
    const key = `${input.thread_id}\0${input.recipient_email.trim().toLowerCase()}`;
    if (this.notificationCooldowns.get(key) === input.sent_at) {
      this.notificationCooldowns.delete(key);
    }
  }
}
